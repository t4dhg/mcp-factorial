/**
 * Attendance API endpoints: shifts, open shifts, per-day summaries, clocking
 *
 * Verified against the live API on version 2026-07-01 (read-only, 2026-09-06):
 * - /attendance/shifts honours employee_ids[], start_on, end_on, ids[],
 *   updated_at, workable and half_day. It ignores employee_id (singular),
 *   clock_in_gte, clock_in_lte, page and limit, and returns every matching
 *   record with `paginateable: false`. Pagination is therefore client-side.
 * - Single-record GETs and every write return the record at the top level.
 * - estimated_times and worked_times require employee_ids[] and start_on.
 */

import {
  fetchList,
  fetchOne,
  postOne,
  patchOne,
  deleteOne,
  factorialRequest,
  type RequestOptions,
  unlessFor,
} from '../http-client.js';
import { cache } from '../cache.js';
import {
  buildPaginationParams,
  sliceForPagination,
  type PaginatedResponse,
} from '../pagination.js';
import {
  ShiftSchema,
  OpenShiftSchema,
  EstimatedTimeSchema,
  WorkedTimeSchema,
  AttendanceReviewSchema,
  EditTimesheetRequestSchema,
  CreateEditTimesheetRequestInputSchema,
  CreateShiftInputSchema,
  UpdateShiftInputSchema,
  ClockInputSchema,
  type Shift,
  type OpenShift,
  type EstimatedTime,
  type WorkedTime,
  type AttendanceReview,
  type EditTimesheetRequest,
  type CreateEditTimesheetRequestInput,
  type CreateShiftInput,
  type UpdateShiftInput,
  type ClockInput,
} from '../schemas.js';
import { parseData, parseArray, parseWritten } from '../schemas/shared.js';
import { ofEmployees, withField } from './filtered-list.js';
import { AuditAction, auditedOperation } from '../audit.js';
import { isCalendarDate, validateId, type Id } from '../utils.js';
import { ENDPOINTS, endpointWithId } from '../endpoints.js';
import { NotFoundError, UnprocessableEntityError, ValidationError } from '../errors.js';
import type { ListShiftsOptions, DailyTimesOptions } from '../types.js';

/**
 * Format a Date as ISO 8601 with the offset of the machine running the server,
 * which is what the clock_in and clock_out endpoints expect in `now`.
 */
