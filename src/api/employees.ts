/**
 * Employee API endpoints
 */

import { fetchList, fetchOne, postOne, patchOne, postAction } from '../http-client.js';
import { cache, cached, CACHE_TTL } from '../cache.js';
import {
  buildPaginationParams,
  sliceForPagination,
  type PaginatedResponse,
} from '../pagination.js';
import type { Employee, Team, CreateEmployeeInput, UpdateEmployeeInput } from '../schemas.js';
import { AuditAction, auditedOperation } from '../audit.js';
import { validateId } from '../utils.js';
import { ENDPOINTS, endpointWithId } from '../endpoints.js';
import { NotFoundError } from '../errors.js';
import type { ListEmployeesOptions } from '../types.js';
import { getTeam } from './teams.js';

/** A page of employees, and how much of a team filter could not be answered */
export interface EmployeePage extends PaginatedResponse<Employee> {
  /** Members of the requested team who are not in the employee list we can read */
  unlistedTeamMembers: number;
}

/**
 * List one page of employees, optionally of one team or location.
 *
 * The whole list is read (from the cache when it is there), filtered and
 * sliced here, so `page` and `limit` count the people who match and the total
 * is known. Team membership is on the team (`employee_ids`), not on the
 * employee. Callers that need everyone use `listAllEmployees`.
 */
export async function listEmployees(options?: ListEmployeesOptions): Promise<EmployeePage> {
  let employees = await listAllEmployees();
  let unlistedTeamMembers = 0;

  if (options?.team_id !== undefined) {
    // The reference does not promise `employee_ids`. Without it nobody knows who
    // is in the team, which is not the same as nobody being in it.
    const team: Partial<Team> = await getTeam(options.team_id);
    if (!Array.isArray(team.employee_ids)) {
      throw new Error(`Factorial did not return the members of team ${options.team_id}.`);
    }
    const members = new Set(team.employee_ids);
    employees = employees.filter(e => members.has(e.id));
    unlistedTeamMembers = members.size - employees.length;
  }
  if (options?.manager_id !== undefined) {
    const managerId = String(options.manager_id);
    employees = employees.filter(e => e.manager_id === managerId);
  }
  if (options?.location_id !== undefined) {
    const locationId = String(options.location_id);
    employees = employees.filter(e => e.location_id === locationId);
  }

  return {
    ...sliceForPagination(employees, buildPaginationParams(options)),
    unlistedTeamMembers,
  };
}

/**
 * Get a specific employee by ID
 *
 * The direct endpoint is tried first. If it answers 404, which happens for
 * employees the API key cannot see directly, the function falls back to listing
 * all employees and filtering. (Until 10.0.0 the direct endpoint always appeared
 * to return nothing, because the client unwrapped a `data` envelope the API does
 * not send for single records; the fallback was masking that bug.)
 */
export async function getEmployee(id: number, options?: { fresh?: boolean }): Promise<Employee> {
  validateId(id, 'employee');

  // A write guard that depends on this record must not decide from a copy up
  // to five minutes old.
  if (options?.fresh) cache.invalidate(`employee:${id}`);

  // Try the direct endpoint first
  try {
    const employee = await cached(
      `employee:${id}`,
      () => fetchOne<Employee>(endpointWithId(ENDPOINTS.employees, id)),
      CACHE_TTL.employees
    );

    // If we got a valid employee, return it
    if (employee) {
      return employee;
    }
  } catch (error) {
    // If direct fetch fails with NotFoundError, try fallback
    // (other errors will be re-thrown below)
    if (!(error instanceof NotFoundError)) {
      throw error;
    }
  }

  // Fallback: Fetch all employees and filter (same approach as searchEmployees)
  // This works around Factorial API limitations with the individual employee endpoint
  // A fresh read must not land on the cached list either.
  if (options?.fresh) cache.invalidate('employees:all');
  const allEmployees = await cached(
    'employees:all',
    () => fetchList<Employee>(ENDPOINTS.employees),
    CACHE_TTL.employees
  );

  const employee = allEmployees.find(emp => emp.id === String(id));

  if (!employee) {
    throw new Error(`Employee with ID ${id} not found.`);
  }

  return employee;
}

/**
 * Every employee, from the same cached read the client-side filters use.
 * One request answers "who is this person's approver" for a whole list.
 */
export async function listAllEmployees(): Promise<Employee[]> {
  return cached(
    'employees:all',
    () => fetchList<Employee>(ENDPOINTS.employees),
    CACHE_TTL.employees
  );
}

/**
 * Search employees by name or email
 */
export async function searchEmployees(query: string): Promise<Employee[]> {
  if (!query || query.trim().length < 2) {
    throw new Error('Search query must be at least 2 characters long.');
  }

  const allEmployees = await cached(
    'employees:all',
    () => fetchList<Employee>(ENDPOINTS.employees),
    CACHE_TTL.employees
  );

  const lowerQuery = query.toLowerCase().trim();

  return allEmployees.filter(
    emp =>
      emp.full_name?.toLowerCase().includes(lowerQuery) ||
      emp.email?.toLowerCase().includes(lowerQuery) ||
      emp.first_name?.toLowerCase().includes(lowerQuery) ||
      emp.last_name?.toLowerCase().includes(lowerQuery)
  );
}

/**
 * Create a new employee
 */
export async function createEmployee(input: CreateEmployeeInput): Promise<Employee> {
  return auditedOperation(
    AuditAction.CREATE,
    'employee',
    undefined,
    async () => {
      const employee = await postOne<Employee>(ENDPOINTS.employees, input);
      cache.invalidatePrefix('employees');
      return employee;
    },
    Object.fromEntries(Object.entries(input).map(([k, v]) => [k, { to: v }]))
  );
}

/**
 * Update an existing employee
 */
export async function updateEmployee(id: number, input: UpdateEmployeeInput): Promise<Employee> {
  validateId(id, 'employee');

  return auditedOperation(AuditAction.UPDATE, 'employee', id, async () => {
    const employee = await patchOne<Employee>(endpointWithId(ENDPOINTS.employees, id), input);
    cache.invalidate(`employee:${id}`);
    cache.invalidatePrefix('employees');
    return employee;
  });
}

/**
 * Terminate an employee with the documented request.
 *
 * The documented update has no `terminated_on`, and a field Factorial does not
 * know is ignored without an error. So the outcome is read from the answer:
 * the right person with the right date, or an error.
 */
export async function terminateEmployee(
  id: number,
  terminatedOn: string,
  reason?: string
): Promise<Employee> {
  validateId(id, 'employee');

  return auditedOperation(
    AuditAction.TERMINATE,
    'employee',
    id,
    async () => {
      let employee: Employee | null;
      try {
        employee = await postAction<Employee | null>(ENDPOINTS.terminateEmployee, {
          id: String(id),
          terminated_on: terminatedOn,
          ...(reason ? { termination_reason: reason } : {}),
        });
      } finally {
        cache.invalidate(`employee:${id}`);
        cache.invalidatePrefix('employees');
      }
      if (
        String(employee?.id) !== String(id) ||
        employee?.terminated_on?.slice(0, 10) !== terminatedOn
      ) {
        throw new Error(
          `Factorial accepted the request but its answer does not show employee ${id} with the termination date ${terminatedOn}. ` +
            'Read the employee with get before trying again.'
        );
      }
      return employee;
    },
    { terminated_on: { to: terminatedOn }, reason: { to: reason } }
  );
}
