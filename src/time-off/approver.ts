/**
 * Who a leave request is routed to, and whether the caller may decide it.
 *
 * A pending leave is pending for one person: the time-off approver named on
 * the employee's record (`timeoff_manager_id`). The leave itself does not carry
 * that, and a company API key is allowed to approve or reject any leave, so
 * without this module "every pending request" and "every request awaiting my
 * decision" look identical to a client.
 *
 * The caller is the employee who logged in, or under a company API key the
 * employee in FACTORIAL_EMPLOYEE_ID: /api_public/credentials reports no
 * employee for a company key. With neither the caller is unknown, and nothing
 * here guesses.
 *
 * A decision is also somebody's, in Factorial's own record. Under a company
 * API key it would be recorded under the key's account rather than the person
 * who took it, so it is refused unless the operator has allowed that.
 *
 * This is not a third confirmation gate. It is a precondition that refuses,
 * and its one exception (deciding on another approver's behalf) goes through
 * the existing token gate in attendance/gate.ts.
 */

import { goneWords, leftUnsaid } from '../api/contracts.js';
import { getEmployee, listAllEmployees } from '../api/employees.js';
import { withField } from '../api/filtered-list.js';
import { getLeave, getLeaveTypeNames, type ApproverOverride } from '../api/time-off.js';
import { getConfiguredEmployeeId, resolveEmployeeName } from '../attendance/identity.js';
import { payloadFingerprint } from '../attendance/gate.js';
import { HOURS_UNSAID, hoursUnsaid, shownTime } from '../attendance/planner.js';
import { LOGIN_COMMAND, LoginRequiredError, writeActor } from '../auth/mode.js';
import { approvalsAllowed, approvalsNotFromFound, loginUnusedNote } from '../config.js';
import type { Employee, Leave } from '../schemas.js';
import { leaveDays, plainLine, quotedValue, type Id, toId } from '../utils.js';

/** The approver fields added to a leave in list_leaves and get_leave */
export interface LeaveRouting {
  /** The employee's time-off approver; null when their record names none, does not say it or could not be read */
  timeoff_manager_id: string | null;
  timeoff_manager_name: string | null;
  /** Only when the person whose leave it is is not active, such as one who has left, or null when Factorial does not say it */
  employee_active?: false | null;
  /** Only when their last day has passed, though Factorial does not say that they are not active */
  employee_has_left?: true;
  /** The same two of the approver */
  timeoff_manager_active?: false | null;
  timeoff_manager_has_left?: true;
  /** true or false when it can be told; null when the caller, the employee or the approver is unknown */
  routed_to_me: boolean | null;
}

/**
 * Whether the approver of an employee is the caller; null when that cannot be told.
 * A record without the field does not say who it is, and null there says that nobody is.
 */
function routedTo(caller: string | undefined, employee: Employee): boolean | null {
  const approver: string | null | undefined = employee.timeoff_manager_id;
  return caller === undefined || approver === undefined ? null : approver === caller;
}

/** The caller's employee id as the API serialises ids; undefined when unset */
export function getCallerEmployeeId(): string | undefined {
  const configured = getConfiguredEmployeeId();
  return configured === undefined ? undefined : String(configured);
}

export function displayName(
  employee: Partial<Pick<Employee, 'full_name' | 'first_name' | 'last_name'>> | undefined
): string | null {
  if (!employee) return null;
  // Not checked in every record: one in another form is no name
  const [full, first, last] = [employee.full_name, employee.first_name, employee.last_name].map(
    (part: unknown) => (typeof part === 'string' ? part : '')
  );
  return plainLine(full) || plainLine(`${first} ${last}`) || null;
}

/** "Name (employee 5)", or "employee 5" when no name is known */
function label(id: string, name: string | null): string {
  return name ? `${plainLine(name)} (employee ${id})` : `employee ${id}`;
}

/** Every employee by id, from one cached read */
export async function loadEmployeeDirectory(): Promise<Map<string, Employee>> {
  const employees = await listAllEmployees();
  return new Map(employees.map(employee => [String(employee.id), employee]));
}

