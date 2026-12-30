/**
 * Time Off tool registration
 *
 * Safety model for decisions: a leave is approved or rejected by its own
 * time-off approver. checkLeaveApprover (src/time-off/approver.ts) refuses a
 * leave routed to anyone else, and its one exception, deciding on another
 * approver's behalf, goes through the token gate requireTargetConfirmation.
 * A decision that reverses the one before goes through it too, and so does a new
 * or changed leave of another person, one on days that already have a leave, and new
 * days for an approved one.
 * checkConfirmation('reject_leave') remains the static policy gate on reject.
 */

import { inTurnOfLeave } from '../attendance/turns.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { checkConfirmation, notDays } from './shared.js';
import { idParam, inputArray } from '../schemas/shared.js';
import { forgetQuestion } from './questions.js';
import { aboutTarget, whatItWas } from './targets.js';
import {
  noted,
  nothingNew,
  notShown,
  notUpdated,
  ofRead,
  requireChange,
  requireDays,
} from './saved.js';
import {
  halfDayIn,
  inTime,
  dayIn,
  isCalendarDate,
  isPossibleId,
  isRoundedId,
  leaveDays,
  plainLine,
  quotedValue,
  toId,
  type Id,
} from '../utils.js';
import {
  asJson,
  textResponse,
  refusalResponse,
  formatToolError,
  narrowedBy,
} from '../tool-utils.js';
import { formatPaginationInfo } from '../pagination.js';
import {
  listLeaves,
  listPendingLeaves,
  getEmployee,
  getLeave,
  hasLeft,
  leftUnsaid,
  listLeaveTypes,
  getLeaveType,
  getLeaveTypeNames,
  listAllowances,
  listAllowanceBalances,
  type AllowanceBalance,
  hasHalfDay,
  createLeave,
  updateLeave,
  cancelLeave,
  approveLeave,
  rejectLeave,
  getUnknownIdNote,
  getUnknownRecordNote,
} from '../api/index.js';
import { halfDayAsked, leaveAlreadyThere } from '../already-there.js';
import {
  isConfiguredIdentity,
  resolveEmployeeName,
  ownEmployeeHint,
} from '../attendance/identity.js';
import { hoursOf, hoursUnsaid } from '../attendance/planner.js';
import { payloadFingerprint, requireTargetConfirmation } from '../attendance/gate.js';
import { loginUnusedNote } from '../config.js';
import {
  checkLeaveApprover,
  displayName,
  getCallerEmployeeId,
  loadEmployeeDirectory,
  reportsOf,
  saysApprover,
  routeLeave,
  routeSingleLeave,
  settledState,
  type LeaveRouting,
} from '../time-off/approver.js';
import type { Employee, Leave } from '../schemas.js';

/** One list row: the leave's own fields, then who decides it */
function leaveRow(
  leave: Leave,
  typeName: string | null | undefined,
  routing: LeaveRouting,
  directory: Map<string, Employee>
) {
  return {
    id: leave.id,
    employee_id: leave.employee_id,
    employee_name:
      leave.employee_full_name || displayName(directory.get(String(leave.employee_id))),
    leave_type_id: leave.leave_type_id,
    leave_type_name: typeName,
    start_on: leave.start_on,
    finish_on: leave.finish_on,
    half_day: leave.half_day,
    ...hoursOf(leave),
    // As Factorial counts them, without the days that are no workdays
    days_taken: leave.days_taken,
    // null while the request is pending
    approved: leave.approved,
    deleted_at: leave.deleted_at,
    ...routing,
  };
}

/** Which types have no name in the rows, whether it could not be read or there is none */
function typesNotNamed(leaves: Leave[], names: Array<string | null | undefined>): string {
  const ids = leaves.filter((leave, i) => !names[i] && leave.leave_type_id);
  const types = [...new Set(ids.map(leave => String(leave.leave_type_id)))];
  return types.length > 0
    ? `\n\nNo name was found for leave_type_id ${plainLine(types.join(', '))}. The action list_types shows which types can be read.`
    : '';
}

/** Which rows may be for some hours only without saying so */
export function hoursNotSaid(leaves: Leave[]): string {
  const ids = leaves.filter(hoursUnsaid).map(leave => leave.id);
  return ids.length > 0
    ? `\n\nFactorial did not send whether these leaves are for some hours only: ${ids.join(', ')}.`
    : '';
}

/** What an empty last day means, when a leave has none */
const withoutEnd = (leaves: Leave[]): string =>
  leaves.some(leave => leave.finish_on === null)
    ? 'finish_on is null for a leave without an end date: while it is approved and not cancelled, it counts on every day from its start until somebody sets one.\n\n'
    : '';

/** What the days of the rows do not say: adding up would count days outside those asked for */
function daysOutside(leaves: Leave[], from?: string, to?: string): string {
  // A bound that is no real day was not compared with anything
  const day = (value?: string) => (value && isCalendarDate(value) ? value : undefined);
  const [first, last] = [day(from), day(to)];
  const endless = withoutEnd(leaves);
  const some = leaves
    .filter(
      l =>
        (first && l.start_on.slice(0, 10) < first) ||
        (last && (l.finish_on === null || l.finish_on.slice(0, 10) > last))
    )
    .map(l => l.id);
  return some.length > 0
    ? `${endless}days_taken counts the whole leave, and part of it is outside the days asked for in: ${some.join(', ')}.\n\n`
    : endless;
}

/** Below a list of leaves in its short form */
const SHORT_ROWS =
  '\n\nThese are short rows, without what is empty, the ID of a type that has a name and the approver of a decided leave: fields "full" gives them.';

