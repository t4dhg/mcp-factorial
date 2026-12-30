/**
 * Attendance prompts and the registro horario guide.
 *
 * A prompt is a procedure the user invokes (a slash command in Claude Code,
 * an entry in the prompt menu elsewhere). Each one here pre-reads the facts
 * the procedure starts from, states the exact tool calls that follow with
 * their arguments filled in, and spells out the decision rules, so that a
 * small model can carry the workflow through without having to design it.
 * Nothing is written by a prompt itself; writes happen only through the
 * factorial_attendance tool and its confirmation gate.
 *
 * A prompt is invisible to the model in some clients: Claude Code surfaces
 * it to the human only, as a slash command, with no way for the model to
 * read it. Each prompt's numbered procedure is lifted into a module-level
 * constant and published as a resource at factorial://prompts/<name>, as
 * well as spliced into the prompt message itself, so the two can never
 * drift apart.
 *
 * The guide resource (factorial://guides/registro-horario) is the same
 * knowledge for a model that discovers resources on its own.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { clockOf } from '../attendance/zone.js';
import { buildLedger, findGaps } from '../attendance/backfill.js';
import { resolveEmployeeName, resolveTargetEmployeeId } from '../attendance/identity.js';
import {
  dayBefore,
  DEFAULT_TOLERANCE_MINUTES,
  formatCoverage,
  hours,
  validateSegments,
  type Segment,
  shiftTimes,
} from '../attendance/planner.js';
import { formatAudit, formatGaps, ledgerRow } from '../attendance/report.js';
import {
  inTime,
  isCalendarDate,
  isPossibleId,
  PROMPT_WAIT_MS,
  quotedValue,
  toId,
  type Id,
} from '../utils.js';

export const GUIDE_URI = 'factorial://guides/registro-horario';

const SEGMENT = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parse the `segments` prompt argument. Prompt arguments are strings, so the
 * daily pattern arrives as "09:00-14:00, 15:00-18:00" (comma, semicolon or
 * whitespace separated) or as the JSON array the tool takes.
 */
export function parseSegmentsArg(text: string): Segment[] {
  const trimmed = text.trim();
  if (trimmed === '') {
    throw new Error('segments is required, for example "09:00-14:00, 15:00-18:00"');
  }
  let segments: Segment[];
  if (trimmed.startsWith('[')) {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) throw new Error('segments JSON must be an array');
    segments = parsed.map((item: unknown) => {
      if (
        item === null ||
        typeof item !== 'object' ||
        typeof (item as Segment).clock_in !== 'string' ||
        typeof (item as Segment).clock_out !== 'string'
      ) {
        throw new Error('each segment needs clock_in and clock_out as "HH:MM" strings');
      }
      return { clock_in: (item as Segment).clock_in, clock_out: (item as Segment).clock_out };
    });
  } else {
    segments = trimmed
      .split(/[,;\s]+/)
      .filter(part => part !== '')
      .map(part => {
        if (!SEGMENT.test(part)) {
          throw new Error(
            `Segment "${part}" must be HH:MM-HH:MM in 24-hour time, ` +
              'for example "09:00-14:00, 15:00-18:00"'
          );
        }
        const [clock_in, clock_out] = part.split('-');
        return { clock_in, clock_out };
      });
  }
  validateSegments(segments);
  return segments;
}

interface DayEntryArg {
  date: string;
  segments: string;
}

/**
 * Parse the `days` argument of `attendance_fill_days`: a JSON array of
 * explicit dates, each with its own daily pattern as a `segments` string
 * in the same shape `parseSegmentsArg` takes.
 */
export function parseDaysArg(text: string): Array<{ date: string; segments: Segment[] }> {
  const trimmed = text.trim();
  if (trimmed === '') {
    throw new Error(
      'days is required, for example [{"date":"2026-03-02","segments":"09:00-14:00"}]'
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(
      'days must be valid JSON, for example [{"date":"2026-03-02","segments":"09:00-14:00"}]'
    );
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('days must be a non-empty JSON array of {date, segments}');
  }
  return parsed.map((item: unknown) => {
    if (
      item === null ||
      typeof item !== 'object' ||
      typeof (item as DayEntryArg).date !== 'string' ||
      typeof (item as DayEntryArg).segments !== 'string'
    ) {
      throw new Error('each day needs a date ("YYYY-MM-DD" string) and a segments string');
    }
    const { date, segments } = item as DayEntryArg;
    if (!DATE.test(date)) {
      throw new Error(`date "${date}" must be YYYY-MM-DD`);
    }
    return { date, segments: parseSegmentsArg(segments) };
  });
}

/** Sum of a daily pattern in minutes */
function patternMinutes(segments: Segment[]): number {
  return segments.reduce((sum, s) => {
    const [ih, im] = s.clock_in.split(':').map(Number);
    const [oh, om] = s.clock_out.split(':').map(Number);
    return sum + (oh * 60 + om) - (ih * 60 + im);
  }, 0);
}

function parseOptionalId(value: string | undefined, name: string): Id | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const id = toId(value);
  if (!isPossibleId(id)) throw new Error(`${name} must be a positive integer`);
  return id;
}

