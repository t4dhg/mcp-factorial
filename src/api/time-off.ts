/**
 * Time Off API endpoints: Leaves, Leave Types, Allowances
 */

import {
  fetchList,
  fetchOne,
  fetchPage,
  postOne,
  patchOne,
  deleteOne,
  postAction,
  unlessOther,
  type RequestOptions,
} from '../http-client.js';
import { cached, CACHE_TTL } from '../cache.js';
import {
  buildPaginationParams,
  paginateResponse,
  sliceForPagination,
  type PaginatedResponse,
  type PaginationInput,
} from '../pagination.js';
import {
  LeaveSchema,
  type Leave,
  type LeaveType,
  type Allowance,
  AllowanceStatSchema,
  type AllowanceStat,
  type CreateLeaveInput,
  type UpdateLeaveInput,
  type LeaveDecisionInput,
} from '../schemas.js';
import { parseArray, parseData } from '../schemas/shared.js';
import { AuditAction, auditedOperation } from '../audit.js';
import { halfDayIn, inTime, isCalendarDate, validateId, type Id } from '../utils.js';
import { ofEmployees } from './filtered-list.js';
import { ENDPOINTS, endpointWithId } from '../endpoints.js';
import type { ListLeavesOptions } from '../types.js';

/**
 * The leaves that have a day in the window. Factorial applies `from` and `to`;
 * they are applied again because a parameter it stopped knowing would be
 * ignored without an error. What is not a day, YYYY-MM-DD, cannot be compared
 * as text and would leave out the wrong leaves, so it is only sent.
 */
function inWindow(leaves: Leave[], from?: string, to?: string): Leave[] {
  const [first, last] = [from, to].map(day => (day && isCalendarDate(day) ? day : undefined));
  return leaves.filter(
    ({ start_on, finish_on }) =>
      (!first || finish_on === null || finish_on.slice(0, 10) >= first) &&
      (!last || start_on.slice(0, 10) <= last)
  );
}

const isPending = (leave: Leave): boolean => leave.approved === null && leave.deleted_at === null;

/**
 * List leaves with optional filtering
 *
 * The endpoint honours employee_ids[], from and to (leaves overlapping the
 * window, verified live on 2026-07-01). It ignores employee_id (singular),
 * status, start_on and finish_on, so those are not sent. Responses are
 * validated at runtime.
 */
export async function listLeaves(
  options: ListLeavesOptions = {}
): Promise<PaginatedResponse<Leave>> {
  const params = buildPaginationParams(options);

  const { employee_ids, from, to, leave_type_id, pending } = options;
  if (leave_type_id !== undefined) validateId(leave_type_id, 'leave type');

  const narrowed = [employee_ids?.length, from, to, leave_type_id, pending].some(Boolean);
  if (narrowed) {
    // Every page, so that the filters can be applied here as well, and counted
    const leaves = await fetchList<unknown>(ENDPOINTS.leaves, {
      params: {
        employee_ids,
        from,
        to,
        leave_type_id: leave_type_id === undefined ? undefined : [leave_type_id],
        // On its own it gives only pending ones, for the whole company too (verified live on 2026-07-01)
        include_pending: pending || undefined,
      },
    });
    return sliceForPagination(
      inWindow(
        ofEmployees(parseArray('Leave', LeaveSchema, leaves), employee_ids),
        from,
        to
      ).filter(
        leave =>
          (leave_type_id === undefined || leave.leave_type_id === String(leave_type_id)) &&
          (!pending || isPending(leave))
      ),
      params
    );
  }

  const page = await fetchPage<unknown>(ENDPOINTS.leaves, {
    params: { page: params.page, limit: params.limit },
  });
  return paginateResponse(
    parseArray('Leave', LeaveSchema, page.data),
    params.page,
    params.limit,
    page.meta?.total,
    page.meta?.has_next_page
  );
}

/**
 * Every leave of some employees, across all pages, overlapping a date window
 * when one is given.
 * The planner reads leave cover with this so that an employee with more than
 * a page of leave records in the window is never silently under-covered.
 */
export async function listLeavesInRange(
  employeeIds: Id[],
  from?: string,
  to?: string,
  options: Pick<RequestOptions, 'timeout' | 'noRetry'> = {}
): Promise<Leave[]> {
  const leaves = await fetchList<unknown>(ENDPOINTS.leaves, {
    ...options,
    params: { employee_ids: employeeIds, from, to },
  });
  return inWindow(ofEmployees(parseArray('Leave', LeaveSchema, leaves), employeeIds), from, to);
}

/**
 * Every leave of some employees that still awaits a decision, across all
 * pages. `include_pending=true` on its own returns only pending leaves
 * (verified live on 2026-07-01); the result is filtered again here so that a
 * server ignoring the parameter cannot turn this into "every leave".
 */
export async function listPendingLeaves(
  employeeIds: string[],
  from?: string,
  to?: string
): Promise<Leave[]> {
  const leaves = await fetchList<unknown>(ENDPOINTS.leaves, {
    params: { employee_ids: employeeIds, include_pending: true, from, to },
  });
  return inWindow(
    ofEmployees(parseArray('Leave', LeaveSchema, leaves), employeeIds),
    from,
    to
  ).filter(isPending);
}

