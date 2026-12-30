/**
 * Attendance tool registration: shift records, live clocking and bulk time
 * entry (registro horario).
 *
 * Safety model, two gates on one mechanism:
 * - checkConfirmation('delete_shift') is the static policy gate on delete.
 * - requireTargetConfirmation (src/attendance/gate.ts) is the target-identity
 *   gate: any write aimed at someone other than the caller (the logged-in user,
 *   or FACTORIAL_EMPLOYEE_ID under a company API key), or any write at all
 *   when the caller is unknown, needs a confirmation token from a preview
 *   that names the person. log_range and log_days always need one.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { idParam, inputArray } from '../schemas/shared.js';
import { checkConfirmation, notDays, refusalOf } from './shared.js';
import { noted, nothingNew, notShown, notUpdated, ofRead, readBefore } from './saved.js';
import {
  asJson,
  textResponse,
  refusalResponse,
  formatToolError,
  narrowedBy,
  notSent,
} from '../tool-utils.js';
import {
  closedLongAgo,
  overMidnight,
  leaveOnDay,
  openAlready,
  openToClose,
  requestAlreadyThere,
  shiftAlreadyThere,
} from '../already-there.js';
import { inTurn, inTurnOfClock, waitsItsTurn } from '../attendance/turns.js';
import { formatPaginationInfo } from '../pagination.js';
import {
  listShifts,
  getShift,
  createShift,
  updateShift,
  deleteShift,
  listOpenShifts,
  clockIn,
  clockOut,
  listEditTimesheetRequests,
  createEditTimesheetRequest,
  getUnknownIdNote,
} from '../api/index.js';
import {
  hhmm,
  isoWithOffset,
  TIME_EXPECTED,
  LOCATION_TYPES,
  HALF_DAY_VALUES,
  SegmentInputSchema,
  DayInputSchema,
  ClockInputSchema,
  CreateShiftInputSchema,
  UpdateShiftInputSchema,
  CreateEditTimesheetRequestInputSchema,
  type Shift,
  type EditTimesheetRequest,
} from '../schemas.js';
import { isCalendarDate, plainLine, quotedValue, toId, type Id, validateId } from '../utils.js';
import { employmentNote } from '../attendance/employment.js';
import { clockOf, type LocalClock } from '../attendance/zone.js';
import {
  declaredMoment,
  daysOfWindow,
  firstFew,
  formatPlanPreview,
  hours,
  keptTime,
  notWorkedYet,
  parseHHMM,
  planFingerprint,
  shiftLine,
  shownTime,
} from '../attendance/planner.js';
import type { PlanRequest, PlannedWrite } from '../attendance/planner.js';
import {
  formatAudit,
  formatAudits,
  formatGaps,
  ENTRY_TIME_NOTE,
  entryTimeNote,
} from '../attendance/report.js';
import {
  buildLedger,
  buildLedgers,
  CONSECUTIVE_FAILURE_ABORT,
  executeBackfill,
  findGaps,
  planBackfill,
  requestWindow,
  type BackfillResult,
} from '../attendance/backfill.js';
import {
  getConfiguredEmployeeId,
  isConfiguredIdentity,
  resolveEmployeeName,
  resolveTargetEmployeeId,
} from '../attendance/identity.js';
import { rememberQuestion } from './questions.js';
import { aboutTarget, whatItWas } from './targets.js';
import { payloadFingerprint, requireTargetConfirmation } from '../attendance/gate.js';

const RETRY_NOTE =
  'Re-running the identical call is safe against this run, also for a record whose result is not ' +
  'known: the planner re-reads existing shifts and skips whatever overlaps, so it writes only the missing records. This also covers a POST ' +
  'that timed out after Factorial committed it. It does not protect against another writer ' +
  'between the read and the writes (another session, a colleague clocking in through the app).';

const countOf = (count: number, what: string) => `${count} ${what}${count === 1 ? '' : 's'}`;

/** One line for each record that is not known to be saved, 20 at most */
function describeFailures(failures: BackfillResult['failed']): string[] {
  const lines = failures
    .slice(0, 20)
    .map(({ date, clock_in, clock_out, error }) => `  ${date} ${clock_in}-${clock_out}: ${error}`);
  const more = failures.length - lines.length;
  return more > 0 ? [...lines, `  ... ${countOf(more, 'more record')} not listed ...`] : lines;
}

/**
 * One line for each record that was saved with other values: 20 at most, and always
 * the last one, because that is the one a run stopped at
 */
function describeDiffering(
  records: Array<{ write: PlannedWrite; saved: Shift; missing: string[] }>
): string[] {
  const lines = records
    .filter((_, i) => i < 19 || i === records.length - 1)
    .map(
      ({ write, saved, missing }) =>
        `  ${write.date} ${write.clock_in}-${write.clock_out}: saved as shift ${saved.id}, ` +
        `${shiftRecord(saved)}. Not as sent: ${missing.join(', ')}`
    );
  const more = records.length - lines.length;
  if (more > 0) lines.splice(-1, 0, `  ... ${countOf(more, 'more record')} not listed ...`);
  return lines;
}

/** Every record when there are few; per-month counts when listing them would drown the result */
function describeWrites(writes: PlannedWrite[]): string {
  if (writes.length <= 62) {
    return writes.map(w => `  ${w.date} ${w.clock_in}-${w.clock_out}`).join('\n');
  }
  const byMonth = new Map<string, { records: number; days: Set<string>; minutes: number }>();
  for (const w of writes) {
    const month = w.date.slice(0, 7);
    const entry = byMonth.get(month) ?? { records: 0, days: new Set<string>(), minutes: 0 };
    entry.records += 1;
    entry.days.add(w.date);
    entry.minutes += parseHHMM(w.clock_out) - parseHHMM(w.clock_in);
    byMonth.set(month, entry);
  }
  return [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([month, e]) =>
        `  ${month}  ${e.days.size} day${e.days.size === 1 ? '' : 's'}, ${e.records} record${e.records === 1 ? '' : 's'}, ${hours(e.minutes)}`
    )
    .join('\n');
}

/** A break is in the list with its minutes, and without this they read as worked */
const aBreak = (shift: Shift) => shift.workable === false && { workable: false };

/** Factorial writes a clock time as 2000-01-01T09:00:00Z, which reads like an instant in UTC */
const CLOCK_NOTE =
  "clock_in and clock_out are the clock time at the person's location: of 2000-01-01T09:00:00Z only 09:00 counts, not the date and not the Z.";

/**
 * A shift as a preview shows it: the day, the times and every detail that this
 * tool can set, so that none is overwritten that the person confirming has not seen.
 */
function shiftRecord(shift: Shift): string {
  const details = {
    reference_date: shift.reference_date === shift.date ? null : shift.reference_date,
    observations: shift.observations,
    location_type: shift.location_type,
    workplace_id: shift.workplace_id,
    half_day: shift.half_day,
    workable: shift.workable === false ? false : null,
  };
  const given = Object.entries(details)
    .filter(([, value]) => value !== null)
    .map(([field, value]) => `${field}=${quotedValue(value)}`);
  return shiftLine(shift) + (given.length > 0 ? ` (${given.join(', ')})` : '');
}

/** What the token is bound to: whose shift it is, and all that the preview showed */
const boundShift = (shift: Shift): string => `${shift.employee_id} ${shiftRecord(shift)}`;