/** Route one leave using an already-loaded directory */
export function routeLeave(
  leave: Pick<Leave, 'employee_id'>,
  directory: Map<string, Employee>,
  callerId: string | undefined
): LeaveRouting {
  const employee = directory.get(String(leave.employee_id));
  if (!employee) {
    return { timeoff_manager_id: null, timeoff_manager_name: null, routed_to_me: null };
  }
  const approverId = employee.timeoff_manager_id ?? null;
  const approver = approverId ? directory.get(approverId) : undefined;
  return {
    ...(employee.active !== true && { employee_active: employee.active ?? null }),
    ...(leftUnsaid(employee) && { employee_has_left: true }),
    timeoff_manager_id: approverId,
    timeoff_manager_name: displayName(approver),
    ...(approver &&
      approver.active !== true && { timeoff_manager_active: approver.active ?? null }),
    ...(leftUnsaid(approver) && { timeoff_manager_has_left: true }),
    routed_to_me: routedTo(callerId, employee),
  };
}

/** Ids of the employees whose time-off approver is the given employee */
export function reportsOf(directory: Map<string, Employee>, approverId: string): string[] {
  return withField([...directory.values()], 'timeoff_manager_id')
    .filter(employee => employee.timeoff_manager_id === approverId)
    .map(employee => String(employee.id));
}

/** Whether Factorial says who the time-off approver of an employee is, or that there is none */
export const saysApprover = (employee: Employee | undefined): boolean =>
  (employee?.timeoff_manager_id as unknown) !== undefined;

async function nameOrNull(employeeId: string): Promise<string | null> {
  try {
    return await resolveEmployeeName(toId(employeeId));
  } catch {
    return null;
  }
}

/** The record of somebody, undefined when they cannot be read */
async function employeeIfRead(
  employeeId: string,
  options?: { fresh?: boolean }
): Promise<Employee | undefined> {
  try {
    return await getEmployee(toId(employeeId), options);
  } catch {
    return undefined;
  }
}

/** Route one leave on its own, for get_leave; unknown rather than failing the read */
export async function routeSingleLeave(leave: Leave): Promise<LeaveRouting> {
  let employee: Employee;
  try {
    employee = await getEmployee(toId(leave.employee_id));
  } catch {
    return { timeoff_manager_id: null, timeoff_manager_name: null, routed_to_me: null };
  }
  const approverId = employee.timeoff_manager_id ?? null;
  const approver = approverId ? await employeeIfRead(approverId) : undefined;
  return {
    ...(employee.active !== true && { employee_active: employee.active ?? null }),
    ...(leftUnsaid(employee) && { employee_has_left: true }),
    timeoff_manager_id: approverId,
    timeoff_manager_name: approverId ? await nameOrNull(approverId) : null,
    ...(approver &&
      approver.active !== true && { timeoff_manager_active: approver.active ?? null }),
    ...(leftUnsaid(approver) && { timeoff_manager_has_left: true }),
    routed_to_me: routedTo(getCallerEmployeeId(), employee),
  };
}

/** The day of a moment, for a line that a person reads */
const dayOf = (moment: string) => /^\d{4}-\d{2}-\d{2}/.exec(moment)?.[0] ?? 'an unknown day';

/** What a leave already was, when it is not simply waiting for a decision; else empty */
export function settledState(leave: Pick<Leave, 'approved' | 'deleted_at'>): string {
  const was = [
    leave.deleted_at && `cancelled on ${dayOf(leave.deleted_at)}`,
    leave.approved === true && 'already approved',
    leave.approved === false && 'already rejected',
  ].filter(Boolean);
  return was.length === 0 ? '' : `Before this, the leave was ${was.join(' and ')}.`;
}

/** A decision that passed the check and still has to pass the token gate */
export interface PendingDecision {
  /** The employee whose leave it is */
  employeeId: Id;
  /** Digest of everything it decides and records */
  fingerprint: string;
  /** What the token gate shows before anything is written */
  preview: string;
}

/** One on a leave that is not routed to the caller */
export interface PendingOverride extends ApproverOverride, PendingDecision {}

export type ApproverCheck =
  | { allowed: false; message: string }
  /** `before`: when the person is not active or has left, or the leave was cancelled or decided already */
  | { allowed: true; before: string; override?: PendingOverride; reversal?: PendingDecision };

export interface ApproverCheckOptions {
  /** override_approver */
  override?: boolean;
  /** override_reason */
  reason?: string;
}

const NOT_SAID = "Factorial's answer for its employee does not say who their time-off approver is.";

const OVERRIDE_HINT =
  "The override exists only for when you have been asked to act on that approver's behalf: " +
  'repeat the call with override_approver: true and an override_reason saying who asked and ' +
  'why. That returns a preview and a confirmation token before anything is written.';