/**
 * Get a specific leave by ID
 */
export async function getLeave(id: Id, options?: RequestOptions): Promise<Leave> {
  validateId(id, 'leave');

  const leave = await fetchOne<unknown>(endpointWithId(ENDPOINTS.leaves, id), options);
  return parseData('Leave', LeaveSchema, leave);
}

/**
 * List all leave types
 */
export async function listLeaveTypes(): Promise<LeaveType[]> {
  return cached(
    'leave-types:all',
    () => fetchList<LeaveType>(ENDPOINTS.leaveTypes),
    CACHE_TTL.leaves
  );
}

type LeaveOfType = Pick<Leave, 'leave_type_id' | 'leave_type_name'>;

/** How long an answer waits for the names of the leave types, which it can do without */
const TYPE_NAMES_WAIT_MS = 5_000;

/**
 * What the type of each of these leaves is called, or null when that cannot be
 * read. A leave has a field for it, which Factorial leaves empty (verified live
 * on 2026-07-01), so the name comes from the list of types. Leaves that are
 * still being read are waited for at the same time as the types. Undefined when
 * no type came with a name, so that a list says that it was not sent.
 */
export async function getLeaveTypeNames(
  leaves: LeaveOfType[] | Promise<LeaveOfType[]>
): Promise<Array<string | null | undefined>> {
  const [types, read] = await Promise.all([
    inTime(listLeaveTypes(), TYPE_NAMES_WAIT_MS).catch((): unknown[] => []),
    leaves,
  ]);
  // Not checked by a schema: a type in another shape must not stop the answer
  const names = new Map(
    (types as Array<Partial<LeaveType> | null>).map(type => [String(type?.id), type?.name])
  );
  const unnamed = names.size > 0 && [...names.values()].every(name => name === undefined);
  return read.map(leave => {
    const name: unknown = leave.leave_type_name || names.get(String(leave.leave_type_id));
    if (!name && unnamed) return undefined;
    return typeof name === 'string' && name !== '' ? name : null;
  });
}

/**
 * The IDs of the types that Factorial calls workable, read only when one of these
 * leaves is approved. Empty when the types cannot be read: it only adds a remark.
 */
export async function getWorkableLeaveTypes(leaves: Promise<Leave[]>): Promise<Set<string>> {
  if (!(await leaves).some(leave => leave.approved)) return new Set();
  const types = await inTime(listLeaveTypes(), TYPE_NAMES_WAIT_MS).catch((): unknown[] => []);
  return new Set(
    (types as Array<Partial<LeaveType> | null>)
      .filter(type => type?.workable === true)
      .map(type => String(type?.id))
  );
}

/**
 * Get a specific leave type by ID
 */
export async function getLeaveType(id: Id): Promise<LeaveType> {
  validateId(id, 'leave type');

  return fetchOne<LeaveType>(endpointWithId(ENDPOINTS.leaveTypes, id));
}

/**
 * List the allowances the time-off policies define. They are the company's
 * rules, the same for everybody under a policy: nobody's balance is in them.
 */
export async function listAllowances(
  options?: PaginationInput
): Promise<PaginatedResponse<Allowance>> {
  const params = buildPaginationParams(options);
  const page = await fetchPage<Allowance>(ENDPOINTS.allowances, { params });
  return paginateResponse(
    page.data,
    params.page,
    params.limit,
    page.meta?.total,
    page.meta?.has_next_page
  );
}

/**
 * One employee's balance of an allowance, with the allowance's name and unit.
 * An unlimited allowance has no meaningful amount available.
 */
export type AllowanceBalance = {
  allowance_name?: string | null;
  unit?: string | null;
  unlimited: boolean | null;
  /** The fields that came in a form that nobody can read as an amount or an ID */
  not_readable?: string[];
} & Partial<AllowanceStat>;

/**
 * One balance as it came. A field in another form than the documented one is
 * left out and named, so that it does not take the other balances with it.
 */
function readBalance(stat: unknown): Partial<AllowanceStat> & { not_readable?: string[] } {
  const { data, error } = AllowanceStatSchema.safeParse(stat);
  if (data) return data;
  const fields = [...new Set(error.issues.map(({ path }) => String(path[0] ?? '')))];
  // Without them nobody knows whose balance it is
  if (fields.includes('') || fields.includes('employee_id')) {
    return parseData('AllowanceStat', AllowanceStatSchema, stat);
  }
  const rest = Object.entries(stat as object).filter(([field]) => !fields.includes(field));
  return { ...Object.fromEntries(rest), not_readable: fields };
}

/** Whether an allowance has no limit; null when its fields do not say it */
function unlimitedIn(allowance: Allowance | undefined): boolean | null {
  const said = [allowance?.unlimited_holidays, allowance?.unlimited_accrued_hours];
  return said.some(Boolean) || (said.includes(undefined) ? null : false);
}

/**
 * The balance of each of these employees in each of their allowances, as of today
 */