/**
 * The shift that an edit request names, as a line of its preview. The request
 * carries both a person and a shift, and Factorial's reference does not say that
 * it checks that they go together. `bound` is what the token confirms: the
 * reason of a failed read can differ from one call to the next.
 */
async function requestedShift(
  shiftId: Id,
  employeeId: Id
): Promise<{ line: string; bound: string; now?: Shift }> {
  let shift: Shift;
  try {
    shift = await getShift(shiftId);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const bound = `\nShift ${shiftId} could not be read, so whose it is was not checked`;
    return { line: `${bound}: ${reason}`, bound };
  }
  let line = `\nShift ${shiftId} is now ${shiftRecord(shift)}`;
  if (toId(shift.employee_id) !== employeeId) {
    const owner = await resolveEmployeeName(toId(shift.employee_id)).catch(() => 'employee');
    line +=
      `, and it belongs to ${owner} (${shift.employee_id}), NOT to the person this ` +
      'request is for. Check the shift ID before you confirm';
  }
  return { line: `${line}.`, bound: boundShift(shift), now: shift };
}

/** The refusal of a change to a shift that is not of the person whom the call names, or nothing */
function ofAnother(named: Id | undefined, shift: Shift, owner: string): string {
  if (named === undefined || toId(shift.employee_id) === named) return '';
  return (
    `Error: shift ${shift.id} belongs to ${owner} (${shift.employee_id}), not to employee ${named}. ` +
    'Nothing was written. Check the shift ID, or leave employee_id out if the shift is the right one.'
  );
}

/** What a shift can hold beside its day and its times, as the tool's parameters name it */
interface ShiftDetails {
  reference_date?: string;
  observations?: string;
  location_type?: (typeof LOCATION_TYPES)[number];
  workplace_id?: Id;
  half_day?: (typeof HALF_DAY_VALUES)[number];
  workable?: boolean;
}

/** The details among the arguments of a call */
const shiftDetails = (args: ShiftDetails) => ({
  reference_date: args.reference_date,
  observations: args.observations,
  location_type: args.location_type,
  workplace_id: args.workplace_id,
  half_day: args.half_day,
  workable: args.workable,
});

/** The details that were given, one a line, so a preview shows all that is written */
function detailLines(details: ShiftDetails): string {
  return Object.entries(details)
    .filter(([, value]) => value !== undefined)
    .map(([field, value]) => `\n  ${field}: ${quotedValue(value)}`)
    .join('');
}

/** The time in an answer, which can come with its seconds or on a placeholder day */
const timeIn = (value: unknown): unknown =>
  typeof value === 'string' ? value.slice(value.indexOf('T') + 1).slice(0, 5) : value;

type SentValues = Record<string, string | number | boolean | undefined>;

/** A warning when the saved record does not show a value that was sent, else nothing */
function unsavedNote(answer: unknown, sent: SentValues): string {
  const missing = unsaved(answer, sent);
  return missing.length === 0
    ? ''
    : `\n\nFactorial's answer does not show the value given for: ${missing.join(', ')}. Check the record before writing again.`;
}

/** The names of the values that were sent and that the saved record does not show */
function unsaved(answer: unknown, sent: SentValues): string[] {
  const saved = answer as Record<string, unknown>;
  const record = {
    ...saved,
    clock_in: timeIn(saved.clock_in),
    clock_out: timeIn(saved.clock_out),
    // The reference spells it both ways
    half_day: saved.half_day === 'beginning_of_day' ? 'beggining_of_day' : saved.half_day,
  };
  // A time sent with an offset is saved as the time at the person's location
  const asked = Object.fromEntries(
    Object.entries(sent).filter(([, value]) => !isoWithOffset.safeParse(value).success)
  );
  return notShown({ record, asked });
}

type OpenShift = Awaited<ReturnType<typeof listOpenShifts>>[number];

/** When an open shift began, as YYYY-MM-DDTHH:MM. Its clock_in is on a placeholder day. */
function startOf(shift: OpenShift): string {
  const time = shift.clock_in.includes('T')
    ? shift.clock_in.slice(11, 16)
    : shift.clock_in.slice(0, 5);
  return `${shift.date}T${time}`;
}

/** Whose records a list holds. An empty list of ids asks for the whole company. */
function whoseRecords(ids: Id[] | undefined, configured: Id | undefined): string {
  if (ids && ids.length > 0) return `for employee${ids.length > 1 ? 's' : ''} ${ids.join(', ')}`;
  return configured
    ? 'company-wide (employee_ids: [] was passed)'
    : 'company-wide (no employee filter, no login is used and FACTORIAL_EMPLOYEE_ID is not set)';
}

/** What a line about an edit request is made of, so that a renamed field is not read as an empty one */
const REQUEST_FIELDS = ['approved', 'date', 'clock_in', 'clock_out', 'workable', 'reason'];

/** Which shift a request is about: two requests to delete one look the same without it */
function shiftOfRequest(request: EditTimesheetRequest): string {
  if (request.attendance_shift_id) return `shift ${request.attendance_shift_id}`;
  return request.request_type === 'create_shift' ? '-' : 'shift not said';
}

/** Factorial sends null while nobody has decided. Without the field, nobody knows whether somebody has */
function stateOfRequest({ approved }: { approved?: boolean | null }): string {
  if (approved === undefined) return 'state not known';
  return approved === null ? 'pending' : approved ? 'approved' : 'rejected';
}

