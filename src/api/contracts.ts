/**
 * Contract API endpoints
 */

import { withField } from './filtered-list.js';
import { fetchList } from '../http-client.js';
import { cached, CACHE_TTL } from '../cache.js';
import {
  buildPaginationParams,
  sliceForPagination,
  type PaginatedResponse,
  type PaginationInput,
} from '../pagination.js';
import type { Employee, Contract } from '../schemas.js';
import { dayIn, isCalendarDate, validateId, type Id } from '../utils.js';
import { ENDPOINTS } from '../endpoints.js';
import { localToday } from './attendance.js';
import { getEmployee, listAllEmployees } from './employees.js';
import { listJobLevels, listJobRoles, listJobTreeNodes } from './job-catalog.js';

/**
 * List contracts, optionally filtered by employee ID
 */
export async function listContracts(
  employeeId?: Id,
  options?: PaginationInput
): Promise<PaginatedResponse<Contract>> {
  if (employeeId !== undefined) {
    validateId(employeeId, 'employee');
  }

  const params = buildPaginationParams(options);

  // Note: The API doesn't reliably filter by employee_id query param,
  // so we fetch all contracts and filter client-side
  const allContracts = await listAllContracts();

  const filtered =
    employeeId !== undefined
      ? withField(allContracts, 'employee_id').filter(
          c => String(c.employee_id) === String(employeeId)
        )
      : allContracts;

  return sliceForPagination(filtered, params);
}

type ContractName = Pick<Contract, 'id' | 'effective_on' | 'ends_on'>;

/** A contract that ends in the days asked for */
export interface EndingContract {
  contract: Contract;
  /** A later contract of the same person that took effect by that day */
  replaced_by?: ContractName;
  /** The contract of the same person that is in force on the day after */
  followed_by?: ContractName;
}

/**
 * The contracts whose last day is in these days, the first to end first, and
 * whether another contract of the same person took its place by then or after it.
 */
export async function listContractsEnding(
  { from, to, employeeId }: { from?: string; to?: string; employeeId?: Id },
  options?: PaginationInput
): Promise<PaginatedResponse<EndingContract>> {
  if (employeeId !== undefined) validateId(employeeId, 'employee');
  const contracts = withDates(withField(await listAllContracts(), 'employee_id'));
  const ending = contracts
    .map(contract => ({ contract, end: (contract.ends_on ?? '').slice(0, 10) }))
    .filter(
      ({ contract, end }) =>
        end !== '' &&
        (from === undefined || end >= from) &&
        (to === undefined || end <= to) &&
        (employeeId === undefined || String(contract.employee_id) === String(employeeId))
    )
    .sort((a, b) => a.end.localeCompare(b.end));
  const page = sliceForPagination(ending, buildPaginationParams(options));
  return {
    ...page,
    data: page.data.map(({ contract, end }) => {
      if (!isCalendarDate(end)) return { contract };
      const after = new Date(`${end}T00:00:00Z`);
      after.setUTCDate(after.getUTCDate() + 1);
      const others = contracts
        .filter(
          c =>
            String(c.employee_id) === String(contract.employee_id) &&
            String(c.id) !== String(contract.id)
        )
        .map(c => ({
          ...c,
          effective_on: c.effective_on?.slice(0, 10) ?? null,
          ends_on: c.ends_on?.slice(0, 10),
        }));
      const start = contract.effective_on?.slice(0, 10) ?? null;
      const name = ({ id, effective_on, ends_on }: ContractName) => ({
        id,
        effective_on,
        ends_on: ends_on ?? null,
      });
      const later = others
        .filter(c => has(start) && has(c.effective_on) && c.effective_on > start)
        .filter(c => (c.effective_on ?? '') <= end)
        .sort(
          (a, b) =>
            (a.effective_on ?? '').localeCompare(b.effective_on ?? '') ||
            // Of two from the same day, the one that ends last, or not at all
            (a.ends_on || '9999').localeCompare(b.ends_on || '9999')
        )
        .at(-1);
      const own = { ...contract, effective_on: start, ends_on: end };
      const byDate = [...others, own].sort((a, b) =>
        (a.effective_on ?? '').localeCompare(b.effective_on ?? '')
      );
      const next = contractsInForce(byDate, after.toISOString().slice(0, 10)).at(-1);
      return {
        contract,
        ...(later && { replaced_by: name(later) }),
        ...(next && { followed_by: name(next) }),
      };
    }),
  };
}

/** The contracts of one employee; an error when no contract says whose it is */
const contractsOf = async (employeeId: Id): Promise<Contract[]> =>
  withDates(withField(await listAllContracts(), 'employee_id')).filter(
    c => String(c.employee_id) === String(employeeId)
  );

