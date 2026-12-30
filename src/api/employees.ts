/**
 * Employee API endpoints
 */

import { withField } from './filtered-list.js';
import {
  fetchList,
  fetchPage,
  fetchOne,
  postOne,
  patchOne,
  postAction,
  type RequestOptions,
} from '../http-client.js';
import { cache, cached, CACHE_TTL } from '../cache.js';
import {
  buildPaginationParams,
  sliceForPagination,
  type PaginatedResponse,
} from '../pagination.js';
import type { Employee, Team, CreateEmployeeInput, UpdateEmployeeInput } from '../schemas.js';
import { AuditAction, auditedOperation } from '../audit.js';
import { inTime, dayIn, validateId, withoutAccents, type Id, monthAndDay } from '../utils.js';
import { ENDPOINTS, endpointWithId } from '../endpoints.js';
import { NotFoundError, UnknownEmployeeError } from '../errors.js';
import type { ListEmployeesOptions } from '../types.js';
import { getTeam } from './teams.js';
import { hasLeft } from './contracts.js';
import { localToday } from './attendance.js';

/** A page of employees, and how much of a team filter could not be answered */
export interface EmployeePage extends PaginatedResponse<Employee> {
  /** Members of the requested team who are not in the employee list we can read */
  unlistedTeamMembers: number;
  /** Of all who match, not only of this page: how many are not active, and of how many it is not said */
  notActive: number;
  activeUnknown: number;
  /** Of all who match: whose seniority counts from a day that has not come yet */
  notStarted: Array<Employee['id']>;
  /** Of the people who match the other filters: how many have no date to compare with joined_from and joined_to */
  undated: number;
  /** Of the people who match the other filters: how many are not active, or have a last day, and none that can be compared with left_from and left_to */
  withoutLastDay: number;
  /** Of the people who match the other filters: how many have no birthday to compare with birthday_month */
  withoutBirthday: number;
}

/**
 * List one page of employees, optionally of one team, location or manager, or
 * whose name or email matches a query.
 *
 * The whole list is read (from the cache when it is there), filtered and
 * sliced here, so `page` and `limit` count the people who match and the total
 * is known. Team membership is on the team (`employee_ids`), not on the
 * employee. Callers that need everyone use `listAllEmployees`.
 */