export function registerAttendanceTool(server: McpServer) {
  server.registerTool(
    'factorial_attendance',
    {
      title: 'FactorialHR Attendance',
      description:
        'Attendance (registro horario): list, get, create, update and delete shift records; ' +
        'clock_in and clock_out: live clocking; status: whether somebody is clocked in, and ' +
        'who you are to this server; gaps and audit: days that do not match the contract; ' +
        'log_range and log_days enter many days at once; list_edit_requests ' +
        'and create_edit_request are for days whose timesheet is already signed off.\n\n' +
        'clock_in and clock_out record the current moment or, given date and time, the declared one. ' +
        'Refused before anything is written: a declared moment in the future, and a declared ' +
        'clock_out if nothing is open or if it would close a shift before it started or a day or more after.\n\n' +
        'Bulk writes, writes for another employee and edit requests preview first: nothing is written ' +
        'until the identical call is repeated with the confirmation_token of the preview within 15 minutes.\n\n' +
        'audit of one person, gaps and the log_range and log_days previews say in a Data read line how much of ' +
        'the window was read. audit gives as no_contract_data a workday up to today, not on full-day leave, ' +
        'without expected hours in Factorial, and any day up to today that Factorial says nothing of: ' +
        'log_range never writes such a day, log_days (explicit dates) can.\n\n' +
        "Times are HH:MM on the clock at the person's location, as Factorial shows them; the server " +
        'never converts them.\n\n' +
        'Declared time versus entry time: date, clock_in, clock_out and, for an overnight shift, ' +
        'reference_date are the declared working time, which the attendance sheet and the totals ' +
        'show. created_at, updated_at, in_source and out_source say when and how the record was entered: ' +
        'Factorial sets them, and no action here can set or change them. A record entered later for a past day correctly ' +
        'shows both dates.',
      inputSchema: {
        action: z
          .enum([
            'list',
            'get',
            'create',
            'update',
            'delete',
            'clock_in',
            'clock_out',
            'status',
            'gaps',
            'audit',
            'log_range',
            'log_days',
            'list_edit_requests',
            'create_edit_request',
          ])
          .describe('Action'),
        id: idParam.optional().describe('Shift ID (get, update, delete)'),
        employee_id: idParam
          .optional()
          .describe(
            'Employee ID. Defaults to you: the logged-in user, or FACTORIAL_EMPLOYEE_ID. update, delete: only checked against the owner of the shift'
          ),
        employee_ids: inputArray(idParam)
          .optional()
          .describe(
            'Employee IDs. list, list_edit_requests: defaults to you, [] is the whole company. audit: the totals of each of these people'
          ),
        start_on: z
          .string()
          .optional()
          .describe(
            'Start date YYYY-MM-DD (gaps, audit, log_range; list, unless ids or updated_at is given)'
          ),
        end_on: z
          .string()
          .optional()
          .describe(
            'End date YYYY-MM-DD (gaps, audit, log_range; list, unless ids or updated_at is given)'
          ),
        ids: inputArray(idParam).optional().describe('Shift IDs (list)'),
        updated_at: z.string().optional().describe('Updated on this date (list)'),
        workable: z
          .boolean()
          .optional()
          .describe('true: worked time, false: a break. An update may not save it'),
        half_day: z
          .enum(HALF_DAY_VALUES)
          .optional()
          .describe(
            'Half day marker. "beggining_of_day" is Factorial\'s spelling; do not correct it. An update may not save it'
          ),
        date: z
          .string()
          .optional()
          .describe(
            'YYYY-MM-DD: the shift date (create, update, create_edit_request) or, with time, declared day (clock_in, clock_out)'
          ),
        time: z
          .string()
          .optional()
          .describe('HH:MM: declared time (clock_in, clock_out), with date, if forgotten'),
        reference_date: z
          .string()
          .optional()
          .describe(
            'The day an overnight shift is attributed to (create, update). Must equal date unless the shift crosses midnight; it is not when the record was entered'
          ),
        clock_in: z
          .union([hhmm, isoWithOffset], TIME_EXPECTED)
          .optional()
          .describe(
            'HH:MM (create, update, create_edit_request; clocking: see time); create and update also take ISO 8601 with offset'
          ),
        clock_out: z
          .union([hhmm, isoWithOffset], TIME_EXPECTED)
          .optional()
          .describe(
            'HH:MM (create, update, create_edit_request; clocking: see time); create and update also take ISO 8601 with offset'
          ),
        observations: z.string().optional().describe('Free-text note'),
        location_type: z
          .enum(LOCATION_TYPES)
          .optional()
          .describe('Where the work was done. A clock_out now may not save it'),
        workplace_id: idParam.optional().describe('Location ID. A clock_out now may not save it'),
        segments: inputArray(SegmentInputSchema)
          .optional()
          .describe('Daily pattern (log_range): [{clock_in:"09:00",clock_out:"14:00"}, ...]'),
        days: inputArray(DayInputSchema)
          .optional()
          .describe('Days to write (log_days): [{date:"2026-03-02",segments:[...]}, ...]'),
        skip_leave: z
          .boolean()
          .optional()
          .default(true)
          .describe(
            'Skip days covered by approved leave. A day with partial leave is skipped by log_range, and written by log_days with the leave named in the preview'
          ),
        jitter_minutes: z
          .number()
          .int()
          .min(0)
          .max(30)
          .optional()
          .default(0)
          .describe(
            'log_range/log_days: move each segment on its own by up to this many minutes, keeping its length unless it would run into its neighbour or past midnight. 5 to 10 suits approximate hours. To move whole days use variation_minutes'
          ),
        format: z
          .enum(['summary', 'table', 'json'])
          .optional()
          .default('summary')
          .describe(
            'audit: "summary" lists the days that need attention, "table" all of them, "json" the full ledger. expected counts bank holidays and leave at full contract minutes; workday expected is what tracked hours should meet'
          ),
        tolerance_minutes: z
          .number()
          .int()
          .min(0)
          .max(120)
          .optional()
          .default(15)
          .describe(
            'gaps/audit: a day within this many minutes of the expected total counts as complete. A few minutes over is normal and needs no correction'
          ),
        statuses: inputArray(
          z.enum([
            'future',
            'weekend',
            'bank_holiday',
            'not_workable',
            'no_contract_data',
            'on_leave',
            'half_day_leave',
            'complete',
            'missing',
            'short',
            'over',
          ])
        )
          .optional()
          .describe(
            'audit: list only days with these statuses. Default: missing, short, over, half_day_leave and no_contract_data'
          ),
        exclude_dates: inputArray(z.string())
          .optional()
          .describe('log_range: dates (YYYY-MM-DD) in the range that were not worked'),
        variation_minutes: z
          .number()
          .int()
          .min(0)
          .max(120)
          .optional()
          .default(0)
          .describe(
            'log_range/log_days: move each whole day by up to this many minutes, its segments together'
          ),
        fields: z
          .enum(['full', 'compact'])
          .optional()
          .default('full')
          .describe(
            'list: "compact" returns date, clock_in, clock_out, minutes and in_source only, with employee_id unless the list is of one person; ' +
              '"full" (default) returns id, employee_id, date, clock_in, clock_out, minutes, ' +
              'in_source and observations. Both add workable: false to a break. The complete record: action "get"'
          ),
        confirmation_token: z
          .string()
          .optional()
          .describe(
            'Token from the preview of this same call. If what would be written or the shifts around it changed, it is refused and a new preview is returned'
          ),
        page: z.number().optional().default(1).describe('Page number (list)'),
        limit: z.number().optional().default(100).describe('Items per page (list)'),
        confirm: z.boolean().optional().describe('Confirm delete'),
        reason: z
          .string()
          .optional()
          .describe('Why the timesheet needs changing (create_edit_request, required)'),
        request_type: z
          .enum(['create_shift', 'delete_shift', 'update_shift'])
          .optional()
          .describe(
            'What to ask for (create_edit_request), create_shift when left out. create_shift requires date; the other two require attendance_shift_id'
          ),
        attendance_shift_id: idParam
          .optional()
          .describe('The shift the request refers to (create_edit_request)'),
      },
    },
    async args => {
      // What clocking in or out now records, also when it waits for another call
      const arrived = new Date();
      const answer = async () => {
        switch (args.action) {
          case 'list': {
            // Like every other action, list defaults to the configured identity.
            // An explicit empty employee_ids asks for the whole company.
            const configured = getConfiguredEmployeeId();
            const employeeIds =
              args.employee_ids ??
              (args.employee_id ? [args.employee_id] : configured ? [configured] : undefined);
            const scope = whoseRecords(employeeIds, configured);
            const result = await listShifts({
              employee_ids: employeeIds && employeeIds.length > 0 ? employeeIds : undefined,
              start_on: args.start_on,
              end_on: args.end_on,
              ids: args.ids,
              updated_at: args.updated_at,
              workable: args.workable,
              half_day: args.half_day,
              page: args.page,
              limit: args.limit,
            });
            const summary = result.data.map(s =>
              args.fields === 'compact'
                ? {
                    // Whose it is, unless the list is of one person
                    ...(employeeIds?.length !== 1 && { employee_id: s.employee_id }),
                    date: s.date,
                    clock_in: s.clock_in,
                    clock_out: s.clock_out,
                    minutes: s.minutes,
                    in_source: s.in_source,
                    ...aBreak(s),
                  }
                : {
                    id: s.id,
                    employee_id: s.employee_id,
                    date: s.date,
                    clock_in: s.clock_in,
                    clock_out: s.clock_out,
                    minutes: s.minutes,
                    in_source: s.in_source,
                    ...aBreak(s),
                    observations: s.observations,
                  }
            );
            const both =
              args.employee_ids && args.employee_id
                ? 'employee_ids decided whose shifts are listed, not employee_id.\n\n'
                : '';
            const missing = new Set(args.ids).size - (result.meta.total ?? 0);
            const onlyYours =
              missing > 0 && !args.employee_ids && !args.employee_id && configured
                ? `Of the ids, ${missing} ${missing === 1 ? 'is' : 'are'} not in this list. Only the shifts of employee ${configured}, who you are to this server, were looked at, and only those that fit every filter: for a shift of somebody else, pass employee_ids: [].\n\n`
                : '';
            const { start_on, end_on, updated_at } = args;
            const reversed =
              start_on && end_on && start_on > end_on && [start_on, end_on].every(isCalendarDate)
                ? `start_on ${start_on} is after end_on ${end_on}, so no day is between them: were they meant the other way round?\n\n`
                : '';
            return textResponse(
              `${notDays({ start_on, end_on, updated_at }, 'shifts')}${reversed}${both}${onlyYours}Found ${result.meta.total} shift${result.meta.total === 1 ? '' : 's'} ${scope}${narrowedBy(
                {
                  start_on: args.start_on,
                  end_on: args.end_on,
                  ids: args.ids?.length ? args.ids.join(', ') : undefined,
                  updated_at: args.updated_at,
                  workable: args.workable,
                  half_day: args.half_day,
                }
              )} (${formatPaginationInfo(result.meta)}; paging is ` +
                `client-side, the API returned everything in range). ${CLOCK_NOTE}\n\n` +
                asJson(summary) +
                (await getUnknownIdNote(
                  ...(employeeIds ?? []).filter(
                    id => !result.data.some(shift => String(shift.employee_id) === String(id))
                  )
                ))
            );
          }

          case 'get': {
            if (!args.id) return textResponse('Error: id is required');
            const shift = await getShift(args.id);
            return textResponse(`Shift details. ${CLOCK_NOTE}\n\n${asJson(shift)}`);
          }

          case 'create': {
            if (!args.date) return textResponse('Error: date (YYYY-MM-DD) is required');
            const employeeId = resolveTargetEmployeeId(args.employee_id);
            const name = await resolveEmployeeName(employeeId);
            const details = shiftDetails(args);
            const input = {
              employee_id: employeeId,
              date: args.date,
              clock_in: args.clock_in,
              clock_out: args.clock_out,
              ...details,
            };
            const refused = refusalOf(CreateShiftInputSchema.safeParse(input));
            if (refused) return textResponse(refused);
            // The day that it counts for can be another one
            const [first, last] = [args.date, input.reference_date ?? args.date].sort();
            const seen: string[] = [];
            const [there, onLeave, clock, employment] = await Promise.all([
              shiftAlreadyThere({ ...input, date: args.date }),
              leaveOnDay(employeeId, args.date, seen),
              clockOf(employeeId, arrived),
              employmentNote(employeeId, first, last, { fresh: true }),
            ]);
            const early = notWorkedYet(clock, arrived, { ...input, date: args.date });
            const note = [early, employment, onLeave, overMidnight(args.date, input), there]
              .map(text => text && `\n\n${text}`)
              .join('');
            const gate = requireTargetConfirmation({
              operation: 'create_shift',
              employeeId,
              readsWhatIsThere: true,
              // With what is there, so that a shift which appeared after the preview is shown first
              fingerprint: payloadFingerprint({ input, there, employment }),
              warnings: seen,
              preview: `Create shift for ${name} (${employeeId}) on ${args.date} ${args.clock_in ?? '?'}-${args.clock_out ?? 'open'}${detailLines(details)}${note}`,
              token: args.confirmation_token,
              // Hours that have not come yet, and a second record of the same hours
              always: early !== '' || there !== '',
            });
            if (!gate.proceed) return textResponse(gate.message);
            const shift = await createShift(input);
            return textResponse(
              `Shift created for ${name} (${employeeId}): ${args.date} ${args.clock_in ?? '?'}-${args.clock_out ?? 'open'}.${unsavedNote(shift, input)}${note}\n\n` +
                `${asJson(shift)}\n\n${CLOCK_NOTE}\n\n${entryTimeNote(shift.workable)}`
            );
          }

          case 'update': {
            if (!args.id) return textResponse('Error: id is required');
            const existing = await getShift(args.id);
            const employeeId = toId(existing.employee_id);
            const name = await resolveEmployeeName(employeeId);
            const notTheirs = ofAnother(args.employee_id, existing, name);
            if (notTheirs) return textResponse(notTheirs);
            const input = {
              date: args.date,
              clock_in: args.clock_in,
              clock_out: args.clock_out,
              ...shiftDetails(args),
            };
            const changes = Object.entries(input)
              .filter(([, v]) => v !== undefined)
              .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
              .join(', ');
            if (!changes) return textResponse('Error: nothing to update');
            const refused = refusalOf(UpdateShiftInputSchema.safeParse(input));
            if (refused) return textResponse(refused);
            const { date, clock_in, clock_out } = input;
            const moved = date ?? clock_in ?? clock_out;
            const then = {
              employee_id: employeeId,
              date: date ?? existing.date,
              clock_in: clock_in ?? keptTime(existing.clock_in, existing.date, date),
              clock_out: clock_out ?? keptTime(existing.clock_out, existing.date, date),
            };
            // The day that it counts for can be another one
            const [first, last] = [then.date, input.reference_date ?? then.date].sort();
            const seen: string[] = [];
            const [there, onLeave, clock, employment] = await Promise.all([
              moved && shiftAlreadyThere(then, args.id),
              moved && leaveOnDay(employeeId, then.date, seen),
              moved && clockOf(employeeId, arrived),
              (moved ?? input.reference_date) &&
                employmentNote(employeeId, first, last, { fresh: true }),
            ]);
            const early = clock ? notWorkedYet(clock, arrived, then) : '';
            const ahead = [
              early,
              employment,
              onLeave,
              (clock_in ?? clock_out) && overMidnight(then.date, then),
              there,
            ]
              .map(text => text && `\n\n${text}`)
              .join('');
            const counted = existing.reference_date ?? existing.date;
            const stays =
              date !== undefined &&
              date !== existing.date &&
              date !== counted &&
              !input.reference_date
                ? `\n\nThe day that this shift counts for (reference_date) is ${plainLine(counted)}, and this does not change it. ` +
                  `Whether Factorial moves it by itself is not known: give reference_date ${date} too if it should count for that day.`
                : '';
            const gate = requireTargetConfirmation({
              operation: 'update_shift',
              employeeId,
              // With the shift as the preview showed it: one that changed since is shown first
              fingerprint: payloadFingerprint({
                id: args.id,
                input,
                shown: boundShift(existing),
                there,
                employment,
              }),
              warnings: seen,
              readsWhatIsThere: true,
              preview: `Update shift ${args.id} of ${name} (${employeeId}), currently ${shiftRecord(existing)}: ${changes}${ahead}${stays}`,
              token: args.confirmation_token,
              always: early !== '',
            });
            if (!gate.proceed) return textResponse(gate.message);
            // One's own shift is changed without a preview, so this is where it is seen
            const before = `Before: ${shiftRecord(existing)}.`;
            const shift = await noted(
              ofRead('Shift', existing, updateShift(args.id, input)),
              () => before
            );
            // A time with an offset cannot be compared, so it does not show that anything was saved
            const missing = unsaved(shift, input);
            if (nothingNew(missing, unsaved(existing, input))) {
              const now = `The answer has: ${shiftRecord(shift)}.`;
              throw notUpdated(`shift ${args.id}`, missing, `${before} ${now}`);
            }
            const still =
              stays && shift.reference_date && shift.reference_date !== date
                ? `\n\nIt still counts for ${plainLine(shift.reference_date)} (reference_date), not for ${date}: ` +
                  `update it with reference_date ${date} if that is wrong.`
                : '';
            return textResponse(
              `Shift updated: ${shiftLine(shift)}.${unsavedNote(shift, input)} ${before}${ahead}${still}\n\n` +
                `${asJson(shift)}\n\n${CLOCK_NOTE}\n\n${entryTimeNote(shift.workable)}`
            );
          }

          case 'delete': {
            if (!args.id) return textResponse('Error: id is required');
            if (args.employee_id !== undefined) {
              // Before the question, which a wrong person must not get
              const asked = await getShift(args.id);
              const owner = await resolveEmployeeName(toId(asked.employee_id));
              const notTheirs = ofAnother(args.employee_id, asked, owner);
              if (notTheirs) return textResponse(notTheirs);
            }
            const check = checkConfirmation('delete_shift', args.confirm, args.id);
            if (check.needsConfirmation) {
              return textResponse(await aboutTarget('delete_shift', args.id, check.message));
            }
            const existing = await getShift(args.id);
            const employeeId = toId(existing.employee_id);
            const name = await resolveEmployeeName(employeeId);
            const gate = requireTargetConfirmation({
              operation: 'delete_shift',
              employeeId,
              fingerprint: payloadFingerprint({ id: args.id, shown: boundShift(existing) }),
              preview: `Delete shift ${args.id} of ${name} (${employeeId}), ${shiftRecord(existing)}`,
              token: args.confirmation_token,
            });
            if (!gate.proceed) {
              // The preview shows the shift, so it is the question that the next confirmation answers
              rememberQuestion('delete_shift', args.id, { change: '' });
              return textResponse(gate.message);
            }
            const was = await whatItWas('delete_shift', args.id);
            await deleteShift(args.id);
            return textResponse(`Shift ${args.id} of ${name} deleted successfully. ${was}`);
          }

          case 'clock_in':
          case 'clock_out': {
            const employeeId = resolveTargetEmployeeId(args.employee_id);
            const name = await resolveEmployeeName(employeeId);
            let now = arrived;
            const declared = args.date !== undefined || args.time !== undefined;
            // Both are set together whenever declared is true; the block below
            // returns before this point otherwise. Narrowed once here so the
            // declared-path calls below don't have to repeat the check.
            let declaredDate: string | undefined;
            let declaredTime: string | undefined;
            if (declared) {
              if (args.date === undefined || args.time === undefined) {
                return textResponse(
                  'Error: date and time must be given together to declare a moment. Give both, or ' +
                    'neither to record the current moment.'
                );
              }
              declaredDate = args.date;
              declaredTime = args.time;
              // Compared below with the time at the person's location, purely
              // to refuse a future moment; this Date is never sent to Factorial. What is sent for
              // a declared moment is the bare HH:MM, via createShift/updateShift
              // below, which Factorial applies as it is, never in the zone of the
              // server's. Only the undeclared (live) path below still sends an
              // absolute instant, where the server's offset is correct because
              // the instant is unambiguous regardless of zone.
              // This also refuses a date or time that does not exist.
              now = declaredMoment(declaredDate, declaredTime);
              // A declared moment in the future is never a record of work done.
              const clock = await clockOf(employeeId, arrived);
              // Compared as text: a Date of this computer moves the hour that its
              // own zone skips in spring.
              if (`${declaredDate}T${declaredTime}` > `${clock.today}T${clock.time}`) {
                return textResponse(
                  `Error: ${args.date} ${args.time} is in the future: it is ${clock.today} ${clock.time} in ${clock.zone}. ` +
                    'A shift records work that has already happened, so the declared moment must not be later than now.'
                );
              }
            }

            let openShift: OpenShift | undefined;
            let severalOpen = false;
            if (args.action === 'clock_out' && declared) {
              const open = await listOpenShifts(employeeId);
              if (open.length === 0) {
                return refusalResponse(
                  `Nothing is open for ${name} (${employeeId}), so there is no shift to close at ` +
                    `${args.date} ${args.time}. Nothing was written. To record a whole past shift, ` +
                    'use action create with date, clock_in and clock_out.'
                );
              }
              const end = `${args.date}T${args.time}`;
              const byStart = open.sort((a, b) => startOf(a).localeCompare(startOf(b)));
              severalOpen = open.length > 1;
              openShift = byStart.filter(shift => startOf(shift) <= end).at(-1);
              if (!openShift) {
                return textResponse(
                  `Error: ${args.date} ${args.time} is before the open shift started ` +
                    `(${startOf(byStart[0]).replace('T', ' ')}). Nothing was written.`
                );
              }
              // Only a time is recorded, so a day more than the shift can hold would be lost
              const start = startOf(openShift);
              const dayLater = new Date(Date.parse(`${start}:00Z`) + 24 * 60 * 60 * 1000);
              if (end >= dayLater.toISOString().slice(0, 16)) {
                return textResponse(
                  `Error: ${args.date} ${args.time} is 24 hours or more after open shift ${openShift.id} ` +
                    `started (${start.replace('T', ' ')}). A shift ends within a day of its start, so ` +
                    'Factorial would record other hours. Nothing was written.'
                );
              }
            }

            const details = {
              location_type: args.location_type,
              workplace_id: args.workplace_id,
              observations: args.observations,
            };
            const input = { employee_id: employeeId, ...details };
            const refused = refusalOf(ClockInputSchema.safeParse(input));
            if (refused) return textResponse(refused);
            const verb = args.action === 'clock_in' ? 'Clock in' : 'Clock out';
            // What a detail given now replaces. The list of open shifts does not hold the observations.
            const replaces =
              openShift !== undefined && Object.values(details).some(value => value !== undefined);
            const closing =
              openShift && replaces ? await readBefore(getShift(toId(openShift.id))) : null;
            const isNow = closing
              ? shiftRecord(closing)
              : 'not known, because the shift could not be read. A detail given now replaces what it holds';
            const seen: string[] = [];
            // Read beside the shifts, and it never fails
            const leaveThen =
              args.action === 'clock_in' && declaredDate !== undefined
                ? leaveOnDay(employeeId, declaredDate, seen)
                : '';
            const there =
              args.action === 'clock_in' && declaredDate !== undefined
                ? await shiftAlreadyThere({
                    employee_id: employeeId,
                    date: declaredDate,
                    clock_in: declaredTime,
                  })
                : openShift !== undefined
                  ? await shiftAlreadyThere(
                      {
                        employee_id: employeeId,
                        date: openShift.date,
                        clock_in: startOf(openShift).slice(11),
                        clock_out: declaredTime,
                      },
                      toId(openShift.id)
                    )
                  : '';
            // Said, and not bound to the token: it never decides what is written
            const open =
              args.action === 'clock_in' && !declared ? await openAlready(employeeId, seen) : '';
            const isOwnNow =
              !declared &&
              isConfiguredIdentity(employeeId) &&
              args.confirmation_token === undefined;
            // Somebody else's clock-out has a preview, so it says what is open
            const closesNow =
              args.action === 'clock_out' && !declared && !isOwnNow
                ? await openToClose(employeeId)
                : '';
            // The clock at the person's location, which is the one Factorial shows
            let moment = `${args.date} ${args.time}`;
            let clockThere: LocalClock | undefined;
            // A shift that ends after midnight is one of the day on which it began
            let day = openShift?.date ?? args.date;
            if (!declared) {
              const clock = await clockOf(employeeId, now);
              moment = `${clock.today} ${clock.time} in ${clock.zone}`;
              day = clock.today;
              clockThere = clock;
            }
            // Not for one's own clocking now, which waits for as little as possible
            const employment =
              day && !isOwnNow ? await employmentNote(employeeId, day, day, { fresh: true }) : '';
            const onLeave = await leaveThen;
            const note = [there || open, onLeave, employment]
              .filter(Boolean)
              .map(text => `\n\n${text}`)
              .join('');
            const gate = requireTargetConfirmation({
              operation: args.action,
              employeeId,
              readsWhatIsThere: true,
              // Bound to the person, the payload and the declared moment (if any), not the second.
              fingerprint: payloadFingerprint({
                action: args.action,
                input,
                declared: declared ? { date: args.date, time: args.time } : null,
                // The shift that the preview named, and no other
                closes: openShift ? { id: openShift.id, start: startOf(openShift) } : null,
                ...(replaces && { shown: closing ? boundShift(closing) : null }),
                there,
                closesNow,
                employment,
              }),
              warnings: seen,
              preview:
                `${verb} ${name} (${employeeId}) ${declared ? moment : `now (${moment}); what is recorded is the moment of the confirming call`}` +
                (openShift
                  ? `, closing ${openShift.workable === false ? 'the break' : 'shift'} ${openShift.id}, open since ${startOf(openShift).replace('T', ' ')}` +
                    (severalOpen
                      ? '. Other shifts are open too: to close another one, use action update with its id'
                      : '')
                  : '') +
                detailLines(details) +
                (replaces ? `\nThe shift is now: ${isNow}.` : '') +
                (closesNow && `\n${closesNow}`) +
                note,
              token: args.confirmation_token,
              // With several open, the caller has to see which one this closes; a declared
              // clock-in on top of another shift would be a second record of the same hours
              always: severalOpen || (args.action === 'clock_in' && there !== ''),
            });
            if (!gate.proceed) return textResponse(gate.message);

            // A declared moment is a wall-clock time at the person's location (bare
            // HH:MM), never an absolute instant: it goes through the same
            // create/update shift endpoints the create/update actions use,
            // which Factorial applies as it is. The clock_in/
            // clock_out endpoints below take an absolute instant (`now` with a
            // server offset) and are only correct when there is no declared
            // moment, because an instant is unambiguous regardless of the
            // server's zone.
            const declaredValues = declared
              ? args.action === 'clock_in'
                ? { date: declaredDate, clock_in: declaredTime }
                : { date: openShift?.date, clock_out: declaredTime }
              : {};
            // One's own shift is closed without a preview, so this is where it is seen
            const before = replaces ? `Before: ${isNow}.` : '';
            const shift = declared
              ? args.action === 'clock_in'
                ? await createShift({
                    employee_id: employeeId,
                    date: declaredDate as string,
                    clock_in: declaredTime,
                    ...details,
                  })
                : await noted(
                    updateShift(toId((openShift as OpenShift).id), {
                      // The shift's own day: a shift closed after midnight keeps it
                      date: (openShift as OpenShift).date,
                      clock_out: declaredTime,
                      ...details,
                    }),
                    () => before
                  )
              : args.action === 'clock_in'
                ? await clockIn(input, now)
                : await clockOut(input, now);
            const counts = shift.workable ?? openShift?.workable;
            const long =
              args.action === 'clock_out' && !declared
                ? shift.clock_out
                  ? clockThere && closedLongAgo(shift, clockThere)
                  : "Factorial's answer shows no end of the shift, so it may still be open. Look at status before you report it or clock out again."
                : '';
            // Somebody who forgot to end a break would lose the hours worked after it
            const brokeOff =
              args.action === 'clock_out' && counts === false
                ? `This ended a break, not work: shift ${shift.id}, ${shiftLine(shift)}. If the person is ` +
                  'working now, use clock_in, or that work is not recorded. If work went on between the break and this ' +
                  'clock-out, ask when the break ended: then correct its end with action update and ' +
                  'record the work after it with action create. '
                : '';
            return textResponse(
              `${verb} recorded for ${name} (${employeeId}) at ${moment}:${unsavedNote(shift, { ...details, ...declaredValues })}${long && `\n\n${long}`}${note}` +
                `${before && `\n\n${before}`}\n\n` +
                `${asJson(shift)}\n\n${CLOCK_NOTE}\n\n${brokeOff}${entryTimeNote(counts)}`
            );
          }

          case 'status': {
            const employeeId = resolveTargetEmployeeId(args.employee_id);
            const name = await resolveEmployeeName(employeeId);
            const configured = getConfiguredEmployeeId();
            const open = await listOpenShifts(employeeId);
            const lines: string[] = [];
            if (configured !== undefined) {
              const configuredName =
                configured === employeeId ? name : await resolveEmployeeName(configured);
              lines.push(`Configured identity: ${configuredName} (${configured})`);
            } else {
              lines.push(
                'Configured identity: none (no login is used and FACTORIAL_EMPLOYEE_ID is not set)'
              );
            }
            if (open.length === 0) {
              lines.push(`${name} (${employeeId}) is not clocked in.`);
            } else {
              for (const shift of open) {
                const time = shift.clock_in.includes('T')
                  ? shift.clock_in.slice(11, 16)
                  : shift.clock_in;
                lines.push(
                  `${name} (${employeeId}) is ${shift.workable === false ? 'on a break' : 'clocked in'} since ${time} on ${shift.date} (shift ${shift.id}). ` +
                    "The API reports this time with a Z suffix, but it is the time on the clock at the person's location, not UTC."
                );
              }
            }
            return textResponse(lines.join('\n'));
          }

          case 'gaps': {
            if (!args.start_on || !args.end_on) {
              return textResponse('Error: start_on and end_on (YYYY-MM-DD) are required');
            }
            const employeeId = resolveTargetEmployeeId(args.employee_id);
            const name = await resolveEmployeeName(employeeId);
            const { gaps, coverage, judged } = await findGaps(
              employeeId,
              args.start_on,
              args.end_on,
              args.tolerance_minutes
            );
            return textResponse(
              formatGaps({
                employee: { id: employeeId, name },
                startOn: args.start_on,
                endOn: args.end_on,
                gaps,
                coverage,
                judged,
                toleranceMinutes: args.tolerance_minutes,
              })
            );
          }

          case 'audit': {
            if (!args.start_on || !args.end_on) {
              return textResponse('Error: start_on and end_on (YYYY-MM-DD) are required');
            }
            if (args.employee_ids) {
              if (args.employee_id !== undefined) {
                return textResponse(
                  'Error: give employee_ids or employee_id, not both. Nothing was read.'
                );
              }
              const people = [...new Map(args.employee_ids.map(id => [String(id), id])).values()];
              if (people.length === 0) {
                return textResponse(
                  'Error: employee_ids is empty, so it names nobody. Nothing was read.'
                );
              }
              people.forEach(id => validateId(id, 'employee'));
              const window = { startOn: args.start_on, endOn: args.end_on };
              const { tolerance_minutes: toleranceMinutes } = args;
              const { ledgers, unknown } = await buildLedgers(
                people,
                window.startOn,
                window.endOn,
                toleranceMinutes
              );
              return textResponse(
                (args.statuses?.length || (args.format && args.format !== 'summary')
                  ? 'format and statuses are not used: they are for the audit of one person.\n\n'
                  : '') +
                  (unknown.length > 0
                    ? `Not in this answer, because Factorial gives no employee for ${unknown.length === 1 ? 'this ID' : 'these IDs'}: ${unknown.join(', ')}.\n\n`
                    : '') +
                  formatAudits(ledgers, { ...window, toleranceMinutes })
              );
            }
            const employeeId = resolveTargetEmployeeId(args.employee_id);
            const name = await resolveEmployeeName(employeeId);
            const { ledger, coverage } = await buildLedger(
              employeeId,
              args.start_on,
              args.end_on,
              args.tolerance_minutes
            );
            return textResponse(
              (args.statuses?.length && args.format && args.format !== 'summary'
                ? 'statuses narrows only the summary, so the days here are of every status.\n\n'
                : '') +
                formatAudit({
                  employee: { id: employeeId, name },
                  startOn: args.start_on,
                  endOn: args.end_on,
                  ledger,
                  coverage,
                  toleranceMinutes: args.tolerance_minutes,
                  format: args.format,
                  statuses: args.statuses,
                })
            );
          }

          case 'list_edit_requests': {
            const configured = getConfiguredEmployeeId();
            const employeeIds =
              args.employee_ids ??
              (args.employee_id ? [args.employee_id] : configured ? [configured] : undefined);
            const both =
              args.employee_ids && args.employee_id
                ? 'employee_ids decided whose requests are listed, not employee_id.\n\n'
                : '';
            const requests = await listEditTimesheetRequests(employeeIds);
            const scope = whoseRecords(employeeIds, configured);
            if (requests.length === 0) {
              return textResponse(
                `${both}No edit timesheet requests on record ${scope}.${await getUnknownIdNote(...(employeeIds ?? []))}`
              );
            }
            const lines = requests.map(
              r =>
                `  ${r.id}  employee ${r.employee_id}  ${r.date ?? '-'}  ${quotedValue(r.request_type).slice(1, -1).padEnd(12)} ${shiftOfRequest(r)} ${stateOfRequest(r)}  ${r.clock_in ? shownTime(r.clock_in) : '-'}-${r.clock_out ? shownTime(r.clock_out) : '-'}${r.workable === false ? ' (not counted as work)' : ''}  ${plainLine(r.reason ?? '').replace(/\s+/g, ' ')}`
            );
            return textResponse(
              `${both}${requests.length} edit timesheet request${requests.length === 1 ? '' : 's'} ${scope} (request, employee, day, what, shift, state, hours, reason):\n\n${lines.join('\n')}${notSent(requests, REQUEST_FIELDS)}`
            );
          }

          case 'create_edit_request': {
            const requestType = args.request_type ?? ('create_shift' as const);
            if (requestType === 'create_shift' && !args.date) {
              return textResponse(
                'Error: date (YYYY-MM-DD) is required for a create_shift edit request'
              );
            }
            if (
              (requestType === 'update_shift' || requestType === 'delete_shift') &&
              !args.attendance_shift_id
            ) {
              return textResponse(
                `Error: attendance_shift_id is required for a ${requestType} edit request, ` +
                  'so the request names the shift it refers to'
              );
            }
            if (!args.reason || args.reason.trim() === '') {
              return textResponse(
                'Error: reason is required. A person approves this request and needs to know why it was filed.'
              );
            }
            const employeeId = resolveTargetEmployeeId(args.employee_id);
            const input = {
              employee_id: employeeId,
              request_type: requestType,
              date: args.date,
              clock_in: args.clock_in,
              clock_out: args.clock_out,
              reason: args.reason,
              observations: args.observations,
              attendance_shift_id: args.attendance_shift_id,
            };
            // Before the preview: a request that cannot be sent gets no token
            const refused = refusalOf(CreateEditTimesheetRequestInputSchema.safeParse(input));
            if (refused) return textResponse(refused);
            const name = await resolveEmployeeName(employeeId);
            const shiftNow: Awaited<ReturnType<typeof requestedShift>> = args.attendance_shift_id
              ? await requestedShift(args.attendance_shift_id, employeeId)
              : { line: '', bound: '' };
            const there = await requestAlreadyThere(input);
            const day = args.date ?? shiftNow.now?.date;
            const changed = requestType === 'update_shift' ? shiftNow.now : undefined;
            const early =
              day &&
              (args.date || args.clock_in || args.clock_out) &&
              requestType !== 'delete_shift'
                ? notWorkedYet(await clockOf(employeeId, arrived), arrived, {
                    date: day,
                    // What an update leaves out stays as it is in the shift
                    clock_in:
                      args.clock_in ?? keptTime(changed?.clock_in, changed?.date, args.date),
                    clock_out:
                      args.clock_out ?? keptTime(changed?.clock_out, changed?.date, args.date),
                  })
                : '';
            // A deleted shift keeps its times, and what an update leaves out stays
            const odd =
              (args.clock_in || args.clock_out) && requestType !== 'delete_shift'
                ? overMidnight(day, {
                    clock_in:
                      args.clock_in ?? keptTime(changed?.clock_in, changed?.date, args.date),
                    clock_out:
                      args.clock_out ?? keptTime(changed?.clock_out, changed?.date, args.date),
                  })
                : '';
            const employment = day
              ? await employmentNote(employeeId, day, day, { fresh: true })
              : '';
            const gate = requireTargetConfirmation({
              operation: 'create_edit_request',
              employeeId,
              readsWhatIsThere: true,
              fingerprint: payloadFingerprint({ input, shift: shiftNow.bound, there, employment }),
              preview:
                `File an edit timesheet request for ${name} (${employeeId}): ${requestType}` +
                (args.date ? ` on ${args.date}` : '') +
                (args.attendance_shift_id ? ` for shift ${args.attendance_shift_id}` : '') +
                // A request to delete a shift has no times of its own
                (requestType === 'delete_shift' && !args.clock_in && !args.clock_out
                  ? ''
                  : ` ${args.clock_in ?? '?'}-${args.clock_out ?? '?'}`) +
                `${shiftNow.line}\n` +
                `Reason: ${args.reason}\n` +
                (args.observations === undefined
                  ? ''
                  : `Observations: ${JSON.stringify(args.observations)}\n`) +
                'A person approves this request in Factorial and is notified of it.' +
                (odd && `\n${odd}`) +
                (early && `\n${early}`) +
                (employment && `\n${employment}`) +
                (there && `\n${there}`),
              token: args.confirmation_token,
              always: true,
            });
            if (!gate.proceed) return textResponse(gate.message);
            const created = await createEditTimesheetRequest(input);
            return textResponse(
              `Edit request ${created.id} filed for ${name} (${employeeId}). ` +
                `It takes effect only once someone approves it in Factorial.${unsavedNote(created, input)}${odd && `\n\n${odd}`}${early && `\n\n${early}`}${employment && `\n\n${employment}`}${there && `\n\n${there}`}\n\n` +
                asJson(created)
            );
          }

          case 'log_range':
          case 'log_days': {
            if (args.observations !== undefined && args.observations.length > 500) {
              return textResponse('Error: observations must be 500 characters or fewer');
            }
            const employeeId = resolveTargetEmployeeId(args.employee_id);
            const name = await resolveEmployeeName(employeeId);
            let request: PlanRequest;
            if (args.action === 'log_range') {
              if (!args.start_on || !args.end_on || !args.segments) {
                return textResponse(
                  'Error: start_on, end_on (YYYY-MM-DD) and segments ([{clock_in, clock_out}]) are required'
                );
              }
              const dates = daysOfWindow(args.start_on, args.end_on);
              const outside = (args.exclude_dates ?? []).filter(date => !dates.includes(date));
              if (outside.length > 0) {
                return textResponse(
                  `Error: exclude_dates has ${firstFew(outside.map(date => quotedValue(date)))}, which ${outside.length === 1 ? 'is no day' : 'are no days'} of this ` +
                    'range, so nothing would be left out for that. Nothing was written. Give every day to leave out as YYYY-MM-DD, or ask which one is meant.'
                );
              }
              request = {
                mode: 'range',
                employee_id: employeeId,
                dates,
                segments: args.segments,
                skip_leave: args.skip_leave,
                jitter_minutes: args.jitter_minutes,
                exclude_dates: args.exclude_dates,
                variation_minutes: args.variation_minutes,
              };
            } else {
              if (!args.days || args.days.length === 0) {
                return textResponse('Error: days ([{date, segments}]) is required');
              }
              request = {
                mode: 'days',
                employee_id: employeeId,
                days: args.days,
                skip_leave: args.skip_leave,
                jitter_minutes: args.jitter_minutes,
                variation_minutes: args.variation_minutes,
              };
            }
            const window = requestWindow(request);
            const { plan, facts } = await planBackfill(request, window.start, window.end);
            const preview = formatPlanPreview(
              plan,
              { id: employeeId, name },
              window,
              request,
              args.observations,
              facts.coverage
            );

            if (plan.writes.length === 0) {
              return textResponse(`${preview}\n\nNothing to write.`);
            }

            const gate = requireTargetConfirmation({
              operation: 'backfill_shifts',
              employeeId,
              fingerprint: planFingerprint(employeeId, plan.writes, args.observations, {
                ...plan,
                said: [facts.coverage?.employment, facts.coverage?.not_known, facts.undecided],
              }),
              readsWhatIsThere: true,
              preview,
              token: args.confirmation_token,
              always: true,
            });
            if (!gate.proceed) return textResponse(gate.message);

            const result = await executeBackfill(employeeId, plan.writes, args.observations);
            const compared = result.written.map((write, index) => {
              const { date, clock_in, clock_out } = write;
              const sent = { date, clock_in, clock_out, observations: args.observations };
              const saved = result.saved[index];
              return { write, saved, missing: unsaved(saved, sent) };
            });
            const asPlanned = compared.filter(c => c.missing.length === 0).map(c => c.write);
            const differing = compared.filter(c => c.missing.length > 0);
            const writtenMinutes = asPlanned.reduce(
              (sum, w) => sum + parseHHMM(w.clock_out) - parseHHMM(w.clock_in),
              0
            );
            const lines = [
              `Wrote ${result.written.length} of ${plan.writes.length} shift record${plan.writes.length === 1 ? '' : 's'} for ${name} (${employeeId})` +
                (differing.length === 0
                  ? `, ${hours(writtenMinutes)}.`
                  : `, but ${differing.length === result.written.length ? '' : `${differing.length} of them `}not as planned.`),
            ];
            if (differing.length > 0) {
              lines.push('', "Factorial's answer shows something else than what was sent for:");
              lines.push(...describeDiffering(differing));
              lines.push(
                'These records exist. Look at them in Factorial and tell the person before anything else is ' +
                  'written. Do not run this again: it could write them a second time.'
              );
              if (result.otherDay) {
                lines.push(
                  'The last one was saved on another day, so the run stopped there.' +
                    (result.notAttempted.length > 0
                      ? ` ${countOf(result.notAttempted.length, 'record')} not attempted.`
                      : '')
                );
              }
            }
            if (result.failed.length > 0) {
              const refused = result.failed.filter(f => !f.unknown);
              const unknown = result.failed.filter(f => f.unknown);
              if (refused.length > 0) {
                lines.push('', `${countOf(refused.length, 'record')} failed:`);
                lines.push(...describeFailures(refused));
                if (facts.coverage?.reviews_error && refused.some(f => f.forbidden)) {
                  lines.push(
                    'Which days are signed off could not be read. Factorial refuses a write to such a day, ' +
                      'so that may be the reason of a 403.'
                  );
                }
              }
              if (unknown.length > 0) {
                lines.push(
                  '',
                  `${countOf(unknown.length, 'record')} without a usable answer. Factorial may have saved ` +
                    `${unknown.length === 1 ? 'it' : 'some or all of them'}, so the count above may be too low:`
                );
                lines.push(...describeFailures(unknown));
                if (differing.length === 0) {
                  lines.push(
                    'Wait a minute before running this again: Factorial may still be saving, and a record ' +
                      'that is not there yet is not seen as existing.'
                  );
                }
              }
              if (result.abortedEarly) {
                lines.push('');
                lines.push(
                  `Stopped after ${CONSECUTIVE_FAILURE_ABORT} failures in a row, which points at the ` +
                    `request or the connection rather than the records. ${result.notAttempted.length} record${result.notAttempted.length === 1 ? '' : 's'} not attempted.`
                );
              }
            }
            if (result.callEnded) {
              lines.push(
                '',
                'Stopped there, because the client had ended the call or this server was told to stop: ' +
                  `${countOf(result.notAttempted.length, 'record')} not attempted.`
              );
            }
            const unfinished = result.failed.length > 0 || result.callEnded;
            if (unfinished && differing.length === 0) lines.push('', RETRY_NOTE);
            if (asPlanned.length > 0) {
              lines.push('');
              if (differing.length > 0) lines.push(`As planned, ${hours(writtenMinutes)}:`);
              lines.push(describeWrites(asPlanned));
            }
            if (result.written.length > 0) {
              lines.push('');
              lines.push(ENTRY_TIME_NOTE);
            }
            const answer = lines.join('\n');
            return result.written.length === 0 && unfinished
              ? refusalResponse(answer)
              : textResponse(answer);
          }
        }
      };
      try {
        const person = args.employee_id ?? getConfiguredEmployeeId();
        if (!waitsItsTurn(args)) {
          const clocks = args.action === 'clock_in' || args.action === 'clock_out';
          return clocks ? await inTurnOfClock(person, answer) : await answer();
        }
        const byShift = args.action === 'update' || args.action === 'delete';
        if (!byShift) return await inTurn(person, answer);
        if (!args.id) return await answer();
        // Whose it is. When that cannot be read, it waits for the calls about everybody
        const shift = await getShift(args.id).catch(() => undefined);
        return await inTurn(shift && toId(shift.employee_id), answer);
      } catch (error) {
        return formatToolError(error);
      }
    }
  );
}