const listAllContracts = (): Promise<Contract[]> =>
  cached('contracts:all', () => fetchList<Contract>(ENDPOINTS.contracts), CACHE_TTL.contracts);

/** The contracts, when their dates can tell which one is in force */
const withDates = (contracts: Contract[]): Contract[] =>
  withField(withField(contracts, 'effective_on'), 'ends_on');

const has = (date: string | null | undefined): date is string => Boolean(date);

/** Where a contract stands on a day; a date it does not give is no reason to rule it out */
export type ContractState = 'in force' | 'not started' | 'ended';

export function contractState(contract: Contract, today = localToday()): ContractState {
  if (has(contract.effective_on) && contract.effective_on > today) return 'not started';
  return has(contract.ends_on) && contract.ends_on < today ? 'ended' : 'in force';
}

/**
 * The contracts of one employee that can be the one in force on a day: the last to
 * take effect, any other of the same day, and any that gives no day. More than
 * one means the records do not settle it.
 */
function contractsInForce(contracts: Contract[], today = localToday()): Contract[] {
  const started = contracts.filter(c => contractState(c, today) !== 'not started');
  const latest = started.reduce(
    (day, c) => (has(c.effective_on) && c.effective_on > day ? c.effective_on : day),
    ''
  );
  return started.filter(
    c =>
      (!has(c.effective_on) || c.effective_on === latest) && contractState(c, today) === 'in force'
  );
}

const byStart = (a: Contract, b: Contract): number =>
  (a.effective_on ?? '').localeCompare(b.effective_on ?? '');

/**
 * Get the contract in force for an employee. When there is none, the first to
 * start, or else the last that ended: see `contractState`.
 */
export async function getLatestContract(employeeId: Id): Promise<Contract | null> {
  validateId(employeeId, 'employee');
  const own = await contractsOf(employeeId);
  const byDate = own.sort(byStart);
  return (
    contractsInForce(byDate).at(-1) ??
    byDate.find(c => contractState(c) === 'not started') ??
    byDate.at(-1) ??
    null
  );
}

/**
 * Employee with their contract in force
 */
export interface EmployeeWithContract {
  employee: Employee;
  contract: Contract | null;
  /** How many contracts could be the one in force, only when the records do not settle it */
  contracts_in_force?: number;
}

/** What a record says of whether somebody still works there */
type Employment = Partial<Pick<Employee, 'active' | 'terminated_on'>>;

/**
 * Whether somebody's last day at the company is past, or 'not active' when
 * Factorial gives no last day of somebody who is not active. A last day that is no
 * date cannot be compared, and counts as none.
 */
export function hasLeft(employee: Employment, today = localToday()): boolean | 'not active' {
  const last = dayIn(employee.terminated_on);
  if (last) return last < today;
  return employee.active === false && 'not active';
}

/**
 * Whether somebody's last day is past though Factorial does not say that they are
 * not active: it can go on calling somebody active after it
 */
export const leftUnsaid = (person: Employment | null | undefined): boolean =>
  person != null && person.active !== false && hasLeft(person) === true;

/** What a sentence says of somebody who is not active or has left, else empty */
export function goneWords(person: Employment | null | undefined): string {
  if (person?.active === false) return 'is not active';
  return person && leftUnsaid(person) ? `left the company on ${dayIn(person.terminated_on)}` : '';
}

/**
 * How many contracts of an employee could be the one in force: more than one
 * when two start on the same day, or one gives no day.
 */
export async function countContractsInForce(employeeId: Id): Promise<number> {
  validateId(employeeId, 'employee');
  const own = await contractsOf(employeeId);
  return contractsInForce(own).length;
}

/**
 * Get an employee with their contract in force
 * Combines employee data with compensation/job role info from their contract
 */
export async function getEmployeeWithContract(employeeId: Id): Promise<EmployeeWithContract> {
  validateId(employeeId, 'employee');

  // Fetch employee and contract in parallel
  const [employee, contract] = await Promise.all([
    getEmployee(employeeId),
    getLatestContract(employeeId),
  ]);

  return { employee, contract };
}

/**
 * People found by their contract, and how many could not be placed
 */
export interface EmployeesByJob extends PaginatedResponse<EmployeeWithContract> {
  /** Present employees whose contracts neither match nor rule the job out */
  undetermined: number;
  /** People left out because they are not active, though they have no last day */
  notActive: number;
  /** What Factorial did not send of anybody, and without which somebody who has left can be here */
  unsent: Array<'terminated_on' | 'active'>;
}