export function formatLocalIso(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/** Today's date, YYYY-MM-DD, in the zone of the machine running the server */
export function localToday(now: Date = new Date()): string {
  return formatLocalIso(now).slice(0, 10);
}

/**
 * Factorial answers a shift write for a missing or invisible employee with
 * `404 El recurso no existe`, which points at the wrong thing entirely.
 */
function rewriteShiftWriteError(error: unknown, employeeId: Id | undefined): never {
  if (error instanceof NotFoundError) {
    throw new Error(
      `Factorial answered 404 to the shift write. For this endpoint that means the employee ` +
        `(${employeeId ?? 'not provided'}) does not exist or is not visible to this API key, ` +
        'not that the shift endpoint is missing.'
    );
  }
  if (error instanceof UnprocessableEntityError || error instanceof ValidationError) {
    const message = error.message.toLowerCase();
    if (
      message.includes('approv') ||
      message.includes('edit_timesheet') ||
      message.includes('permi')
    ) {
      throw new Error(
        `${error.message}\n\nThis tenant appears to require approval for attendance edits. ` +
          'File a request that a manager approves instead, with action create_edit_request.'
      );
    }
  }
  throw error;
}

/**
 * List shifts. Refuses an unbounded query: with no date range, no ids and no
 * updated_at the endpoint returns every shift in the company (tens of
 * thousands of records in a large one).
 */
export async function listShifts(
  options: ListShiftsOptions = {}
): Promise<PaginatedResponse<Shift>> {
  const bounded =
    (options.start_on && options.end_on) ||
    (options.ids && options.ids.length > 0) ||
    options.updated_at;
  if (!bounded) {
    throw new Error(
      'Refusing to list shifts without bounds: pass start_on and end_on (YYYY-MM-DD), or ids, ' +
        'or updated_at. Factorial ignores page and limit on this endpoint and returns every ' +
        'shift in the company otherwise.'
    );
  }

  const params = buildPaginationParams(options);
  const shifts = await fetchList<unknown>(ENDPOINTS.shifts, {
    params: {
      employee_ids: options.employee_ids,
      start_on: options.start_on,
      end_on: options.end_on,
      ids: options.ids,
      updated_at: options.updated_at,
      workable: options.workable,
      // Takes only true or false, and answers 400 to the name of a half
      half_day: options.half_day === undefined ? undefined : true,
    },
  });

  // The reference spells the first half both ways
  const half = (value: string | null) => value?.replace('beginning', 'beggining');
  const { ids, workable, half_day } = options;
  // Factorial may read a day that is written another way, which cannot be compared as text
  const [start_on, end_on, updated_at] = [options.start_on, options.end_on, options.updated_at].map(
    day => (day && isCalendarDate(day) ? day : undefined)
  );
  const wanted = new Set(ids?.map(String));
  // Factorial applies all of these. One that it stopped knowing would be ignored
  // without an error, and the answer would still say that it was applied.
  const read = parseArray('Shift', ShiftSchema, shifts);
  if (updated_at) withField(read, 'updated_at');
  const parsed = read.filter(
    shift =>
      (half_day === undefined || half(shift.half_day) === half_day) &&
      (wanted.size === 0 || wanted.has(shift.id)) &&
      // The two days differ for a shift that belongs to the day before
      [shift.date, shift.reference_date ?? shift.date].some(
        day => (!start_on || day >= start_on) && (!end_on || day <= end_on)
      ) &&
      (workable === undefined || shift.workable === workable) &&
      // Factorial gives the moment in UTC, and takes a day
      (updated_at === undefined || !shift.updated_at || shift.updated_at.startsWith(updated_at))
  );
  return sliceForPagination(ofEmployees(parsed, options.employee_ids), params);
}

/** All shifts for some employees in a date range, unpaginated and validated */
export async function listShiftsInRange(
  employeeIds: Id[],
  startOn: string,
  endOn: string,
  options: Pick<RequestOptions, 'timeout' | 'noRetry'> = {}
): Promise<Shift[]> {
  const shifts = await fetchList<unknown>(ENDPOINTS.shifts, {
    ...options,
    params: { employee_ids: employeeIds, start_on: startOn, end_on: endOn },
  });
  return ofEmployees(parseArray('Shift', ShiftSchema, shifts), employeeIds);
}

/** Get a specific shift by ID */
export async function getShift(id: Id): Promise<Shift> {
  validateId(id, 'shift');
  const shift = await fetchOne<unknown>(endpointWithId(ENDPOINTS.shifts, id));
  return parseData('Shift', ShiftSchema, shift);
}

/**
 * Create a shift. `source` is always sent as `api`, so the record is
 * distinguishable from a live clock in Factorial's own activity log.
 */
export async function createShift(input: CreateShiftInput): Promise<Shift> {
  const body = CreateShiftInputSchema.parse(input);
  return auditedOperation(AuditAction.CREATE, 'shift', undefined, async () => {
    try {
      const shift = await postOne<unknown>(
        ENDPOINTS.shifts,
        { ...body, source: 'api' },
        { doubt: unlessFor(body.employee_id) }
      );
      cache.invalidatePrefix('shifts');
      return parseWritten('Shift', ShiftSchema, shift);
    } catch (error) {
      rewriteShiftWriteError(error, body.employee_id);
    }
  });
}

/** Update a shift */
export async function updateShift(id: Id, input: UpdateShiftInput): Promise<Shift> {
  validateId(id, 'shift');
  const body = UpdateShiftInputSchema.parse(input);
  return auditedOperation(AuditAction.UPDATE, 'shift', id, async () => {
    const shift = await patchOne<unknown>(endpointWithId(ENDPOINTS.shifts, id), body);
    cache.invalidatePrefix('shifts');
    return parseWritten('Shift', ShiftSchema, shift);
  });
}

/** Delete a shift */
export async function deleteShift(id: Id): Promise<void> {
  validateId(id, 'shift');
  return auditedOperation(AuditAction.DELETE, 'shift', id, async () => {
    await deleteOne(endpointWithId(ENDPOINTS.shifts, id));
    cache.invalidatePrefix('shifts');
  });
}

/** Currently open shifts, optionally for one employee */
export async function listOpenShifts(
  employeeId?: Id,
  options: Pick<RequestOptions, 'timeout' | 'noRetry'> = {}
): Promise<OpenShift[]> {
  const data = await fetchList<unknown>(ENDPOINTS.openShifts, {
    ...options,
    params: { employee_ids: employeeId ? [employeeId] : undefined },
  });
  const parsed = parseArray('OpenShift', OpenShiftSchema, data);
  return employeeId ? parsed.filter(s => s.employee_id === String(employeeId)) : parsed;
}

/** Expected minutes per day from the weekly contract pattern */
export async function listEstimatedTimes(options: DailyTimesOptions): Promise<EstimatedTime[]> {
  const data = await fetchList<unknown>(ENDPOINTS.estimatedTimes, {
    params: {
      employee_ids: options.employee_ids,
      start_on: options.start_on,
      end_on: options.end_on,
    },
  });
  return ofEmployees(parseArray('EstimatedTime', EstimatedTimeSchema, data), options.employee_ids);
}

/** Tracked minutes and day type per day; the holiday calendar surfaces here */
export async function listWorkedTimes(options: DailyTimesOptions): Promise<WorkedTime[]> {
  const data = await fetchList<unknown>(ENDPOINTS.workedTimes, {
    params: {
      employee_ids: options.employee_ids,
      start_on: options.start_on,
      end_on: options.end_on,
    },
  });
  return ofEmployees(parseArray('WorkedTime', WorkedTimeSchema, data), options.employee_ids);
}

/**
 * Dates whose timesheet has been signed off, which are closed for writing.
 *
 * This is the only read that answers "can I write to this date". There is no
 * period or lock resource in the 2026-07-01 API; a reviewed date is the lock.
 */
export async function listReviews(options: DailyTimesOptions): Promise<AttendanceReview[]> {
  const data = await fetchList<unknown>(ENDPOINTS.reviews, {
    params: {
      employee_ids: options.employee_ids,
      start_on: options.start_on,
      end_on: options.end_on,
    },
  });
  return ofEmployees(
    parseArray('AttendanceReview', AttendanceReviewSchema, data),
    options.employee_ids
  );
}

/**
 * Edit timesheet requests, Factorial's route for changing a signed-off day.
 *
 * Hours cannot be written directly onto a reviewed date; a request is filed and
 * whoever approves timesheets decides.
 */
export async function listEditTimesheetRequests(
  employeeIds?: Id[],
  options: Pick<RequestOptions, 'timeout' | 'noRetry'> = {}
): Promise<EditTimesheetRequest[]> {
  const data = await fetchList<unknown>(ENDPOINTS.editTimesheetRequests, {
    ...options,
    params: { employee_ids: employeeIds },
  });
  return ofEmployees(
    parseArray('EditTimesheetRequest', EditTimesheetRequestSchema, data),
    employeeIds
  );
}

/** File a request to change a timesheet. This notifies whoever approves them. */
export async function createEditTimesheetRequest(
  input: CreateEditTimesheetRequestInput
): Promise<EditTimesheetRequest> {
  const body = CreateEditTimesheetRequestInputSchema.parse(input);
  return auditedOperation(
    AuditAction.CREATE,
    'edit_timesheet_request',
    body.employee_id,
    async () => {
      const created = await postOne<unknown>(ENDPOINTS.editTimesheetRequests, body, {
        doubt: unlessFor(body.employee_id),
      });
      cache.invalidatePrefix('shifts');
      return parseWritten('EditTimesheetRequest', EditTimesheetRequestSchema, created);
    }
  );
}

async function clockAction(
  action: 'clock_in' | 'clock_out',
  input: ClockInput,
  now: Date
): Promise<Shift> {
  const body = ClockInputSchema.parse(input);
  const endpoint = action === 'clock_in' ? ENDPOINTS.clockIn : ENDPOINTS.clockOut;
  return auditedOperation(AuditAction.CREATE, `shift_${action}`, undefined, async () => {
    try {
      const shift = await factorialRequest<unknown>(endpoint, {
        method: 'POST',
        body: { ...body, now: formatLocalIso(now) },
        doubt: unlessFor(body.employee_id),
      });
      cache.invalidatePrefix('shifts');
      return parseWritten('Shift', ShiftSchema, shift);
    } catch (error) {
      rewriteShiftWriteError(error, body.employee_id);
    }
  });
}

/** Clock an employee in now */
export async function clockIn(input: ClockInput, now: Date = new Date()): Promise<Shift> {
  return clockAction('clock_in', input, now);
}

/** Clock an employee out now */
export async function clockOut(input: ClockInput, now: Date = new Date()): Promise<Shift> {
  return clockAction('clock_out', input, now);
}