function parseOptionalInt(value: string | undefined, name: string): number | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`);
  return n;
}

/** First day of the month of `today` up to `today`, the default audit window */
export function defaultWindow(today: string): { start_on: string; end_on: string } {
  return { start_on: `${today.slice(0, 7)}-01`, end_on: today };
}

/** What was not given is filled in. An end in an earlier month brings the start with it. */
function resolveWindow(startOn: string | undefined, endOn: string | undefined, today: string) {
  const end_on = endOn?.trim() || today;
  const month = DATE.test(end_on) && end_on < today ? end_on : today;
  return { start_on: startOn?.trim() || defaultWindow(month).start_on, end_on };
}

/**
 * What to do instead of the steps when a date cannot be meant as it was given:
 * a model that goes on would choose another day itself, and may write to it.
 */
function askForDates(wrong: string[], ask: string) {
  return userMessage(
    `${wrong.join(' ')} No hours were read and nothing was written. Ask the person which ${ask} they mean, and do not choose it yourself: until they answer, make no call to factorial_attendance. Then use the prompt again, or follow the guide (${GUIDE_URI}) with those dates.`
  );
}

/** A year further away than this is a slip of the pen: 0206 gives a window of 600,000 days */
const YEARS_AWAY = 20;

/** Why a date cannot be meant as it was given, undefined when it can */
function wrongDay(what: string, value: string, today: string): string | undefined {
  if (!DATE.test(value)) {
    return `${what} ${quotedValue(value)} is not a date written YYYY-MM-DD.`;
  }
  if (!isCalendarDate(value)) return `${what} ${value} is a day that does not exist.`;
  const years = Math.abs(Number(value.slice(0, 4)) - Number(today.slice(0, 4)));
  return years > YEARS_AWAY ? `${what} ${value} is ${years} years from now.` : undefined;
}

/** The question about a window that holds no days, undefined when it holds some */
function askForWindow(window: { start_on: string; end_on: string }, today: string) {
  const { start_on, end_on } = window;
  const wrong = [wrongDay('start_on', start_on, today), wrongDay('end_on', end_on, today)].filter(
    said => said !== undefined
  );
  if (wrong.length === 0 && start_on > end_on) {
    wrong.push(
      `start_on ${start_on} is after end_on ${end_on}${end_on === today ? ' (today)' : ''}, so no day is between them.`
    );
  }
  return wrong.length > 0 ? askForDates(wrong, 'first and last day') : undefined;
}

function toolCall(args: Record<string, unknown>): string {
  return `factorial_attendance(${JSON.stringify(args)})`;
}

function userMessage(text: string) {
  return { messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] };
}

/** Pre-read the data a procedure starts from, under its intro; on failure, say so instead of failing the prompt */
async function preRead(label: string, intro: string, read: () => Promise<string>): Promise<string> {
  try {
    return `${intro}\n\n${await inTime(read(), PROMPT_WAIT_MS)}`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return (
      `The server could not pre-read ${label}: ${message}\n` +
      'Run the corresponding factorial_attendance call yourself before continuing, and use its answer where the steps speak of what was read.'
    );
  }
}

const STATUS_LEGEND = [
  'Statuses: complete (tracked within tolerance of expected), missing (no worked time on record),',
  'short (hours tracked but under expected by more than the tolerance), over (hours in excess),',
  'weekend (without expected hours; one on which the contract expects hours is judged as a workday), bank_holiday, on_leave (approved leave for all that the day asks), half_day_leave (approved half day, however',
  'many hours are tracked: compare them with the half that is left), not_workable (the contract expects 0 minutes), no_contract_data',
  '(Factorial gives no expected hours for the date: usually before the start or after the end of employment, or it',
  'counts the day in half days or has no schedule for it; never a fact about hours), future (after today, never written). Separately, a day may be marked signed off, meaning its',
  'timesheet has been reviewed and is closed for writing whatever its status says. A day with approved leave for some',
  'hours is judged by the hours that are left, and shows it, as in leave:90min.',
].join(' ');

/**
 * Procedure text per prompt: the numbered steps a model follows. Each is
 * spliced verbatim into its prompt's message and, unmodified, into the
 * resource at factorial://prompts/<name>, so the two can never drift apart.
 * `missing` and `short` are distinct statuses (no worked time on record,
 * versus some hours tracked but under expected by more than the tolerance),
 * so every procedure below that reports on a window covers them separately
 * rather than under one combined "missing" label.
 */
const AUDIT_PROCEDURE = [
  'Do this:',
  '1. Read the Data read line. If it names days without contract data that are not before the start or after the end of employment, say so first and treat the audit as unreliable. If it says that expected hours are not known, or names a day type or a leave that is not known, name those days with the reason: nothing can be told of their hours. Say which leave is asked for and not decided yet, and which shifts have no clock-out.',
  '2. Report expected vs workday expected vs tracked hours for the window and the count of days per status.',
  '3. List every missing day (no worked time on record) separately from every short day (some hours, not enough), with the hours involved, grouped by month. List every over day with the size of the excess. Mention the half_day_leave days with fewer or more hours than the half that is left.',
  '4. Say how many days are signed off. Those cannot be corrected by writing hours, only through create_edit_request. A settled day that is signed off is only counted in the summary: format table shows which it is.',
  '5. Hours on a weekend without expected hours, a bank holiday, a whole day of leave or a not_workable day are in the tracked total, and the summary does not list the day. When the total is more than the listed days explain, look at format table.',
  '6. If nothing needs attention, say so in one line.',
  '7. Write nothing. This is a read-only report.',
].join('\n');

const FILL_PROCEDURE = [
  'Do this, in order:',
  '1. Read the Data read line. If it names days without contract data that are not before the start or after the end of employment, stop and report; do not write. If it names leave asked for and not decided yet, or a day type that is not known, ask the person about those days before you go on: log_range takes them as days that were worked.',
  '2. Tell the person which days are short (some hours tracked, not enough) and which are missing (no worked time on record), and ask whether any of them were not worked (illness without a leave record, a day off). Put such days in exclude_dates, which keeps the whole range as one call and shows the exclusions in the preview; prefer this to narrowing the range or running it on sub-ranges. Never invent hours. If the range ends today and the working day is not over, leave today out.',
  '3. Preview the write with log_range. Nothing is written by this call. If it says that there is nothing to write, there is no token: report why each day was skipped, and stop.',
  '4. Show the person the preview: how many days and records, the hours, every skipped day with its reason, every day that already holds other shifts or already counts more hours, and every day that would not hold the expected hours. Ask them to confirm. A weekend on which the contract expects hours is written too, and named: ask whether the person worked then. A day with leave for a part of it is skipped: write the hours that were worked with log_days, when the person has said which they were.',
  '5. Only after they confirm, repeat exactly the same call adding the confirmation_token from the preview. The token lasts 15 minutes and matches only that plan. If it expired, run the preview again.',
  '6. If the result says that the write stopped or that records failed, do what it says. If it says not to run it again, do not. If it says to wait a minute, wait. Otherwise make the preview again, which plans only what is still missing, and ask the person to confirm that new one.',
  '7. Verify with audit and report what changed. A workday that was written should read complete, and one with half a day of leave still reads half_day_leave. One that reads short or over got other hours than the contract expects, or a segment was skipped: report it. A day that was skipped, excluded or signed off reads what it read before.',
].join('\n');

const TODAY_PROCEDURE = [
  'Decide as follows. Nobody may be there to answer, so when a step says to write nothing, report it and stop:',
  '1. Check status. If the employee is clocked in (an open shift), write nothing and report that a shift is open. A break that has no end is one too.',
  '2. Read the Data read line, also of the audit of today. Write nothing, and report its sentence, if it names leave asked for and not decided yet, a day type or a leave that is not known, or a shift or a break without an end, if it says that something could not be read or that Factorial does not say what kind of day it is, or if it says that the last day of the person is past or that they are not active. If today is marked signed off, write nothing and report that it can be corrected only with create_edit_request.',
  '3. If today is a Saturday or a Sunday, write nothing, also when hours are missing: report then that the contract expects them, and that a person who worked can have them written with log_days. If the status is complete, weekend, bank_holiday, on_leave, not_workable or future, write nothing and report in one line why. If the status is over, write nothing and report by how much: a person decides what is wrong with the records.',
  '4. If the status is no_contract_data, write nothing and report that Factorial gives no expected hours for today, with the reason if the Data read line has one.',
  '5. If the status is half_day_leave, write nothing and report it; the worked half needs a person to say which half it was. Do the same if the day shows leave for some hours (as in leave:90min): a person says which hours were worked.',
  '6. If the status is short (some hours already tracked, not enough), or missing with a shift already on record for today, write nothing and report the partial day; a person decides how to complete it.',
  `7. If the status is missing, no leave is shown and no shift is on record, preview the write with log_days. Write nothing, and report why, in each of these cases: the hours of the pattern are not the expected hours of today, within ${DEFAULT_TOLERANCE_MINUTES} minutes; the preview gives no confirmation_token; it lists fewer records than the pattern has segments, or says that a segment is skipped; it names another shift, also one of yesterday, or leave; it says that records end after now, because those hours were not worked yet. Otherwise, in this same session, repeat the identical call adding the confirmation_token from the preview. This unattended confirmation is allowed only when the employee is the configured identity (the logged-in user, or FACTORIAL_EMPLOYEE_ID when this server uses no login). For anybody else, stop and ask.`,
  '8. Verify with audit and report in one line what was written or why nothing was. If the result says not to run it again, or to wait, do not write again in this session.',
].join('\n');

const RECONCILE_PROCEDURE = [
  'Do this:',
  '1. Read the Data read line. If it names days without contract data that are not before the start or after the end of employment, say so first and treat the audit as unreliable. If it says that expected hours are not known, or names a day type or a leave that is not known, name those days with the reason: nothing can be told of their hours.',
  '2. Use an audit with format table, which also has the days that need nothing. The default summary only counts the days that are complete or on leave, and those are needed here.',
  '3. Match the days against the known absences, and report only the days that disagree: a missing day (no worked time on record) or a short day (some hours, not enough) that the person did not say was an absence, and an absence they did state that holds worked hours.',
  '4. Say explicitly which known absences on a workday have no leave on their day in the table, since those are the ones that need a leave request rather than hours. If the Data read line names leave asked for and not decided yet on that day, say that instead. Say which days of leave the person did not state.',
  '5. Write nothing. This is a read-only reconciliation.',
].join('\n');

const FILL_DAYS_PROCEDURE = [
  'Do this, in order:',
  '1. Read the status of each requested day, as an audit of those dates gives it. If any is signed off, its shift cannot be written; tell the person to use create_edit_request for it instead.',
  '2. log_days also writes on a weekend, a bank holiday, a day with half a day or some hours of leave, a day with leave that is not decided yet and a day without contract data. Name such days to the person, and ask whether they worked then. A whole day of approved leave is skipped.',
  '3. If a requested day already shows hours, tell the person. log_days replaces nothing: it leaves out a segment that overlaps an existing shift, and adds one that does not, so a day that is complete becomes over. Drop the days that need nothing.',
  '4. Preview the write with log_days. Nothing is written by this call. If it says that there is nothing to write, there is no token: report why, and stop. If it says that records end after now, ask whether those hours were worked.',
  '5. Show the person the preview: how many days and records, the hours, every skipped day with its reason, every day that already holds other shifts or already counts more hours, and every day that would not hold the expected hours. Ask them to confirm.',
  '6. Only after they confirm, repeat exactly the same call adding the confirmation_token from the preview. The token lasts 15 minutes and matches only that plan. If it expired, run the preview again.',
  '7. If the result says that the write stopped or that records failed, do what it says. If it says not to run it again, do not. If it says to wait a minute, wait. Otherwise make the preview again, which plans only what is still missing, and ask the person to confirm that new one.',
  '8. Verify with audit over the same dates and report what changed.',
  '9. Write nothing for a day not listed. Never invent hours.',
].join('\n');

/** Procedure text per prompt, published as a resource as well as embedded in the prompt */
const PROMPT_BODIES = new Map<string, string>([
  ['attendance_audit', AUDIT_PROCEDURE],
  ['attendance_fill', FILL_PROCEDURE],
  ['attendance_today', TODAY_PROCEDURE],
  ['attendance_reconcile', RECONCILE_PROCEDURE],
  ['attendance_fill_days', FILL_DAYS_PROCEDURE],
]);

export const REGISTRO_HORARIO_GUIDE = `# Registro horario with factorial_attendance