const NO_APPROVER_HINT =
  "The override exists only for when you have been asked to act on an approver's behalf, or " +
  'when the decision is yours because nobody else is assigned: repeat the call with ' +
  'override_approver: true and an override_reason saying why it falls to you. That returns a ' +
  'preview and a confirmation token before anything is written.';

const NOT_KNOWN_HINT =
  'Look up in Factorial who approves the time off of this person. The override exists only for ' +
  "when you have been asked to act on that approver's behalf: repeat the call with " +
  'override_approver: true and an override_reason saying who asked and why. That returns a ' +
  'preview and a confirmation token before anything is written.';

/**
 * Decide whether the caller may approve or reject a leave.
 *
 * Reads the leave and its employee afresh. Refused when the leave was cancelled
 * or has this decision already. Allowed when the employee's approver is the caller,
 * through the token gate when it reverses what was decided before. Otherwise refused with the approver
 * named, unless the caller overrides with a reason, in which case the result
 * carries what the token gate needs.
 */
export async function checkLeaveApprover(
  action: 'approve' | 'reject',
  leaveId: Id,
  options: ApproverCheckOptions = {}
): Promise<ApproverCheck> {
  // Who Factorial would record the decision under comes first: it needs no
  // read, and no override or confirmation changes the answer.
  let actor;
  try {
    actor = writeActor();
  } catch (error) {
    if (error instanceof LoginRequiredError) {
      return { allowed: false, message: `Refused: ${error.message}` };
    }
    throw error;
  }
  if (actor.kind === 'company' && !approvalsAllowed()) {
    const decision = action === 'approve' ? 'approval' : 'rejection';
    return {
      allowed: false,
      message:
        'Refused: this server is using a company API key, so Factorial would record this ' +
        `${decision} under the company API key's account, not under you. A decision on ` +
        "someone's leave should carry the name of the person who took it. Nothing was " +
        `written.\n\nLog in as yourself with \`${LOGIN_COMMAND}\` in a terminal and repeat ` +
        `the call: the decision is then recorded under your own user.${loginUnusedNote()} ` +
        "To decide under the company key anyway, the server's operator can set " +
        'FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS=true in its environment; that is a setting, ' +
        'not a parameter of this tool, and every such decision still says who it was ' +
        `recorded under.${approvalsNotFromFound()}`,
    };
  }

  const reason = options.reason?.trim() ?? '';
  // Validate before reading anything, and long before a token could be minted.
  if (options.override && reason === '') {
    return {
      allowed: false,
      message:
        'Error: override_reason is required with override_approver: say who asked you to ' +
        `${action} this request and why. Nothing was written.`,
    };
  }

  const leave = await getLeave(leaveId);
  const employee = await getEmployee(toId(leave.employee_id), { fresh: true });
  const approverId = employee.timeoff_manager_id ?? null;
  const callerId = getCallerEmployeeId() ?? null;
  // A record without the field does not say that there is none
  const isSaid = (employee.timeoff_manager_id as unknown) !== undefined;

  const employeeName = label(
    String(leave.employee_id),
    leave.employee_full_name || displayName(employee)
  );
  const gone = goneWords(employee);
  const before = [gone && `${employeeName} ${gone}.`, settledState(leave)]
    .filter(Boolean)
    .join(' ');
  const employeeLabel = employeeName + (gone && `, who ${gone}`);
  const subject = `leave ${leave.id} of ${employeeLabel}, ${leaveDays(leave)}`;
  // Nobody has to override anything, or to be the approver, to learn that it is settled
  const settled = leave.deleted_at
    ? `was cancelled on ${dayOf(leave.deleted_at)}, so there is nothing to decide`
    : leave.approved === (action === 'approve')
      ? `is already ${action === 'approve' ? 'approved' : 'rejected'}`
      : '';
  if (settled) {
    return { allowed: false, message: `Refused: ${subject}, ${settled}. Nothing was written.` };
  }

  const isApprover = callerId !== null && approverId === callerId;
  if (isApprover && leave.approved === null) return { allowed: true, before };
  const approverGone = approverId
    ? goneWords(await employeeIfRead(approverId, { fresh: true }))
    : '';
  const approverLabel = approverId
    ? label(approverId, await nameOrNull(approverId)) + (approverGone && `, who ${approverGone}`)
    : null;
  // An unidentified caller can neither be the approver nor override one: the
  // override records who took the decision, and there would be nobody to record.
  if (callerId === null) {
    return {
      allowed: false,
      message:
        'Refused: no login is used and FACTORIAL_EMPLOYEE_ID is not set, so the server ' +
        `does not know who you are and cannot tell whether ${subject} is yours to decide. ` +
        (approverLabel
          ? `It is routed to ${approverLabel}. `
          : isSaid
            ? 'Its employee has no time-off approver on record. '
            : `${NOT_SAID} `) +
        `Nothing was written.\n\nLog in as yourself with \`${LOGIN_COMMAND}\` in a ` +
        'terminal, or set FACTORIAL_EMPLOYEE_ID to your own employee id in the ' +
        "server's environment, and try again. No leave can be approved or rejected, with or " +
        `without an override, until the server knows who you are.${loginUnusedNote()}`,
    };
  }
  // resolveEmployeeName fails loudly on an id that does not resolve, so a
  // mistyped FACTORIAL_EMPLOYEE_ID is reported rather than acted on.
  const callerLabel = label(callerId, await resolveEmployeeName(toId(callerId)));

  if (!isApprover && !options.override) {
    if (approverLabel === null) {
      return {
        allowed: false,
        message:
          (isSaid
            ? `Refused: ${subject} is not routed to you (${callerLabel}). Its employee has no ` +
              'time-off approver on their record, so'
            : `Refused: it cannot be told whether ${subject} is routed to you (${callerLabel}). ` +
              `${NOT_SAID} So`) +
          ' the server cannot confirm that the decision ' +
          `is yours. Nothing was written.\n\n${isSaid ? NO_APPROVER_HINT : NOT_KNOWN_HINT}`,
      };
    }
    return {
      allowed: false,
      message:
        `Refused: ${subject} is routed to ${approverLabel}, not to you (${callerLabel}). ` +
        `Whether to ${action} it is their decision; a credential that would let the call ` +
        `through does not make it yours. Nothing was written.\n\n${OVERRIDE_HINT}`,
    };
  }

  const verb = action === 'approve' ? 'Approve' : 'Reject';
  const [typeName] = await getLeaveTypeNames([leave]);
  const type = typeName
    ? quotedValue(plainLine(typeName).slice(0, 200))
    : leave.leave_type_id === null
      ? 'without a leave type'
      : `leave type ${leave.leave_type_id}`;
  const details = [
    leave.half_day && `half day (${plainLine(leave.half_day)})`,
    leave.start_time && `from ${plainLine(shownTime(leave.start_time))}`,
    leave.hours_amount_in_cents && `${leave.hours_amount_in_cents / 100} hours`,
    !leave.hours_amount_in_cents && hoursUnsaid(leave) && HOURS_UNSAID,
    leave.description && `note ${quotedValue(leave.description)}`,
    leave.approved === true && 'ALREADY APPROVED',
    leave.approved === false && 'ALREADY REJECTED',
  ]
    .filter(Boolean)
    .map(detail => `, ${detail}`)
    .join('');
  // Everything the decision writes or records, plus the state it was
  // previewed against, so a token cannot confirm a different decision.
  const bound = {
    action,
    // A preview made under one credential cannot confirm a write under another.
    recordedUnder: actor.kind === 'user' ? `employee ${actor.login.employee_id}` : 'company',
    leaveId: leave.id,
    employeeId: leave.employee_id,
    approverId,
    // Whether either of them left the company, which the preview says
    gone,
    approverGone,
    callerId,
    approved: leave.approved,
    start_on: leave.start_on,
    finish_on: leave.finish_on,
    leave_type_id: leave.leave_type_id,
    // Not the name of the type: whether it could be read is not part of the plan
    details,
  };
  if (isApprover) {
    return {
      allowed: true,
      before,
      reversal: {
        employeeId: toId(leave.employee_id),
        preview:
          `${verb} ${subject} (${type}${details}). This reverses the decision that it has now. ` +
          `You (${callerLabel}) are its approver.`,
        fingerprint: payloadFingerprint(bound),
      },
    };
  }
  const preview =
    `${verb} ${subject} (${type}${details}), ` +
    (approverLabel
      ? `on behalf of its approver ${approverLabel}.`
      : isSaid
        ? 'which has no time-off approver on record.'
        : 'whose approver is not known.') +
    (approverLabel || isSaid
      ? `\nYou (${callerLabel}) are not this request's approver.`
      : `\n${NOT_SAID} So nothing shows that it is you (${callerLabel}).`) +
    `\nReason given: ${reason}`;

  return {
    allowed: true,
    before,
    override: {
      approverId,
      callerId,
      reason,
      employeeId: toId(leave.employee_id),
      preview,
      fingerprint: payloadFingerprint({ ...bound, reason }),
    },
  };
}