/** The rows of a list, whole or without what a row says only by being empty */
function leaveRows(given: Array<ReturnType<typeof leaveRow>>, compact: boolean): string {
  // When no leave has it, it stays undefined, and asJson says that it was not sent
  const rows = given.some(row => row.days_taken !== undefined)
    ? given.map(row => ({ ...row, days_taken: row.days_taken ?? null }))
    : given;
  if (!compact) return asJson(rows);
  const short = rows.map(row => ({
    id: row.id,
    employee_id: row.employee_id,
    employee_name: row.employee_name,
    ...(row.employee_active !== undefined && { employee_active: row.employee_active }),
    ...(row.employee_has_left && { employee_has_left: true }),
    ...(row.leave_type_name
      ? { leave_type_name: row.leave_type_name }
      : { leave_type_id: row.leave_type_id }),
    start_on: row.start_on,
    finish_on: row.finish_on,
    ...(row.half_day && { half_day: row.half_day }),
    ...(row.hours && { start_time: row.start_time, hours: row.hours }),
    ...(row.days_taken !== null && { days_taken: row.days_taken }),
    approved: row.approved,
    ...(row.deleted_at && { deleted_at: row.deleted_at }),
    // Who is to decide matters only while nobody has
    ...(row.approved === null &&
      !row.deleted_at && {
        routed_to_me: row.routed_to_me,
        ...(row.routed_to_me !== true && { timeoff_manager_name: row.timeoff_manager_name }),
        ...(row.timeoff_manager_id &&
          !row.timeoff_manager_name && { timeoff_manager_id: row.timeoff_manager_id }),
        ...(row.timeoff_manager_active !== undefined && {
          timeoff_manager_active: row.timeoff_manager_active,
        }),
        ...(row.timeoff_manager_has_left && { timeoff_manager_has_left: true }),
      }),
  }));
  // A short row does not show that one of these was not sent at all
  const marks = { of: rows, fields: ['leave_type_name', 'half_day', 'deleted_at'] };
  return asJson(short, marks) + (short.length > 0 ? SHORT_ROWS : '');
}

/**
 * The preview was of a decision for somebody else, or of one that reversed another,
 * and since then the caller became the approver or the leave is pending again.
 */
const TOKEN_OF_AN_OVERRIDE =
  'You are the approver of this leave and it is pending, so there is nothing for this confirmation_token to ' +
  'confirm. Nothing was written. Read the leave with get_leave, because it can have changed since ' +
  'the preview, and decide it without confirmation_token, override_approver and override_reason.';

const requests = (n: number) => (n === 1 ? 'request is' : 'requests are');

/** Say which of the pending rows await the caller and which belong to someone else */
function routingNote(rows: Array<ReturnType<typeof leaveRow>>, callerKnown: boolean): string {
  const pending = rows.filter(row => row.approved === null && row.deleted_at === null);
  if (pending.length === 0) return '';
  if (!callerKnown) {
    return (
      '\n\nrouted_to_me is null on every pending row: no login is used and FACTORIAL_EMPLOYEE_ID is ' +
      'not set, so the server does not know who you are. Log in, or set it to your own ' +
      'employee id, to see which requests await your decision. Until then, do not approve or ' +
      `reject on the strength of this list.${loginUnusedNote()}`
    );
  }
  const mine = pending.filter(row => row.routed_to_me === true);
  const others = pending.filter(row => row.routed_to_me === false);
  const unclear = pending.filter(row => row.routed_to_me === null);
  const parts: string[] = [];
  if (mine.length > 0) {
    parts.push(
      `${mine.length} pending ${requests(mine.length)} routed to you: ${mine.map(r => r.id).join(', ')}.`
    );
  }
  if (others.length > 0) {
    parts.push(
      `${others.length} pending ${requests(others.length)} not routed to you: ` +
        `${others.map(r => r.id).join(', ')}. Those are for their own approver ` +
        '(timeoff_manager_name) to decide; approve and reject refuse them.'
    );
  }
  if (unclear.length > 0) {
    parts.push(
      `${unclear.length} pending ${requests(unclear.length)} not known to be yours or not: ` +
        `${unclear.map(r => r.id).join(', ')}. Factorial does not say who approves them, or the employee could not be read.`
    );
  }
  return `\n\n${parts.join(' ')}`;
}

/**
 * Say what became of a leave, from the record Factorial answers with.
 *
 * The request was accepted by the time this runs, so an answer that does not
 * show the decision is reported as unknown: calling it a failure would invite a
 * second try. A leave that needs another approval comes back still pending.
 */
function describeDecision(
  decision: 'approve' | 'reject',
  leave: Partial<Leave> | null | undefined,
  override: { approverId: string | null } | undefined,
  before: string
): string {
  const how = !override ? '' : override.approverId ? " on its approver's behalf" : ' by override';
  const done = decision === 'approve' ? 'approved' : 'rejected';
  const record = `${before && ` ${before}`}\n\n${asJson(leave ?? null)}`;
  if (leave?.approved === (decision === 'approve')) {
    return `Leave ${done}${how}${before ? '.' : ':'}${record}`;
  }
  const sent = `Factorial accepted the request to ${decision} the leave${how}, but`;
  if (leave?.approved === null) {
    const why = decision === 'approve' ? ' Another approval may be needed.' : '';
    return `${sent} the leave is still pending in its answer.${why} Do not report it as ${done}.${record}`;
  }
  return `${sent} its answer does not show the leave as ${done}. Read the leave with get_leave before you report it or try again.${record}`;
}

/** The answer to a write, or its error with what the leave was before */
async function saying<T>(state: string | null, write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    // A new one: calls that wait for the same login get the same error
    if (state && error instanceof Error) {
      throw new Error(`${error.message.replace(/\.?$/, '.')} ${state}`, { cause: error });
    }
    throw error;
  }
}

/** Says so when a reason was given that no override needed, and so nobody kept */
function unusedReason(reason: string | undefined, override: object | undefined): string {
  return reason === undefined || override
    ? ''
    : 'override_reason was not recorded: you are the approver of this leave, so there was nothing to override.\n\n';
}