This guide is for the model driving the tool. Every call below is to the \`factorial_attendance\` tool with an \`action\`. Times are HH:MM on the clock at the person's location. Dates are YYYY-MM-DD.

## What the data means

- **Expected** minutes come from the employee's contract pattern (\`estimated_times\`).
- **Tracked** minutes come from the shift records on file (\`worked_times\`, \`shifts\`). A shift with \`workable: false\`, such as a break, is on record and not in these minutes: it is shown as "not counted as work".
- **Day type** and bank holidays come from the company calendar in Factorial (\`worked_times.day_type\`).
- **Leave** comes from approved \`timeoff/leaves\` records. Pending or rejected leave does not count.
- ${STATUS_LEGEND}
- **Signed off** days have had their timesheet reviewed in Factorial. They are closed for writing: a shift POST on one is refused with a 403. The server reads them, marks them in an audit, and skips them in a plan. When it could not read them, the Data read line says so, and a write to such a day fails. To correct one, use \`create_edit_request\`, which files a request for a person to approve; filing it notifies whoever approves timesheets. Do not try to write the hours directly.
- **Times are applied by Factorial as they are.** HH:MM goes in and comes back as the same wall-clock time. The server never converts between zones, so there is nothing to compensate for.
- An audit lists the days of **one employee**. With \`employee_ids\` it gives the totals of several, and names the days that are missing or short. It only counts the \`over\` ones, so audit that person alone to see them. The day counts for a person sum to the number of days in the window, which is the cheapest check that you are reading the whole range.
- \`list\` returns the shifts of the configured identity by default, and those of the whole company when there is none. Pass \`employee_ids: []\` for the whole company, which is rarely what you want.
- **\`over\` means the tracked minutes exceed expected by more than the tolerance**, so it is never merely rounding: a forgotten clock-out or a shift entered twice are the common causes. Hours on a weekend without expected hours, a bank holiday or a day with a whole or half day of leave are never \`over\`: \`format: "table"\` shows them. Report every \`over\` day with the size of the excess; never delete or overwrite records to correct one on your own initiative, ask the person whose record it is instead.
- \`gaps\`, the \`audit\` of one employee and every bulk preview have a **Data read** line near the top, saying how many days of the window have contract data and how many leave, shift and signed-off records were read. If it reports uncovered days that are not before the start or after the end of employment, stop and report; do not write. If it reports fewer leave records than you expect for the window, say so before reasoning about leave; a leave the server did not read is a leave the planner will happily write over. An audit with \`employee_ids\` has no such line: it says what was wrong under the person it is about, or above the list when it holds for everybody.
- The server reads every page of every list, so a window is read completely. \`audit\`, \`gaps\` and \`log_range\` take at most five years (1830 days) at once. There is no other need to split a range into chunks unless the result is too large to read; if it is, use \`format: "summary"\` on \`audit\` or split by month.

## Workflow A: audit and report

Call \`audit\` with \`start_on\` and \`end_on\`. The default \`format\` is \`summary\`: only the days needing attention.

${AUDIT_PROCEDURE}

Example report, which is the shape to copy:

> 1 January to 30 June 2026, 181 days. Expected 1032h, of which 928h on workdays; tracked 900h30.
> 102 days complete, 8 bank holidays, 52 weekend days, 5 on leave.
> 3 days missing entirely: 22 January, 17 April, 9 June (24h).
> 5 days short, tracked but under expected by more than the tolerance: 27 January, 3 March, 23 March, 6 May, 18 June (8h short across them).
> 6 days over by more than the tolerance, 4h30 in excess in total: 5 February, 19 February, ... A forgotten clock-out or a duplicated shift are the likely causes; ask before treating them as settled.
> Nothing is signed off, so any of the above can still be corrected.

## Workflow B: fill what is missing

Call \`gaps\` for the window to see which workdays are short and by how much. Ask the person for their usual daily pattern if you do not have it, as segments such as \`[{"clock_in":"09:00","clock_out":"14:00"},{"clock_in":"15:00","clock_out":"18:00"}]\`. The record is a legal document of time actually worked.

${FILL_PROCEDURE}

- \`log_range\` takes \`start_on\`, \`end_on\`, \`segments\`, and usually \`jitter_minutes\` (5 to 10) and an \`observations\` note saying why the records are being entered now. It skips weekends (but not one on which the contract expects hours, which the preview names), bank holidays, approved leave, also for a part of the day, days the contract does not expect work, future dates, days without contract data, signed-off days, and any segment overlapping an existing shift.
- A bulk write always needs the preview and the yes of the person; there is no way around it and you must not look for one.
- Days worked outside the pattern (a Saturday, a half day) are written with \`log_days\`: see Workflow E.
- Backfilled records show the real working day and hours on the attendance sheet; Factorial's activity log separately shows they were entered later through the API. Both are correct, and the activity log cannot be altered through this server.

## Workflow C: today's record (for a daily routine)

Call \`status\`, and \`audit\` with \`start_on\` and \`end_on\` both set to today. The write is \`log_days\` with \`days: [{"date": today, "segments": [...]}]\`, the person's stated pattern, and \`jitter_minutes\`.

${TODAY_PROCEDURE}

Run the routine a little after the working day ends, because the jitter can move the end of a record by some minutes.

MCP has no scheduler. To run this daily, schedule it in the client: in Claude Code, \`/schedule\` creates a routine that invokes the \`attendance_today\` prompt, and \`/loop\` repeats it while a session is open; any cron can run \`claude -p\` with the prompt as its input.

## Workflow D: reconcile against what you already know

Gather the known absences the person can state from memory (days off, sick days, trips), as free text, and call \`audit\` for the window with \`format: "table"\`. The \`attendance_reconcile\` prompt has this audit already read.

${RECONCILE_PROCEDURE}

## Workflow E: log specific days out of pattern

For dates that do not follow the regular daily pattern (a Saturday worked, a half day), the person states each date and its own segments. One \`log_days\` call takes the whole list.

${FILL_DAYS_PROCEDURE}

## Rules that always apply

- Never write hours for someone other than the person asking unless they name that employee explicitly; the tool requires a confirmation token for it, and so should you.
- Never pass a \`confirmation_token\` without the person having seen the preview it belongs to, except in Workflow C for the configured identity.
- Never delete or overwrite records to make an audit look right. Report discrepancies instead.
- \`jitter_minutes\` and \`variation_minutes\` exist to stop reconstructed records reading as a machine wrote them: identical timestamps on 40 consecutive days are obviously not a record of anything. They vary the minutes of hours the person tells you they worked. They are not a licence to invent days, or to guess at hours nobody stated. If you do not know what someone worked, ask; do not smooth it over with jitter.
- \`jitter_minutes\` varies each segment by itself, by a few minutes around the stated times. \`variation_minutes\` moves a whole day together. Use both when reconstructing a long stretch.
- The records carry the \`observations\` note; write in it why they were entered (for example "Entered from calendar records on 2026-09-06").
`;