export async function listAllowanceBalances(employeeIds: Id[]): Promise<AllowanceBalance[]> {
  // Without a person Factorial refuses the request, and nobody was asked about
  if (employeeIds.length === 0) return [];
  employeeIds.forEach(id => validateId(id, 'employee'));
  const wanted = new Set(employeeIds.map(String));

  const [stats, allowances] = await Promise.all([
    fetchList<unknown>(ENDPOINTS.allowanceStats, { params: { employee_ids: [...wanted] } }),
    fetchList<Allowance>(ENDPOINTS.allowances),
  ]);
  const definitions = new Map(allowances.map(a => [String(a.id), a]));
  // Undefined when no definition came with it, so that the list says that it was not sent
  const sent = (field: keyof Allowance) =>
    allowances.length === 0 || allowances.some(allowance => allowance[field] !== undefined);
  return stats
    .map(readBalance)
    .filter(stat => wanted.has(String(stat.employee_id)))
    .map(stat => {
      const definition = definitions.get(String(stat.allowance_id));
      return {
        allowance_name: sent('name') ? (definition?.name ?? null) : undefined,
        unit: sent('allowance_type') ? (definition?.allowance_type ?? null) : undefined,
        unlimited: unlimitedIn(definition),
        ...stat,
      };
    });
}

/**
 * The words Factorial has for the two halves of a day. The first is misspelt in
 * its API. No value means a full day, which an update has to say.
 */
export const HALF_DAYS = {
  start: 'beggining_of_day',
  finish: 'end_of_day',
  all_day: null,
} as const;

/** A leave input with `half_day` in the words of the API */
function leaveBody(input: UpdateLeaveInput): Record<string, unknown> {
  const { half_day: half, ...rest } = input;
  return half === undefined ? rest : { ...rest, half_day: HALF_DAYS[half] };
}

/** Whether a leave shows the part of the day that was asked for: without the field it shows nothing */
export function hasHalfDay(leave: Leave, asked: UpdateLeaveInput['half_day']): boolean {
  return asked === undefined || halfDayIn(leave.half_day) === HALF_DAYS[asked];
}

/**
 * Create a new leave request
 */
export async function createLeave(input: CreateLeaveInput): Promise<Leave> {
  return auditedOperation(AuditAction.CREATE, 'leave', undefined, async () => {
    // The tool says itself what it means when the answer holds no leave
    const leave = await postOne<Leave>(ENDPOINTS.leaves, leaveBody(input), {
      doubt: () => false,
    });
    return leave;
  });
}

/**
 * Update a leave request
 */
export async function updateLeave(id: Id, input: UpdateLeaveInput): Promise<Leave> {
  validateId(id, 'leave');

  return auditedOperation(AuditAction.UPDATE, 'leave', id, async () => {
    const leave = await patchOne<Leave>(endpointWithId(ENDPOINTS.leaves, id), leaveBody(input));
    return leave;
  });
}

/**
 * Cancel a leave request
 */
export async function cancelLeave(id: Id): Promise<void> {
  validateId(id, 'leave');

  return auditedOperation(AuditAction.DELETE, 'leave', id, async () => {
    await deleteOne(endpointWithId(ENDPOINTS.leaves, id));
  });
}

/**
 * A decision taken on a leave that is not routed to the caller, on its
 * approver's behalf. Recorded on the audit entry of the decision itself.
 */
export interface ApproverOverride {
  /** The leave's own approver; null when the employee record names none */
  approverId: string | null;
  /** The caller. Never unknown: an unidentified caller cannot override */
  callerId: string;
  /** Why the caller is deciding someone else's request */
  reason: string;
}

function overrideChanges(
  override?: ApproverOverride
): Record<string, { from?: unknown; to: unknown }> | undefined {
  if (!override) return undefined;
  return {
    approver_override: { from: override.approverId, to: override.callerId },
    override_reason: { to: override.reason },
  };
}

/**
 * Approve a leave request
 *
 * Whether the caller is the leave's approver is decided by the tool handler
 * (checkLeaveApprover) before this is reached; `override` only records that
 * the check was deliberately overridden.
 */
export async function approveLeave(
  id: Id,
  input?: LeaveDecisionInput,
  override?: ApproverOverride
): Promise<Leave> {
  validateId(id, 'leave');

  return auditedOperation(
    AuditAction.APPROVE,
    'leave',
    id,
    async () => {
      return postAction<Leave>(
        ENDPOINTS.approveLeave,
        { ...input, id: String(id) },
        { doubt: unlessOther(id, 'leave') }
      );
    },
    overrideChanges(override)
  );
}

/**
 * Reject a leave request
 *
 * See approveLeave for what `override` means.
 */
export async function rejectLeave(
  id: Id,
  input?: LeaveDecisionInput,
  override?: ApproverOverride
): Promise<Leave> {
  validateId(id, 'leave');

  return auditedOperation(
    AuditAction.REJECT,
    'leave',
    id,
    async () => {
      return postAction<Leave>(
        ENDPOINTS.rejectLeave,
        { ...input, id: String(id) },
        { doubt: unlessOther(id, 'leave') }
      );
    },
    overrideChanges(override)
  );
}