/**
 * How long a write waits for a read that only makes its answer clearer. A
 * client gives up after about a minute, and then nobody learns what was saved.
 */
const EXTRA_READ_MS = 5_000;

/** The answer to a write is not checked, and a name in another form must not make it fail */
const textIn = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Whose leave it is, for the answer to a write, which must not fail for a name */
async function personOf(employeeId: unknown, name?: unknown): Promise<string> {
  const id = toId(employeeId as Id);
  if (!isPossibleId(id) || isRoundedId(id)) return 'an employee whom the answer does not name';
  const known =
    textIn(name) || (await inTime(resolveEmployeeName(id), EXTRA_READ_MS).catch(() => null));
  // Somebody without any name is called by the ID there
  return known && known !== `employee ${id}`
    ? `${quotedValue(known)} (employee ${id})`
    : `employee ${id}`;
}

/** What looks wrong in the days of a leave that is written: a remark, the write goes on */
async function daysToCheck(
  employeeId: unknown,
  {
    start_on,
    finish_on,
    half_day,
  }: { start_on?: string | null; finish_on?: string | null; half_day?: string | null }
): Promise<string> {
  const remarks: string[] = [];
  // Another way to write a day cannot be compared as text
  const day = (value?: string | null) => (value && isCalendarDate(value) ? value : undefined);
  const [start, finish] = [day(start_on), day(finish_on)];
  if (
    half_day &&
    half_day !== 'all_day' &&
    start &&
    (finish_on === null || (finish && start < finish))
  )
    remarks.push(
      `half_day was given or is set, and the leave is of several days, ${leaveDays({ start_on: start, finish_on: finish ?? null })}: check that half a day is meant.`
    );
  const id = toId(employeeId as Id);
  const person =
    isPossibleId(id) && !isRoundedId(id)
      ? await inTime(getEmployee(id), EXTRA_READ_MS).catch(() => null)
      : null;
  const last = dayIn(person?.terminated_on);
  const until = [start, finish].filter(Boolean).sort().at(-1);
  if (last && until && (until > last || finish_on === null))
    remarks.push(
      `The last day of this person at the company is ${last}, and the leave goes past it: check whose leave it is and its dates.`
    );
  else if (!person) remarks.push('Whether this person still works there could not be read.');
  else if (person.active === false)
    remarks.push('This person is not active in Factorial: check whose leave it is.');
  else if (person.active !== true && !last)
    remarks.push('Whether this person still works there is not in the answer of Factorial.');
  return remarks.join(' ');
}

/** Days and part of the day of a leave that is asked for, for its preview */
const askedDays = (days: { start_on: string; finish_on: string | null; half_day?: string }) =>
  leaveDays(days) +
  (days.half_day && days.half_day !== 'all_day' ? `, half a day (${days.half_day})` : '');

/** What the type of a leave is called, for its preview */
async function typeOf(id: Id): Promise<string> {
  const [name] = await inTime(
    getLeaveTypeNames([{ leave_type_id: String(id), leave_type_name: null }]),
    EXTRA_READ_MS
  ).catch(() => [null]);
  return name ? quotedValue(name) : `leave type ${id}`;
}

/** Read before the first question: it has to answer while the client still waits */
const READ_FIRST = { timeout: 10_000, noRetry: true };

type LeaveValues = Pick<
  Parameters<typeof createLeave>[0],
  'start_on' | 'finish_on' | 'half_day' | 'description'
> & { employee_id?: Id; leave_type_id?: Id };

/** Which of the values given the answer to a write does not show */
function unsavedNote(leave: Leave, values: Partial<LeaveValues>): string {
  const missing = unsaved(leave, values);
  return missing.length === 0
    ? ''
    : `, but Factorial's answer does not show the value given for ${missing.join(', ')}: read the leave again`;
}

function unsaved(leave: Leave, { half_day, ...asked }: Partial<LeaveValues>): string[] {
  const missing: string[] = notShown({ record: leave, asked });
  if (!hasHalfDay(leave, half_day)) {
    const shown = leave.half_day === undefined ? 'no half_day' : quotedValue(leave.half_day);
    missing.push(`half_day (${half_day}: the answer has ${shown})`);
  }
  return missing;
}

/** What an update changed, so that a wrong one is seen */
function changesSince(before: Leave, after: Leave): string {
  const [old, now] = [before, after] as Array<Record<string, unknown>>;
  const changed = Object.keys(now)
    .filter(field => field !== 'updated_at')
    .filter(field => JSON.stringify(old[field] ?? null) !== JSON.stringify(now[field] ?? null))
    .map(field => {
      const was = field in old ? quotedValue(old[field]) : 'not shown';
      return `${quotedValue(field).slice(1, -1)} was ${was}, now ${quotedValue(now[field])}`;
    });
  return changed.length === 0
    ? 'Nothing in the answer differs from what it was before.'
    : `Changed: ${changed.join('; ')}.`;
}

/** How to read a balance: Factorial mixes units, and an unlimited allowance has no amount left */
const BALANCE_NOTE =
  'Amounts are in the unit of the allowance, except used_days, which is in days; ' +
  'used_units_until_reference_date is the used amount in the unit. ' +
  'When unlimited is true, available_days is not a limit.';

/** How to read balances, and which of them hold less than they should */
export function balanceNote(balances: AllowanceBalance[]): string {
  const damaged = balances.filter(({ not_readable }) => not_readable).length;
  const unsent = ({ available_days, not_readable }: AllowanceBalance) =>
    available_days === undefined && !not_readable?.includes('available_days');
  const note =
    balances.length === 0 || !balances.every(unsent)
      ? BALANCE_NOTE
      : `${BALANCE_NOTE} No balance here has available_days: Factorial did not send it, and may have renamed it, so do not say how much is left.`;
  return damaged === 0
    ? note
    : `${note} ${damaged} of them came with a value that cannot be read, named in not_readable: it is unknown, not 0.`;
}