/** Whether a contract matches, or undefined when it does not say */
type ContractTest = (contract: Contract) => boolean | undefined;

/** The present employees whose contract in force passes a test */
async function listEmployeesWhere(
  test: ContractTest,
  options?: PaginationInput
): Promise<EmployeesByJob> {
  const params = buildPaginationParams(options);
  const [contracts, employees] = await Promise.all([listAllContracts(), listAllEmployees()]);
  const today = localToday();
  const byEmployee = new Map<string, Contract[]>();
  for (const contract of withDates(withField(contracts, 'employee_id'))) {
    const id = String(contract.employee_id);
    byEmployee.set(id, [...(byEmployee.get(id) ?? []), contract]);
  }

  const results: EmployeeWithContract[] = [];
  let undetermined = 0;
  let notActive = 0;
  for (const employee of withField(employees, 'terminated_on', 'active')) {
    const left = hasLeft(employee, today);
    if (left === 'not active') notActive += 1;
    if (left) continue;
    const inForce = contractsInForce(byEmployee.get(String(employee.id)) ?? []).sort(byStart);
    const answers = new Set(inForce.map(test));
    const [answer] = answers;
    if (answers.size !== 1 || answer === undefined) undetermined += 1;
    else if (answer) {
      // The same one as for getLatestContract
      const contract = inForce.at(-1) ?? null;
      const several = inForce.length > 1 && { contracts_in_force: inForce.length };
      results.push({ employee, contract, ...several });
    }
  }
  const unsent = (['terminated_on', 'active'] as const).filter(
    field => employees.length > 0 && employees.every(employee => employee[field] === undefined)
  );
  return { ...sliceForPagination(results, params), undetermined, notActive, unsent };
}

const sameName = (a: string, b: string): boolean =>
  a.normalize('NFC').trim().toLowerCase() === b.normalize('NFC').trim().toLowerCase();

/**
 * List the employees whose contract in force has a job role
 *
 * A contract names no role. An older one names a level, which belongs to a
 * role; a newer one names a level node of the job catalog tree, whose parent is
 * a role node. A role node carries no role id, only the role's name.
 */
export async function listEmployeesByJobRole(
  jobRoleId: Id,
  options?: PaginationInput
): Promise<EmployeesByJob> {
  validateId(jobRoleId, 'job role');

  const [roles, levels, levelNodes, roleNodes] = await Promise.all([
    listJobRoles(),
    listJobLevels(),
    listJobTreeNodes('level'),
    listJobTreeNodes('role'),
  ]);
  const role = roles.find(r => String(r.id) === String(jobRoleId));
  if (!role) throw new Error(`There is no job role ${jobRoleId}. list_roles gives the ids.`);

  // A level without its role says nothing about the role, as one that is not there
  const roleOfLevel = new Map(
    levels.filter(l => l.role_id != null).map(l => [String(l.id), String(l.role_id)])
  );
  const roleNodeOfLevelNode = new Map(levelNodes.map(n => [n.uuid, n.ancestor_uuid]));
  const roleNodeName = new Map(roleNodes.map(n => [n.uuid, n.name]));

  return listEmployeesWhere(contract => {
    const roleId = roleOfLevel.get(String(contract.job_catalog_level_id));
    if (roleId !== undefined) return roleId === String(role.id);
    const name = roleNodeName.get(
      roleNodeOfLevelNode.get(contract.job_catalog_tree_node_uuid ?? '') ?? ''
    );
    // A node of a name no role has says nothing about this role: it may be the
    // same one, renamed in the tree only.
    const named = roles.filter(r => name && sameName(r.name, name));
    if (named.length !== 1)
      return named.some(r => r.id === role.id) || !named.length ? undefined : false;
    return named[0].id === role.id;
  }, options);
}

/**
 * List the employees whose contract in force has a job level
 *
 * A contract that names only a node of the job catalog tree cannot be matched:
 * the nodes carry neither the ids nor, reliably, the names of the levels.
 */
export async function listEmployeesByJobLevel(
  jobLevelId: Id,
  options?: PaginationInput
): Promise<EmployeesByJob> {
  validateId(jobLevelId, 'job level');

  const levels = await listJobLevels();
  if (!levels.some(l => String(l.id) === String(jobLevelId))) {
    throw new Error(`There is no job level ${jobLevelId}. list_levels gives the ids.`);
  }
  return listEmployeesWhere(
    contract =>
      contract.job_catalog_level_id == null
        ? undefined
        : String(contract.job_catalog_level_id) === String(jobLevelId),
    options
  );
}