export interface AttendancePromptDeps {
  now?: () => Date;
}

/**
 * Register the five attendance prompts, the guide resource, and a resource
 * per prompt publishing its procedure text, on a server. `deps.now` exists
 * for tests; the server uses the wall clock.
 */
export function registerAttendancePrompts(server: McpServer, deps: AttendancePromptDeps = {}) {
  const today = async (employeeId: Id) =>
    (await clockOf(employeeId, deps.now?.() ?? new Date())).today;

  server.registerResource(
    'registro_horario_guide',
    GUIDE_URI,
    {
      title: 'Registro horario guide',
      description:
        "How to audit, fill and maintain an employee's registro horario (attendance record) with " +
        'the factorial_attendance tool: what the data means, the five workflows, and the rules.',
      mimeType: 'text/markdown',
    },
    uri => ({
      contents: [{ uri: uri.href, mimeType: 'text/markdown', text: REGISTRO_HORARIO_GUIDE }],
    })
  );

  server.registerPrompt(
    'attendance_audit',
    {
      title: 'Audit registro horario',
      description:
        "Audit an employee's registro horario for a date window and report what is missing, in " +
        'excess or inconsistent. Read-only. Defaults to the current month up to today and to ' +
        'you (the logged-in user, or FACTORIAL_EMPLOYEE_ID).',
      argsSchema: {
        start_on: z
          .string()
          .optional()
          .describe(
            'Start date YYYY-MM-DD (default: 1st of this month, or of the month of an earlier end_on)'
          ),
        end_on: z.string().optional().describe('End date YYYY-MM-DD (default: today)'),
        employee_id: z
          .string()
          .optional()
          .describe('Employee ID (default: the logged-in user, or FACTORIAL_EMPLOYEE_ID)'),
      },
    },
    async ({ start_on, end_on, employee_id }) => {
      const employeeId = resolveTargetEmployeeId(parseOptionalId(employee_id, 'employee_id'));
      const name = await inTime(resolveEmployeeName(employeeId), PROMPT_WAIT_MS, 'the employee');
      const now = await today(employeeId);
      const window = resolveWindow(start_on, end_on, now);
      const question = askForWindow(window, now);
      if (question) return question;
      const report = await preRead(
        'the audit',
        'The audit has already been run for you:',
        async () => {
          const { ledger, coverage } = await buildLedger(
            employeeId,
            window.start_on,
            window.end_on
          );
          return formatAudit({
            employee: { id: employeeId, name },
            startOn: window.start_on,
            endOn: window.end_on,
            ledger,
            coverage,
            toleranceMinutes: DEFAULT_TOLERANCE_MINUTES,
            format: 'summary',
          });
        }
      );
      return userMessage(
        [
          `Audit the registro horario of ${name} (${employeeId}) from ${window.start_on} to ${window.end_on} and report on it.`,
          '',
          report,
          '',
          AUDIT_PROCEDURE,
          '',
          'If the person then wants to fill the gaps, use the attendance_fill prompt or follow Workflow B in the guide (' +
            GUIDE_URI +
            ').',
          '',
          `To see every day rather than only the exceptions: ${toolCall({ action: 'audit', employee_id: employeeId, start_on: window.start_on, end_on: window.end_on, format: 'table' })}`,
          STATUS_LEGEND,
        ].join('\n')
      );
    }
  );

  server.registerPrompt(
    'attendance_fill',
    {
      title: 'Fill missing registro horario',
      description:
        "Find the workdays with missing hours in a window and enter them with the employee's daily " +
        'pattern, through a preview the person confirms. Defaults to the current month up to today ' +
        'and to you (the logged-in user, or FACTORIAL_EMPLOYEE_ID).',
      argsSchema: {
        segments: z.string().describe('Daily pattern, e.g. "09:00-14:00, 15:00-18:00"'),
        start_on: z
          .string()
          .optional()
          .describe(
            'Start date YYYY-MM-DD (default: 1st of this month, or of the month of an earlier end_on)'
          ),
        end_on: z.string().optional().describe('End date YYYY-MM-DD (default: today)'),
        employee_id: z
          .string()
          .optional()
          .describe('Employee ID (default: the logged-in user, or FACTORIAL_EMPLOYEE_ID)'),
        observations: z
          .string()
          .optional()
          .describe('Note stored on every record, e.g. why the hours are being entered now'),
        jitter_minutes: z
          .string()
          .optional()
          .describe(
            'Vary each segment by itself by up to this many minutes (default 8, 0 for exact ' +
              'times). To move a whole day together, use variation_minutes.'
          ),
        variation_minutes: z
          .string()
          .optional()
          .describe(
            'Shift each whole day by up to this many minutes, so the start time drifts from day ' +
              'to day (default 0, no drift). Use together with jitter_minutes when reconstructing ' +
              'a long stretch: jitter varies segments within a day, this varies the day as a whole.'
          ),
      },
    },
    async ({
      segments,
      start_on,
      end_on,
      employee_id,
      observations,
      jitter_minutes,
      variation_minutes,
    }) => {
      const employeeId = resolveTargetEmployeeId(parseOptionalId(employee_id, 'employee_id'));
      const name = await inTime(resolveEmployeeName(employeeId), PROMPT_WAIT_MS, 'the employee');
      const now = await today(employeeId);
      const window = resolveWindow(start_on, end_on, now);
      const pattern = parseSegmentsArg(segments);
      const jitter = parseOptionalInt(jitter_minutes, 'jitter_minutes') ?? 8;
      const variation = parseOptionalInt(variation_minutes, 'variation_minutes') ?? 0;
      const note =
        observations && observations.trim() !== ''
          ? observations.trim()
          : `Entered with the daily pattern on ${now}`;
      const question = askForWindow(window, now);
      if (question) return question;
      const gapsReport = await preRead(
        'the gaps',
        'The gaps have already been read for you:',
        async () => {
          const { gaps, coverage, judged } = await findGaps(
            employeeId,
            window.start_on,
            window.end_on
          );
          return formatGaps({
            employee: { id: employeeId, name },
            startOn: window.start_on,
            endOn: window.end_on,
            gaps,
            coverage,
            judged,
          });
        }
      );
      const rangeCall = {
        action: 'log_range',
        employee_id: employeeId,
        start_on: window.start_on,
        end_on: window.end_on,
        segments: pattern,
        jitter_minutes: jitter,
        variation_minutes: variation,
        observations: note,
      };
      return userMessage(
        [
          `Fill the missing registro horario of ${name} (${employeeId}) from ${window.start_on} to ${window.end_on} with the daily pattern ${pattern.map(s => `${s.clock_in}-${s.clock_out}`).join(' and ')} (${hours(patternMinutes(pattern))} a day).`,
          '',
          gapsReport,
          '',
          FILL_PROCEDURE,
          '',
          `Preview call: ${toolCall(rangeCall)}`,
          ...(window.start_on <= now && window.end_on >= now
            ? [
                window.start_on === now
                  ? 'Of its days only today has come: write nothing for it while the working day is not over.'
                  : 'It includes today: while the working day is not over, end it on the day before.',
              ]
            : []),
          `Verify call: ${toolCall({ action: 'audit', employee_id: employeeId, start_on: window.start_on, end_on: window.end_on })}`,
          '',
          'For days worked outside the pattern (a Saturday, a half day next to half-day leave), write them one by one with action log_days, for example ' +
            toolCall({
              action: 'log_days',
              employee_id: employeeId,
              days: [
                {
                  date:
                    window.end_on >= now && window.start_on < now ? dayBefore(now) : window.end_on,
                  segments: pattern.slice(0, 1),
                },
              ],
              observations: note,
            }) +
            ', with the same preview and confirmation steps.',
          '',
          `Full guide: ${GUIDE_URI}`,
        ].join('\n')
      );
    }
  );

  server.registerPrompt(
    'attendance_today',
    {
      title: "Record today's registro horario",
      description:
        "Enter today's hours for the configured employee if today is a workday with nothing " +
        'tracked yet. Made for a daily routine (Claude Code /schedule or a cron running claude -p). ' +
        'Does nothing on weekends, bank holidays, leave, or when a shift is open or today is complete.',
      argsSchema: {
        segments: z.string().describe('Daily pattern, e.g. "09:00-14:00, 15:00-18:00"'),
        employee_id: z
          .string()
          .optional()
          .describe('Employee ID (default: the logged-in user, or FACTORIAL_EMPLOYEE_ID)'),
        observations: z.string().optional().describe('Note stored on the records'),
        jitter_minutes: z
          .string()
          .optional()
          .describe('Vary each time by up to this many minutes (default 8, 0 for exact times)'),
      },
    },
    async ({ segments, employee_id, observations, jitter_minutes }) => {
      const explicit = parseOptionalId(employee_id, 'employee_id');
      const employeeId = resolveTargetEmployeeId(explicit);
      const name = await inTime(resolveEmployeeName(employeeId), PROMPT_WAIT_MS, 'the employee');
      const date = await today(employeeId);
      const pattern = parseSegmentsArg(segments);
      const jitter = parseOptionalInt(jitter_minutes, 'jitter_minutes') ?? 8;
      const note =
        observations && observations.trim() !== '' ? observations.trim() : 'Daily record';
      const todayReport = await preRead(
        "today's ledger",
        "Today's ledger has already been read for you:",
        async () => {
          const { ledger, coverage } = await buildLedger(employeeId, date, date, undefined, {
            everyDay: true,
          });
          const [row] = ledger;
          return (
            `Today ${date} for ${name} (${employeeId}): status ${row.status}` +
            (row.shifts.length
              ? `, shifts on record ${row.shifts.map(shiftTimes).join(' ')}`
              : ', no shifts on record') +
            `.\n${ledgerRow(row)}\n` +
            formatCoverage(coverage)
          );
        }
      );
      const daysCall = {
        action: 'log_days',
        employee_id: employeeId,
        days: [{ date, segments: pattern }],
        jitter_minutes: jitter,
        observations: note,
      };
      return userMessage(
        [
          `Record today's registro horario (${date}) for ${name} (${employeeId}) with the pattern ${pattern.map(s => `${s.clock_in}-${s.clock_out}`).join(' and ')} (${hours(patternMinutes(pattern))}), if and only if today is a workday with nothing tracked yet.`,
          '',
          todayReport,
          '',
          TODAY_PROCEDURE,
          '',
          `Status call: ${toolCall({ action: 'status', employee_id: employeeId })}`,
          `Preview call for a missing day with no shift on record: ${toolCall(daysCall)}. The confirmation_token from that preview is reused in the identical call, in this same session, only when the employee is the configured identity (the logged-in user, or FACTORIAL_EMPLOYEE_ID when this server uses no login)${explicit !== undefined ? '; an explicit employee_id was given, so confirm that it is the configured identity before proceeding, and otherwise stop and ask' : ''}.`,
          `Verify call: ${toolCall({ action: 'audit', employee_id: employeeId, start_on: date, end_on: date })}`,
          '',
          `Full guide: ${GUIDE_URI}`,
        ].join('\n')
      );
    }
  );

  server.registerPrompt(
    'attendance_reconcile',
    {
      title: 'Reconcile registro horario against known absences',
      description:
        "Audit an employee's registro horario for a window and list only the days that disagree " +
        'with a stated list of known absences. Read-only.',
      argsSchema: {
        known_absences: z
          .string()
          .describe('Free text: the days off, sick days and trips you already know about'),
        start_on: z
          .string()
          .optional()
          .describe(
            'Start date YYYY-MM-DD (default: 1st of this month, or of the month of an earlier end_on)'
          ),
        end_on: z.string().optional().describe('End date YYYY-MM-DD (default: today)'),
        employee_id: z
          .string()
          .optional()
          .describe('Employee ID (default: the logged-in user, or FACTORIAL_EMPLOYEE_ID)'),
      },
    },
    async ({ known_absences, start_on, end_on, employee_id }) => {
      const employeeId = resolveTargetEmployeeId(parseOptionalId(employee_id, 'employee_id'));
      const name = await inTime(resolveEmployeeName(employeeId), PROMPT_WAIT_MS, 'the employee');
      const now = await today(employeeId);
      const window = resolveWindow(start_on, end_on, now);
      const question = askForWindow(window, now);
      if (question) return question;
      const report = await preRead(
        'the audit',
        'The audit has already been run for you:',
        async () => {
          const { ledger, coverage } = await buildLedger(
            employeeId,
            window.start_on,
            window.end_on
          );
          return formatAudit({
            employee: { id: employeeId, name },
            startOn: window.start_on,
            endOn: window.end_on,
            ledger,
            coverage,
            toleranceMinutes: DEFAULT_TOLERANCE_MINUTES,
            format: 'table',
          });
        }
      );
      return userMessage(
        [
          `Reconcile the registro horario of ${name} (${employeeId}) from ${window.start_on} to ${window.end_on} against what is already known.`,
          '',
          'Known absences, as stated by the person:',
          known_absences,
          '',
          report,
          '',
          RECONCILE_PROCEDURE,
          '',
          STATUS_LEGEND,
        ].join('\n')
      );
    }
  );

  server.registerPrompt(
    'attendance_fill_days',
    {
      title: 'Log specific registro horario days',
      description:
        'Enter registro horario for a list of explicit dates, each with its own daily pattern (a ' +
        'Saturday worked, a half day), as one log_days call through a preview the person confirms. ' +
        'Defaults to you (the logged-in user, or FACTORIAL_EMPLOYEE_ID).',
      argsSchema: {
        days: z
          .string()
          .describe(
            'JSON array of explicit days: [{"date":"2026-03-02","segments":"09:00-14:00, 15:00-18:00"}, ...]'
          ),
        employee_id: z
          .string()
          .optional()
          .describe('Employee ID (default: the logged-in user, or FACTORIAL_EMPLOYEE_ID)'),
        observations: z
          .string()
          .optional()
          .describe('Note stored on every record, e.g. why the hours are being entered now'),
        jitter_minutes: z
          .string()
          .optional()
          .describe('Vary each time by up to this many minutes (default 8, 0 for exact times)'),
      },
    },
    async ({ days, employee_id, observations, jitter_minutes }) => {
      const entries = parseDaysArg(days);
      const employeeId = resolveTargetEmployeeId(parseOptionalId(employee_id, 'employee_id'));
      const name = await inTime(resolveEmployeeName(employeeId), PROMPT_WAIT_MS, 'the employee');
      const jitter = parseOptionalInt(jitter_minutes, 'jitter_minutes') ?? 8;
      const now = await today(employeeId);
      const wrong = [...new Set(entries.map(e => e.date))]
        .map(day => wrongDay('The date', day, now))
        .filter(said => said !== undefined);
      if (wrong.length > 0) return askForDates(wrong, 'days');
      const note =
        observations && observations.trim() !== ''
          ? observations.trim()
          : `Entered from explicit days on ${now}`;
      const dates = entries.map(e => e.date).sort();
      const rangeStart = dates[0];
      const rangeEnd = dates[dates.length - 1];
      const span = (Date.parse(rangeEnd) - Date.parse(rangeStart)) / 86_400_000 + 1;
      const report = await preRead(
        'the requested days',
        'The status of each requested day has already been read for you:',
        async () => {
          const { ledger, coverage } = await buildLedger(
            employeeId,
            rangeStart,
            rangeEnd,
            undefined,
            {
              everyDay: true,
            }
          );
          const rows = ledger
            .filter(d => dates.includes(d.date))
            .map(ledgerRow)
            .join('\n');
          return `${formatCoverage(coverage)}\n${rows}`;
        }
      );
      const daysCall = {
        action: 'log_days',
        employee_id: employeeId,
        days: entries.map(e => ({ date: e.date, segments: e.segments })),
        jitter_minutes: jitter,
        observations: note,
      };
      return userMessage(
        [
          `Log explicit registro horario days for ${name} (${employeeId}): ${dates.join(', ')}.`,
          '',
          report,
          '',
          FILL_DAYS_PROCEDURE,
          '',
          `Preview call: ${toolCall(daysCall)}`,
          `Verify call: ${toolCall({ action: 'audit', employee_id: employeeId, start_on: rangeStart, end_on: rangeEnd })}`,
          ...(span > new Set(dates).size
            ? [
                `The verify call reads every day from ${rangeStart} to ${rangeEnd}, also days that were not asked for, but leaves out those before the first day of this person on which Factorial neither expects nor holds anything. Report only on the requested ones.`,
              ]
            : []),
          '',
          STATUS_LEGEND,
          '',
          `Full guide: ${GUIDE_URI}`,
        ].join('\n')
      );
    }
  );

  // A prompt is invisible to the model in some clients: Claude Code surfaces
  // them to the human as slash commands only, and offers no way to read one.
  // The same procedure as a resource is readable by the party that has to
  // follow it.
  for (const [name, body] of PROMPT_BODIES) {
    server.registerResource(
      `prompt_${name}`,
      `factorial://prompts/${name}`,
      {
        title: `Procedure: ${name}`,
        description: `The steps the ${name} prompt lays out, readable without invoking it.`,
        mimeType: 'text/markdown',
      },
      uri => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: body }] })
    );
  }
}