const NOT_TO_TAKE =
  'so these balances are what Factorial still holds for them, not leave that they can take.';

/** What a balance does not say: Factorial goes on giving one of somebody who has left */
export function whoseBalance(person: Employee | null): string {
  const gone = person && hasLeft(person);
  if (gone === 'not active') return `This person is not active, ${NOT_TO_TAKE}`;
  const last = plainLine(person?.terminated_on ?? '');
  if (gone) return `This person left the company on ${last}, ${NOT_TO_TAKE}`;
  if (person?.active === false) {
    return `Factorial has this person as not active, with ${last} as their last day: ask before you say that they can take these days.`;
  }
  return person?.active === true
    ? ''
    : 'Whether this person still works there could not be read, so do not say that they can take these days.';
}

const PAGES_NOT_USED = 'page and limit are not used: every balance';

/** The balances of several people, and what the rows do not say about them */
async function balancesOf(ids: Id[]): Promise<string> {
  const [balances, directory] = await Promise.all([
    listAllowanceBalances(ids),
    inTime(loadEmployeeDirectory(), EXTRA_READ_MS).catch(() => null),
  ]);
  const people = [...new Set(ids.map(String))];
  const having = new Set(balances.map(({ employee_id }) => String(employee_id)));
  const about = (which: (id: string, person?: Employee) => unknown, words: string) => {
    const those = people.filter(id => which(id, directory?.get(id)));
    return those.length > 0 && `${words}: ${those.join(', ')}.`;
  };
  const gone = (person?: Employee) => person && hasLeft(person);
  const notes = [
    about(
      (id, person) => having.has(id) && gone(person),
      `Left or not active, ${NOT_TO_TAKE.slice(0, -1)}`
    ),
    about((id, person) => !having.has(id) && gone(person), 'Left or not active'),
    about(
      (id, person) => having.has(id) && !gone(person) && person?.active !== true,
      'Not known to be active today, so do not say that they can take these days'
    ),
    about(
      id => !having.has(id),
      'Factorial returned no balance, which is not a balance of 0, for employee'
    ),
    !directory && 'The list of employees could not be read, so there are no names here.',
  ].filter(Boolean);
  const rows = balances.map(({ employee_id, ...balance }) => {
    const person = directory?.get(String(employee_id));
    return {
      employee_id,
      employee_name: displayName(person),
      ...(person?.active === false && { active: false }),
      // Factorial can call somebody active after their last day
      ...(leftUnsaid(person) && { has_left: true }),
      ...balance,
    };
  });
  return (
    `Time-off balances today: ${rows.length}, employee IDs asked for: ${people.length}. ` +
    `${rows.length > 0 ? balanceNote(balances) : ''}${notes.map(note => `\n\n${note}`).join('')}${directory ? await getUnknownIdNote(...people) : ''}\n\n${asJson(rows)}`
  );
}

/** What to say first when a date given for a list cannot be used to check it */
function datesNotChecked(start_on?: string, finish_on?: string): string {
  const unread = notDays({ start_on, finish_on }, 'leaves');
  if (unread) return unread;
  return start_on && finish_on && start_on > finish_on
    ? `start_on ${start_on} is after finish_on ${finish_on}: were they meant the other way round? A leave listed here covers both days.\n\n`
    : '';
}