export async function listEmployees(options?: ListEmployeesOptions): Promise<EmployeePage> {
  if (options?.query !== undefined) matching([], options.query);
  let employees = await listAllEmployees();
  let unlistedTeamMembers = 0;

  if (options?.team_id !== undefined) {
    // The reference does not promise `employee_ids`. Without it nobody knows who
    // is in the team, which is not the same as nobody being in it.
    const team: Partial<Team> = await getTeam(options.team_id);
    if (!Array.isArray(team.employee_ids)) {
      throw new Error(`Factorial did not return the members of team ${options.team_id}.`);
    }
    const members = new Set(team.employee_ids.map(String));
    employees = employees.filter(e => members.has(String(e.id)));
    unlistedTeamMembers = members.size - employees.length;
  }
  if (options?.query !== undefined) employees = matching(employees, options.query);
  if (options?.manager_id !== undefined) {
    const managerId = String(options.manager_id);
    employees = withField(employees, 'manager_id').filter(e => String(e.manager_id) === managerId);
  }
  if (options?.location_id !== undefined) {
    const locationId = String(options.location_id);
    employees = withField(employees, 'location_id').filter(
      e => String(e.location_id) === locationId
    );
  }
  // Who has left is not active, whatever the record says or leaves out
  const unknown = (e: Employee) => typeof e.active !== 'boolean' && hasLeft(e) !== true;
  const activeUnknown = employees.filter(unknown).length;
  if (options?.only_active) {
    // Factorial can call somebody active after their last day
    employees = withField(employees, 'active').filter(e => e.active && !hasLeft(e));
  }
  const { joined_from: from, joined_to: to } = options ?? {};
  let undated = 0;
  if (from !== undefined || to !== undefined) {
    const dated = withField(employees, 'seniority_calculation_date').filter(e =>
      dayIn(e.seniority_calculation_date)
    );
    undated = employees.length - dated.length;
    employees = dated.filter(e => {
      const joined = dayIn(e.seniority_calculation_date) ?? '';
      return (from === undefined || joined >= from) && (to === undefined || joined <= to);
    });
  }
  const { left_from: leftFrom, left_to: leftTo } = options ?? {};
  let withoutLastDay = 0;
  if (leftFrom !== undefined || leftTo !== undefined) {
    const all = withField(employees, 'terminated_on');
    withoutLastDay = all.filter(
      e => (e.active === false || e.terminated_on) && !dayIn(e.terminated_on)
    ).length;
    employees = all.filter(e => {
      const last = dayIn(e.terminated_on);
      return last && (!leftFrom || last >= leftFrom) && (!leftTo || last <= leftTo);
    });
  }
  const month = options?.birthday_month;
  let withoutBirthday = 0;
  if (month !== undefined) {
    const known = withField(employees, 'birthday_on').flatMap(employee => {
      const day = monthAndDay(employee.birthday_on);
      return day ? [{ employee, day }] : [];
    });
    withoutBirthday = employees.length - known.length;
    employees = known
      .filter(({ day }) => Number(day.slice(0, 2)) === month)
      // A search has the best match first
      .sort((a, b) => (options?.query === undefined ? a.day.localeCompare(b.day) : 0))
      .map(({ employee }) => employee);
  }

  return {
    ...sliceForPagination(employees, buildPaginationParams(options)),
    undated,
    withoutLastDay,
    withoutBirthday,
    unlistedTeamMembers,
    notActive: employees.filter(e => e.active === false || hasLeft(e) === true).length,
    notStarted: employees
      .filter(
        e =>
          e.active !== false &&
          !hasLeft(e) &&
          (dayIn(e.seniority_calculation_date) ?? '') > localToday()
      )
      .map(e => e.id),
    activeUnknown: options?.only_active ? activeUnknown : employees.filter(unknown).length,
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
export async function getEmployee(id: Id, options?: { fresh?: boolean }): Promise<Employee> {
  validateId(id, 'employee');

  // A write guard that depends on this record must not decide from a copy up
  // to five minutes old.
  if (options?.fresh) cache.invalidate(`employee:${id}`);

  // Try the direct endpoint first
  try {
    return await cached(
      `employee:${id}`,
      () => fetchOne<Employee>(endpointWithId(ENDPOINTS.employees, id)),
      CACHE_TTL.employees
    );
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
  const allEmployees = await listAllEmployees();

  const employee = allEmployees.find(emp => String(emp.id) === String(id));

  if (!employee) {
    throw new UnknownEmployeeError(`Employee with ID ${id} not found.`);
  }

  return employee;
}

/** Fewer people than this are read one by one */
const TOGETHER_FROM = 3;
const IDS_PER_PAGE = 100;
const TOGETHER_WAIT_MS = 5_000;

/**
 * Read the people who are not in the cache with one request for each 100, so
 * that getEmployee finds them there. A record read this way is the same as the
 * one read alone (verified live on 2026-12-30). Whoever is not in the answer,
 * or all when it cannot be read in time, is left for getEmployee, which says
 * what is wrong.
 */
export async function getEmployeesTogether(ids: Id[]): Promise<void> {
  const missing = [...new Set(ids.map(String))].filter(id => !cache.get(`employee:${id}`));
  if (missing.length < TOGETHER_FROM) return;
  const read = async (some: string[]) => {
    const { data } = await fetchPage<Employee | null>(ENDPOINTS.employees, {
      params: { ids: some, page: 1, limit: IDS_PER_PAGE },
      noRetry: true,
    });
    return new Map(data.map(person => [String(person?.id), person]));
  };
  const reads: Array<Promise<unknown>> = [];
  for (let first = 0; first < missing.length; first += IDS_PER_PAGE) {
    const some = missing.slice(first, first + IDS_PER_PAGE);
    const people = inTime(read(some), TOGETHER_WAIT_MS);
    reads.push(
      ...some.map(id =>
        cached(
          `employee:${id}`,
          async () => {
            const person = (await people).get(id);
            if (!person) throw new UnknownEmployeeError(`Employee ${id} is not in the answer.`);
            return person;
          },
          CACHE_TTL.employees,
          // Who asks for one of them alone would be told that the read of all was too slow
          false
        )
      )
    );
  }
  await Promise.allSettled(reads);
}

/**
 * Every employee, from the same cached read the client-side filters use.
 * One request answers "who is this person's approver" for a whole list.
 */
export async function listAllEmployees(): Promise<Employee[]> {
  return cached(
    'employees:all',
    // Without it nobody can be told from anybody else
    async () => withField(await fetchList<Employee>(ENDPOINTS.employees), 'id'),
    CACHE_TTL.employees
  );
}

/** The words of a name: a hyphen, a dot or a comma ends one, an apostrophe does not */
const wordsOf = (text: string): string[] =>
  withoutAccents(text)
    .replace(/['’‘ʼ´`]/g, '')
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);

/**
 * The employees whose name or email has every word of the query, in any order
 * and with or without accents: "garcia ana" finds Ana García. A search that
 * misses somebody reads as "there is no such person", and one that finds
 * somebody else has a model act on the wrong one. So those who have a
 * word that begins with each word of the query come first, and the part of an email that
 * colleagues share, after the @, counts only for a word that has an @ too.
 */
function matching(employees: Employee[], query: string): Employee[] {
  const terms = withoutAccents(query).split(/\s+/);
  // An address can come as copied: <person@example.com>, or with a full stop after it
  const addresses = terms
    .filter(term => term.includes('@'))
    .map(term => term.replace(/^[^@\p{L}\p{N}]*(mailto:)?|[^@\p{L}\p{N}]+$/gu, ''));
  const words = wordsOf(terms.filter(term => !term.includes('@')).join(' '));
  if ([...words, ...addresses].join('').length < 2) {
    throw new Error('Search query must have at least 2 characters that are letters or digits.');
  }
  // Not the preferred name: most people have none, and it is empty for all when the others are gone
  if (words.length > 0) withField(employees, 'full_name', 'first_name', 'last_name');
  if (addresses.length > 0) {
    withField(employees, 'email');
    const unreadable = employees.filter(e => e.email != null && typeof e.email !== 'string');
    if (unreadable.length > 0) {
      throw new Error(
        `The email of ${unreadable.length} of ${employees.length} employees is not text in Factorial's answer, so a search by address could miss somebody. Search by name instead.`
      );
    }
  }
  const addressOf = ({ email }: Employee) => withoutAccents(typeof email === 'string' ? email : '');
  const partsOf = (employee: Employee) => {
    const { full_name, preferred_name, first_name, last_name } = employee;
    return [
      full_name,
      preferred_name,
      first_name,
      last_name,
      addressOf(employee).split('@')[0],
    ].flatMap(part => wordsOf(part ?? ''));
  };
  const found = employees.filter(employee => {
    const text = partsOf(employee).join(' ');
    const address = addressOf(employee);
    return (
      words.every(word => text.includes(word)) && addresses.every(part => address.includes(part))
    );
  });
  // For "ana" Ana, then Anabel, then Susana: the first row is the one that gets taken
  const rank = (employee: Employee): number => {
    const parts = partsOf(employee);
    if (words.every(word => parts.includes(word))) return 0;
    return words.every(word => parts.some(part => part.startsWith(word))) ? 1 : 2;
  };
  const ranks = new Map(found.map(employee => [employee, rank(employee)]));
  return found.sort((a, b) => ranks.get(a)! - ranks.get(b)!);
}

/**
 * Search employees by name or email
 */
export async function searchEmployees(query: string): Promise<Employee[]> {
  matching([], query); // Refuses a query that is too short before anything is read
  return matching(await listAllEmployees(), query);
}

/**
 * The people on record who have an email of a new employee, or their name.
 * Read from Factorial, not from the cache: somebody may just have been added.
 * `missing` names what Factorial sent of nobody, so that nobody can be found by it.
 * `unread` holds who was not found, and has an email or a name in a form that cannot be compared.
 */
export async function searchSamePerson(
  wanted: Pick<CreateEmployeeInput, 'first_name' | 'last_name' | 'email'>,
  options?: RequestOptions
): Promise<{ byEmail: Employee[]; byName: Employee[]; missing: string[]; unread: Employee[] }> {
  // One record in another form must not end the search for all the others
  const nameOf = (...parts: unknown[]) =>
    parts.flatMap(part => (typeof part === 'string' ? wordsOf(part) : [])).join(' ');
  const email = wanted.email.trim().toLowerCase();
  const name = nameOf(wanted.first_name, wanted.last_name);
  const people = await fetchList<Employee>(ENDPOINTS.employees, options);
  // Factorial sends an empty field as null, so one that nobody has was renamed
  const nobodyHas = (...fields: Array<keyof Employee>) =>
    people.length > 0 && people.every(person => fields.every(field => person[field] === undefined));
  const missing = [
    ...(nobodyHas('email', 'login_email', 'personal_email', 'communications_email')
      ? ['email']
      : []),
    ...(nobodyHas('full_name', 'first_name', 'last_name') ? ['name'] : []),
  ];
  const hasEmail = (person: Employee) =>
    email !== '' &&
    [person.email, person.login_email, person.personal_email, person.communications_email].some(
      address => typeof address === 'string' && address.trim().toLowerCase() === email
    );
  const hasName = (person: Employee) =>
    name !== '' &&
    [nameOf(person.first_name, person.last_name), nameOf(person.full_name)].includes(name);
  const compared: Array<keyof Employee> = [
    'email',
    'login_email',
    'personal_email',
    'communications_email',
    'full_name',
    'first_name',
    'last_name',
  ];
  return {
    missing,
    byEmail: people.filter(hasEmail),
    byName: people.filter(person => !hasEmail(person) && hasName(person)),
    unread: people.filter(
      person =>
        !hasEmail(person) &&
        !hasName(person) &&
        compared.some(field => person[field] != null && typeof person[field] !== 'string')
    ),
  };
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
export async function updateEmployee(id: Id, input: UpdateEmployeeInput): Promise<Employee> {
  validateId(id, 'employee');

  return auditedOperation(AuditAction.UPDATE, 'employee', id, async () => {
    const employee = await patchOne<Employee>(endpointWithId(ENDPOINTS.employees, id), input);
    cache.invalidate(`employee:${id}`);
    cache.invalidatePrefix('employees');
    return employee;
  });
}

/** For `doubt`: the answer has to show the right person with the right date */
const unlessTerminated = (id: Id, terminatedOn: string) => (answer: unknown) => {
  const employee = answer as Employee | null | undefined;
  const shown =
    String(employee?.id) === String(id) && employee?.terminated_on?.slice(0, 10) === terminatedOn;
  return (
    !shown &&
    `Factorial accepted the request but its answer does not show employee ${id} with the termination date ${terminatedOn}. ` +
      'Read the employee with get before trying again.'
  );
};

/**
 * Terminate an employee with the documented request.
 *
 * The documented update has no `terminated_on`, and a field Factorial does not
 * know is ignored without an error. So the outcome is read from the answer:
 * the right person with the right date, or an error.
 */
export async function terminateEmployee(
  id: Id,
  terminatedOn: string,
  reason?: string
): Promise<Employee> {
  validateId(id, 'employee');

  return auditedOperation(
    AuditAction.TERMINATE,
    'employee',
    id,
    async () => {
      try {
        return await postAction<Employee>(
          ENDPOINTS.terminateEmployee,
          {
            id: String(id),
            terminated_on: terminatedOn,
            ...(reason ? { termination_reason: reason } : {}),
          },
          { doubt: unlessTerminated(id, terminatedOn) }
        );
      } finally {
        // A last day can end the contract too
        cache.invalidatePrefix('contracts');
        cache.invalidate(`employee:${id}`);
        cache.invalidatePrefix('employees');
      }
    },
    { terminated_on: { to: terminatedOn }, reason: { to: reason } }
  );
}
