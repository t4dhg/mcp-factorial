/**
 * Who "I" am for attendance actions and leave decisions.
 *
 * With a user login it is the employee who logged in: the login records the
 * employee /api_public/credentials reported for the token, and
 * FACTORIAL_EMPLOYEE_ID is ignored. A company-scoped API key carries no
 * employee (the same endpoint returns employee_id null), so there the optional
 * FACTORIAL_EMPLOYEE_ID variable supplies it. Either way it is the default
 * target for every attendance action, and every write aimed at anyone else is
 * treated as aimed at another person by the safety gate in tools/attendance.ts.
 */

import { getEmployee } from '../api/employees.js';
import { getUserLogin, readerKey } from '../auth/mode.js';
import { HttpError, UnknownEmployeeError } from '../errors.js';
import { isPossibleId, plainLine, toId, type Id } from '../utils.js';

/** By who read it and the ID: a name is not shown to somebody who may not read it */
let resolvedNames = new Map<string, string>();

/**
 * The caller's employee id: the logged-in user's, or else a validated
 * FACTORIAL_EMPLOYEE_ID; undefined when neither is there
 */
export function getConfiguredEmployeeId(): Id | undefined {
  const login = getUserLogin();
  if (login) {
    if (!/^[1-9]\d*$/.test(login.employee_id)) {
      throw new Error('The stored login names no valid employee. Run the login command again.');
    }
    return toId(login.employee_id);
  }
  const raw = process.env.FACTORIAL_EMPLOYEE_ID;
  if (raw === undefined || raw.trim() === '') return undefined;
  if (!/^[1-9]\d*$/.test(raw.trim())) {
    throw new Error(
      `FACTORIAL_EMPLOYEE_ID must be a positive integer employee id, got "${raw}". ` +
        'Unset it to require employee_id on every attendance action.'
    );
  }
  return toId(raw);
}

/**
 * Resolve the employee an action targets: the explicit argument wins, then the
 * configured default. With neither, the caller must name someone.
 */
export function resolveTargetEmployeeId(explicit: Id | undefined): Id {
  if (explicit !== undefined) {
    if (!isPossibleId(explicit)) {
      throw new Error('employee_id must be a positive integer');
    }
    return explicit;
  }
  const configured = getConfiguredEmployeeId();
  if (configured === undefined) {
    throw new Error(
      'employee_id is required: FACTORIAL_EMPLOYEE_ID is not set, so there is no default identity.'
    );
  }
  return configured;
}

/**
 * For an action that needs an employee: when none was given, whose ID is the
 * caller's. It is named and not taken, because the one who was meant may be
 * somebody else, and it is not named beside an ID that was given.
 */
export function ownEmployeeHint(given?: Id): string {
  if (given !== undefined) return '';
  let own: Id | undefined;
  let problem = '';
  try {
    own = getConfiguredEmployeeId();
  } catch (error) {
    // Its first sentence: the rest is advice on attendance
    const reason = error instanceof Error ? error.message : String(error);
    problem = ` (${reason.split('. ')[0].replace(/\.$/, '')})`;
  }
  return own === undefined
    ? ` This server does not know which employee you are${problem}: find the ID with factorial_employees search.`
    : ` This server is set up with ${own} as your own employee ID; for anybody else, find the ID with factorial_employees search.`;
}

/** True when the target is the configured identity (never true when unset) */
export function isConfiguredIdentity(employeeId: Id): boolean {
  const configured = getConfiguredEmployeeId();
  return configured !== undefined && configured === employeeId;
}

/**
 * Resolve an employee id to a display name through the employees API, cached
 * for the life of the process. Fails loudly when the id does not resolve, so a
 * mistyped FACTORIAL_EMPLOYEE_ID cannot silently write onto a colleague.
 */
export async function resolveEmployeeName(employeeId: Id): Promise<string> {
  const key = `${readerKey()} ${employeeId}`;
  const cached = resolvedNames.get(key);
  if (cached) return cached;
  let name: string;
  try {
    const employee = await getEmployee(employeeId);
    name =
      plainLine(employee.full_name ?? '') ||
      plainLine(`${employee.first_name ?? ''} ${employee.last_name ?? ''}`);
  } catch (error) {
    // A rejected key or no answer says nothing about the ID, and says it itself
    const blamesId =
      error instanceof UnknownEmployeeError ||
      (error instanceof HttpError && [400, 404, 422].includes(error.statusCode));
    if (!blamesId) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Employee ${employeeId} could not be resolved (${reason}). ` +
        'Check the employee_id argument or the FACTORIAL_EMPLOYEE_ID setting.',
      { cause: error }
    );
  }
  if (!name) name = `employee ${employeeId}`;
  resolvedNames.set(key, name);
  return name;
}

/** Forget resolved names (tests) */
export function clearResolvedNames(): void {
  resolvedNames = new Map();
}