export function registerTimeOffTool(server: McpServer) {
  server.registerTool(
    'factorial_time_off',
    {
      title: 'FactorialHR Time Off',
      description:
        'Manage leave requests: list, get, create, update, cancel, approve, reject, view types and ' +
        'allowances. list_allowances with employee_id or employee_ids gives the balance of a person: what was ' +
        'taken and, unless unlimited, what is left. Approve or reject only requests whose time-off approver is you: pending does ' +
        'not mean pending for you, and a credential that would let a decision through does not ' +
        "make another approver's request yours. You are the employee who logged in, or under a " +
        'company API key the employee in FACTORIAL_EMPLOYEE_ID. ' +
        "list_leaves and get_leave show each leave's approver (timeoff_manager_id, " +
        'timeoff_manager_name) and routed_to_me; pending_for_me: true lists those awaiting your decision. approve and reject refuse a leave routed to ' +
        'someone else, or any leave when the server does not know who you are. A decision is ' +
        'recorded in Factorial under whoever made it, so approve and reject are refused under a ' +
        'company API key unless the operator has set FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS=true.',
      inputSchema: {
        action: z
          .enum([
            'list_leaves',
            'get_leave',
            'list_types',
            'get_type',
            'list_allowances',
            'create',
            'update',
            'cancel',
            'approve',
            'reject',
          ])
          .describe('Action'),
        id: idParam.optional().describe('Leave/type ID'),
        employee_id: idParam
          .optional()
          .describe(
            'Employee ID. With nobody named list_leaves shows everybody, create and list_allowances say which is yours, if known'
          ),
        employee_ids: inputArray(idParam)
          .optional()
          .describe('list_leaves, list_allowances: several employees, such as those of a team'),
        leave_type_id: idParam
          .optional()
          .describe('Leave type ID. list_leaves shows only that type'),
        start_on: z
          .string()
          .optional()
          .describe('Start date (YYYY-MM-DD). list_leaves: those with a day from here on'),
        finish_on: z
          .string()
          .optional()
          .describe('End date (YYYY-MM-DD). list_leaves: those with a day up to here'),
        half_day: z
          .enum(['all_day', 'start', 'finish'])
          .optional()
          .describe('Part of the day: start (first half), finish (second half) or all_day'),
        description: z.string().optional().describe('Leave description'),
        fields: z
          .enum(['full', 'compact'])
          .optional()
          .default('compact')
          .describe('list_leaves: "compact" leaves out what is empty'),
        page: z.number().optional().default(1).describe('Page number'),
        limit: z.number().optional().default(100).describe('Items per page'),
        confirm: z.boolean().optional().describe('Confirm cancel/reject'),
        pending: z
          .boolean()
          .optional()
          .describe('list_leaves: only those awaiting a decision, whoever has to take it'),
        pending_for_me: z
          .boolean()
          .optional()
          .describe(
            'list_leaves: only those awaiting a decision whose time-off approver is ' +
              'you (the logged-in user, or FACTORIAL_EMPLOYEE_ID). page and limit are ' +
              'ignored; ' +
              'start_on, finish_on, employee_id and leave_type_id still narrow it'
          ),
        override_approver: z
          .boolean()
          .optional()
          .describe(
            'approve/reject: decide a leave that is not routed to you. Only when you have ' +
              "been asked to act on that approver's behalf, never because the leave is merely " +
              'pending. Needs override_reason. The first call writes nothing and returns a ' +
              'preview and a confirmation_token'
          ),
        override_reason: z
          .string()
          .max(500)
          .optional()
          .describe(
            'Required with override_approver: who asked you to decide this request and why. ' +
              'Recorded in the audit log; not sent to Factorial or to the employee'
          ),
        confirmation_token: z
          .string()
          .optional()
          .describe(
            'Token from the preview that a call returned; repeat the same arguments with it to execute'
          ),
      },
    },
    async args => {
      const answer = async () => {
        switch (args.action) {
          case 'list_leaves': {
            const noSuchType = async (found: Leave[]) =>
              found.length > 0 ? '' : getUnknownRecordNote({ 'leave type': args.leave_type_id });
            const several = args.employee_ids;
            const instead = args.pending_for_me
              ? 'pending_for_me'
              : args.employee_id && 'employee_id';
            if (several && instead) {
              return textResponse(
                `Error: give employee_ids or ${instead}, not both. Nothing was read.`
              );
            }
            if (several?.length === 0) {
              return textResponse(
                'Error: employee_ids is empty, so it names nobody. Leave it out for the leaves of everybody. Nothing was read.'
              );
            }
            const callerId = getCallerEmployeeId();
            const compact = args.fields === 'compact';
            const asked = {
              pending: args.pending || undefined,
              employee_id: args.employee_id,
              employee_ids: several?.join(', '),
              leave_type_id: args.leave_type_id,
              start_on: args.start_on,
              finish_on: args.finish_on,
            };
            const unread = datesNotChecked(args.start_on, args.finish_on);

            if (args.pending_for_me) {
              if (callerId === undefined) {
                return refusalResponse(
                  'Error: pending_for_me needs to know who you are: no login is used and ' +
                    'FACTORIAL_EMPLOYEE_ID is not set. Log in, or set it to your own employee ' +
                    `id in the server's environment.${loginUnusedNote()} Nothing was read.`
                );
              }
              const me = `${await resolveEmployeeName(toId(callerId))} (employee ${callerId})`;
              const directory = await loadEmployeeDirectory();
              let reportIds = reportsOf(directory, callerId);
              if (args.employee_id && !saysApprover(directory.get(String(args.employee_id)))) {
                return textResponse(
                  `It is not known whether you, ${me}, approve the time off of employee ` +
                    `${args.employee_id}: Factorial does not say who does, or the employee is not in ` +
                    'the list that can be read. So this does not say that none of their requests ' +
                    'is pending for you.'
                );
              }
              const unsaid = [...directory.values()].filter(one => !saysApprover(one)).length;
              const notComplete =
                unsaid && !args.employee_id
                  ? `Not complete: Factorial does not say who approves the time off of ${unsaid} employee(s).\n\n`
                  : '';
              if (args.employee_id) {
                reportIds = reportIds.filter(id => id === String(args.employee_id));
              }
              if (reportIds.length === 0) {
                return textResponse(
                  args.employee_id
                    ? `Employee ${args.employee_id} does not have you, ${me}, as their time-off ` +
                        'approver, so none of their requests is pending for you.'
                    : unsaid
                      ? `${notComplete}None of the others has you, ${me}, as their time-off approver.`
                      : `No employee has you, ${me}, as their time-off approver, so no request ` +
                        'is pending for you.'
                );
              }
              const pendingForMe = await listPendingLeaves(
                reportIds,
                args.start_on,
                args.finish_on
              );
              const leaves = pendingForMe.filter(
                l => !args.leave_type_id || String(l.leave_type_id) === String(args.leave_type_id)
              );
              const typeNames = await getLeaveTypeNames(leaves);
              const rows = leaves.map((l, i) =>
                leaveRow(l, typeNames[i], routeLeave(l, directory, callerId), directory)
              );
              return textResponse(
                `${unread}${notComplete}Found ${rows.length} pending ${rows.length === 1 ? 'leave' : 'leaves'} routed to ` +
                  `you, ${me}${narrowedBy(asked)} (every page read, so page and limit do not apply):\n\n${daysOutside(leaves, args.start_on, args.finish_on)}${leaveRows(rows, compact)}${typesNotNamed(leaves, typeNames)}${hoursNotSaid(leaves)}${await noSuchType(leaves)}`
              );
            }

            const result = await listLeaves({
              employee_ids: several ?? (args.employee_id ? [args.employee_id] : undefined),
              leave_type_id: args.leave_type_id,
              pending: args.pending,
              from: args.start_on,
              to: args.finish_on,
              page: args.page,
              limit: args.limit,
            });
            const directory = await loadEmployeeDirectory();
            const typeNames = await getLeaveTypeNames(result.data);
            const summary = result.data.map((l, i) =>
              leaveRow(l, typeNames[i], routeLeave(l, directory, callerId), directory)
            );
            const open = result.data.filter(l => l.approved !== true && l.deleted_at === null);
            const pending = open.filter(l => l.approved === null);
            const rejected = open.filter(l => l.approved === false);
            const cancelled = result.data.filter(l => l.deleted_at);
            const counts = [
              pending.length > 0 && `${pending.length} pending (approved: null)`,
              rejected.length > 0 && `${rejected.length} rejected (approved: false)`,
              cancelled.length > 0 && `${cancelled.length} cancelled (deleted_at)`,
            ].filter(Boolean);
            const partial = result.meta.page > 1 || result.meta.hasNextPage;
            const without = [...new Set(several?.map(String))].filter(
              id => !result.data.some(l => String(l.employee_id) === id)
            );
            const alone = !several && result.data.length === 0 ? args.employee_id : undefined;
            const none = without.filter(id => directory.has(id));
            const nobody =
              (none.length > 0
                ? `\n\nNo ${args.pending ? 'pending ' : ''}leave ${partial ? 'on this page' : 'here'} of ${none.join(', ')}.`
                : '') +
              (
                await Promise.all([getUnknownIdNote(...without, alone), noSuchType(result.data)])
              ).join('');
            const pendingNote =
              counts.length > 0
                ? `\n\n${partial ? 'On this page only, ' : ''}${counts.join(', ')}. None of these is leave that was granted: gaps, audit and ` +
                  'log_range in factorial_attendance do not count them, and their days_taken does not belong in a sum of leave taken.'
                : '';
            return textResponse(
              `${unread}Found ${result.data.length} leaves${narrowedBy(asked)} (${formatPaginationInfo(result.meta)}):\n\n${daysOutside(result.data, args.start_on, args.finish_on)}${leaveRows(summary, compact)}${typesNotNamed(result.data, typeNames)}${hoursNotSaid(result.data)}${nobody}${pendingNote}${routingNote(summary, callerId !== undefined)}`
            );
          }

          case 'get_leave': {
            if (!args.id) return textResponse('Error: id is required');
            const leave = await getLeave(args.id);
            const routing = await routeSingleLeave(leave);
            const { start_time: startsAt, hours } = hoursOf(leave);
            const [leave_type_name = null] = await getLeaveTypeNames([leave]);
            return textResponse(
              `Leave details:${typesNotNamed([leave], [leave_type_name])}${hoursUnsaid(leave) ? ' Factorial did not send whether this leave is for some hours only.' : ''}${startsAt !== leave.start_time && startsAt ? ` It is for some hours, from ${startsAt}: of start_time only the clock time counts.` : ''}\n\n${withoutEnd([leave])}${asJson({ ...leave, hours, leave_type_name, ...routing })}`
            );
          }

          case 'list_types': {
            const types = await listLeaveTypes();
            const summary = types.map(t => ({
              id: t.id,
              name: t.name,
              ...(t.active === false && { active: false }),
            }));
            return textResponse(
              `Found ${types.length} leave types:\n\n${asJson(summary, { of: types, fields: ['active'] })}`
            );
          }

          case 'get_type': {
            if (!args.id) return textResponse('Error: id is required');
            const leaveType = await getLeaveType(args.id);
            return textResponse(`Leave type details:\n\n${asJson(leaveType)}`);
          }

          case 'list_allowances': {
            const several = args.employee_ids;
            if (several && args.employee_id !== undefined) {
              return textResponse(
                'Error: give employee_ids or employee_id, not both. Nothing was read.'
              );
            }
            if (several?.length === 0) {
              return textResponse(
                'Error: employee_ids is empty, so it names nobody. Nothing was read.'
              );
            }
            if (several) {
              const text = await balancesOf(several);
              const paged = args.page !== 1 || args.limit !== 100;
              return textResponse((paged ? `${PAGES_NOT_USED} is here.\n\n` : '') + text);
            }
            if (args.employee_id !== undefined) {
              const reading = listAllowanceBalances([args.employee_id]);
              const [balances, idNote, person] = await Promise.all([
                reading,
                reading.then(found =>
                  found.length === 0 ? getUnknownIdNote(args.employee_id) : ''
                ),
                inTime(getEmployee(args.employee_id), EXTRA_READ_MS).catch(() => null),
              ]);
              const name = person && displayName(person);
              const who = name
                ? `${quotedValue(name)} (employee ${args.employee_id})`
                : `employee ${args.employee_id}`;
              const status = balances.length > 0 ? whoseBalance(person) : '';
              // Both have a default, so what was given is known only when it differs
              const note =
                args.page !== 1 || args.limit < balances.length
                  ? `${PAGES_NOT_USED} of the employee is here.\n\n`
                  : '';
              return textResponse(
                note +
                  (status && `${status}\n\n`) +
                  (balances.length === 0
                    ? `Factorial returned no time-off balance for ${who}.${idNote}`
                    : `Time-off balances of ${who} today (${balances.length}). ${balanceNote(balances)}\n\n${asJson(balances)}`)
              );
            }
            const result = await listAllowances({ page: args.page, limit: args.limit });
            return textResponse(
              "Allowances defined by the time-off policies. These are rules, not anybody's balance: " +
                `pass employee_id for the balances of one employee, employee_ids for several.${ownEmployeeHint()} ` +
                `Found ${result.data.length} (${formatPaginationInfo(result.meta)}):\n\n${asJson(result.data)}`
            );
          }

          case 'create': {
            if (!args.employee_id || !args.leave_type_id || !args.start_on || !args.finish_on) {
              return textResponse(
                `Error: employee_id, leave_type_id, start_on, and finish_on are required.${ownEmployeeHint(args.employee_id)}`
              );
            }
            requireDays(
              { start_on: args.start_on, finish_on: args.finish_on },
              { from: 'start_on', to: 'finish_on', start: args.start_on, finish: args.finish_on }
            );
            const whose = await personOf(args.employee_id);
            const [onTop, remarks] = await Promise.all([
              leaveAlreadyThere({
                employee_id: args.employee_id,
                start_on: args.start_on,
                finish_on: args.finish_on,
                half_day: args.half_day,
              }),
              daysToCheck(args.employee_id, {
                start_on: args.start_on,
                finish_on: args.finish_on,
                half_day: args.half_day,
              }),
            ]);
            const there = [onTop, remarks].filter(Boolean).join(' ');
            const input = {
              employee_id: args.employee_id,
              leave_type_id: args.leave_type_id,
              start_on: args.start_on,
              finish_on: args.finish_on,
              half_day: args.half_day,
              description: args.description,
            };
            const gate = requireTargetConfirmation({
              operation: 'create_leave',
              employeeId: args.employee_id,
              // A second leave on the same days is most often the first one sent again
              always: onTop !== '',
              fingerprint: payloadFingerprint(input),
              warnings: [onTop, remarks].filter(Boolean),
              preview:
                `Create a leave for ${whose}: ${await typeOf(args.leave_type_id)}, ${askedDays(input)}` +
                `${args.description === undefined ? '' : `, note ${quotedValue(args.description)}`}.${there && ` ${there}`}`,
              token: args.confirmation_token,
              entityType: 'leave',
            });
            if (!gate.proceed) return textResponse(gate.message);
            const leave = await noted(createLeave(input), () => there);
            // The type promises a record, and an answer can come without one
            if (!(leave as Leave | undefined)?.id) {
              return textResponse(
                `Factorial accepted the new leave for ${whose}, but its answer does not show it. ` +
                  `Do not create it again: look at the list of leaves.${there ? ` ${there}` : ''}\n\n${asJson(leave ?? null)}`
              );
            }
            const unsaved = unsavedNote(leave, input);
            const person = await personOf(
              leave.employee_id ?? args.employee_id,
              leave.employee_full_name
            );
            return textResponse(
              `Leave created for ${person}${unsaved}${there ? `. ${there}` : unsaved ? '.' : ':'}\n\n${asJson(leave)}`
            );
          }

          case 'update': {
            if (!args.id) return textResponse('Error: id is required');
            const changes = {
              start_on: args.start_on,
              finish_on: args.finish_on,
              half_day: args.half_day,
              description: args.description,
            };
            requireChange(changes);
            // Whose it is decides whether to ask, so one that cannot be read is not changed
            const before = await getLeave(args.id, READ_FIRST).catch((error: unknown) => {
              const why = error instanceof Error ? error.message : String(error);
              throw new Error(
                `Leave ${args.id} could not be read, so nothing was changed. ${why}`,
                {
                  cause: error,
                }
              );
            });
            const state = settledState(before);
            const wanted = {
              start_on: args.start_on ?? dayIn(before.start_on) ?? before.start_on,
              finish_on:
                args.finish_on ??
                (before.finish_on === null ? null : (dayIn(before.finish_on) ?? before.finish_on)),
              half_day: args.half_day ?? halfDayAsked(before.half_day),
            };
            requireDays(
              { start_on: args.start_on, finish_on: args.finish_on },
              {
                from: 'start_on',
                to: 'finish_on',
                start: wanted.start_on,
                finish: wanted.finish_on,
              }
            );
            const owner = toId(before.employee_id);
            const moves =
              (args.start_on !== undefined && args.start_on !== dayIn(before.start_on)) ||
              (args.finish_on !== undefined && args.finish_on !== dayIn(before.finish_on)) ||
              !hasHalfDay(before, args.half_day);
            const daysMove = before.approved === true && !before.deleted_at && moves;
            const [remarks, onTop] = await Promise.all([
              moves || args.confirmation_token || !isConfiguredIdentity(owner)
                ? daysToCheck(owner, wanted)
                : '',
              moves
                ? leaveAlreadyThere(
                    { employee_id: owner, ...wanted, finish_on: wanted.finish_on ?? '9999-12-31' },
                    args.id
                  )
                : '',
            ]);
            // Your own is also asked about on days that have a leave, as a new one is
            const always = daysMove || onTop !== '';
            const asks = always || args.confirmation_token || !isConfiguredIdentity(owner);
            const warnings = [remarks, onTop].filter(Boolean);
            const { employee_id, leave_type_id, start_on, finish_on, half_day, description } =
              before;
            const { start_time, hours_amount_in_cents } = before;
            const some = hoursOf(before);
            const gate = requireTargetConfirmation({
              operation: 'update_leave',
              employeeId: owner,
              always,
              fingerprint: payloadFingerprint({
                id: args.id,
                changes,
                // One that changed since the preview is shown first
                shown: {
                  employee_id,
                  leave_type_id,
                  start_on,
                  finish_on,
                  half_day,
                  description,
                  start_time,
                  hours_amount_in_cents,
                },
                state,
              }),
              warnings,
              preview: !asks
                ? ''
                : `Change leave ${args.id} of ${await personOf(owner, before.employee_full_name)}, ${leave_type_id ? await typeOf(leave_type_id) : 'without a type'}, ${leaveDays(before)}` +
                  `${some.hours ? `, ${some.hours} hours from ${plainLine(some.start_time ?? '')}` : ''}` +
                  `${half_day ? `, half a day (${plainLine(half_day)})` : ''}: ` +
                  Object.entries(changes)
                    .filter(([, value]) => value !== undefined)
                    .map(
                      ([name, value]) =>
                        `${name} from ${quotedValue(before[name as keyof typeof changes])} to ${quotedValue(value)}`
                    )
                    .join('; ') +
                  '.' +
                  (state && ` ${state}`) +
                  (daysMove
                    ? ' That was for the days it has now: its approver should know of the new ones.'
                    : '') +
                  warnings.map(text => ` ${text}`).join(''),
              token: args.confirmation_token,
              entityType: 'leave',
              previewOperation: 'update',
            });
            if (!gate.proceed) return textResponse(gate.message);
            const leave = await saying(
              state,
              ofRead('Leave', before, updateLeave(args.id, changes))
            );
            if (String((leave as Leave | undefined)?.id) !== String(args.id)) {
              return textResponse(
                `Factorial accepted the change of leave ${args.id}, but its answer does not show the leave. ` +
                  `Read it with get_leave before you report the change or try again.${state ? ` ${state}` : ''}\n\n${asJson(leave ?? null)}`
              );
            }
            const employeeId = leave.employee_id ?? before.employee_id;
            // The name from before belongs to the employee from before
            const samePerson = String(employeeId) === String(before.employee_id);
            const newDays = args.start_on || args.finish_on || args.half_day;
            const [person, check, there] = await Promise.all([
              personOf(
                employeeId,
                textIn(leave.employee_full_name) || (samePerson ? before.employee_full_name : null)
              ),
              newDays ? daysToCheck(employeeId, leave) : '',
              // One without an end shares a day with every later leave
              newDays && employeeId && leave.start_on
                ? leaveAlreadyThere(
                    {
                      employee_id: employeeId,
                      start_on: leave.start_on,
                      finish_on: leave.finish_on ?? '9999-12-31',
                      half_day: halfDayAsked(leave.half_day),
                    },
                    args.id
                  )
                : '',
            ]);
            const missing = unsaved(leave, changes);
            // The text of half_day goes on with what the record has
            const names = (list: string[]) => list.map(text => text.split(' ')[0]);
            const differed = unsaved(before, changes);
            if (nothingNew(names(missing), names(differed))) {
              const since = [changesSince(before, leave), state].filter(Boolean).join(' ');
              throw notUpdated(`leave ${args.id} of ${person}`, missing, since);
            }
            // Nobody decided on the days it has now. One that the answer lacks says nothing.
            const differs = (name: 'start_on' | 'finish_on') =>
              leave[name] !== undefined && dayIn(before[name]) !== dayIn(leave[name]);
            const moved =
              before.approved === true &&
              leave.approved === true &&
              !(before.deleted_at ?? leave.deleted_at) &&
              (differs('start_on') ||
                differs('finish_on') ||
                (leave.half_day !== undefined &&
                  halfDayIn(before.half_day ?? null) !== halfDayIn(leave.half_day)))
                ? ' That was for the days it had then: its approver should know of the new ones.'
                : '';
            return textResponse(
              `Leave ${args.id} of ${person} updated${unsavedNote(leave, changes)}. ${changesSince(before, leave)}${state ? ` ${state}` : ''}${moved}${check && ` ${check}`}${there && ` ${there}`}\n\n${asJson(leave)}`
            );
          }

          case 'cancel': {
            if (!args.id) return textResponse('Error: id is required');
            const check = checkConfirmation('cancel_leave', args.confirm, args.id);
            if (check.needsConfirmation) {
              return textResponse(await aboutTarget('cancel_leave', args.id, check.message));
            }
            const was = await whatItWas('cancel_leave', args.id);
            await cancelLeave(args.id);
            return textResponse(`Leave ${args.id} cancelled successfully. ${was}`);
          }

          case 'approve': {
            if (!args.id) return textResponse('Error: id is required');
            const check = await checkLeaveApprover('approve', args.id, {
              override: args.override_approver,
              reason: args.override_reason,
            });
            if (!check.allowed) return refusalResponse(check.message);
            const asked = check.override ?? check.reversal;
            if (asked) {
              const gate = requireTargetConfirmation({
                operation: 'approve_leave',
                employeeId: asked.employeeId,
                fingerprint: asked.fingerprint,
                preview: asked.preview,
                readsWhatIsThere: true,
                token: args.confirmation_token,
                always: true,
                entityType: 'leave',
                previewOperation: 'approve',
              });
              if (!gate.proceed) return textResponse(gate.message);
            } else if (args.confirmation_token) {
              return refusalResponse(TOKEN_OF_AN_OVERRIDE);
            }
            const leave = await saying(
              check.before,
              approveLeave(args.id, undefined, check.override)
            );
            return textResponse(
              unusedReason(args.override_reason, check.override) +
                describeDecision('approve', leave, check.override, check.before)
            );
          }

          case 'reject': {
            if (!args.id) return textResponse('Error: id is required');
            // The approver check comes first: a request that cannot succeed
            // should not be asked to confirm.
            const routing = await checkLeaveApprover('reject', args.id, {
              override: args.override_approver,
              reason: args.override_reason,
            });
            if (!routing.allowed) return refusalResponse(routing.message);
            const asked = routing.override ?? routing.reversal;
            if (asked) {
              // The token is the stronger confirmation, so it stands in for confirm: true.
              const gate = requireTargetConfirmation({
                operation: 'reject_leave',
                employeeId: asked.employeeId,
                fingerprint: asked.fingerprint,
                preview: asked.preview,
                readsWhatIsThere: true,
                token: args.confirmation_token,
                always: true,
                entityType: 'leave',
                previewOperation: 'reject',
              });
              if (!gate.proceed) {
                forgetQuestion('reject_leave', args.id);
                return textResponse(gate.message);
              }
            } else if (args.confirmation_token) {
              return refusalResponse(TOKEN_OF_AN_OVERRIDE);
            } else {
              const check = checkConfirmation('reject_leave', args.confirm, args.id);
              if (check.needsConfirmation) {
                return textResponse(await aboutTarget('reject_leave', args.id, check.message));
              }
            }
            const was = await whatItWas('reject_leave', args.id);
            const leave = await saying(
              routing.before,
              rejectLeave(args.id, undefined, routing.override)
            );
            return textResponse(
              unusedReason(args.override_reason, routing.override) +
                describeDecision('reject', leave, routing.override, routing.before) +
                `\n\n${was}`
            );
          }
        }
      };
      try {
        return await inTurnOfLeave(args, answer);
      } catch (error) {
        return formatToolError(error);
      }
    }
  );
}
