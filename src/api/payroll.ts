/**
 * Payroll API endpoints (Read-only)
 */

import { fetchList, fetchOne } from '../http-client.js';
import {
  buildPaginationParams,
  sliceForPagination,
  type PaginatedResponse,
  type PaginationInput,
} from '../pagination.js';
import type { PayrollSupplement, TaxIdentifier, FamilySituation } from '../schemas.js';
import { validateId } from '../utils.js';
import { fetchFilteredList, withField } from './filtered-list.js';
import { ENDPOINTS, endpointWithId } from '../endpoints.js';

/**
 * List payroll supplements for an employee
 */
export async function listPayrollSupplements(
  employeeId?: number,
  options?: PaginationInput
): Promise<PaginatedResponse<PayrollSupplement>> {
  return fetchFilteredList<PayrollSupplement>(
    ENDPOINTS.payrollSupplements,
    [
      {
        resource: 'employee',
        id: employeeId,
        param: 'employee_ids',
        takes: 'many',
        field: 'employee_id',
      },
    ],
    options
  );
}

/**
 * Get a specific payroll supplement by ID
 */
export async function getPayrollSupplement(id: number): Promise<PayrollSupplement> {
  validateId(id, 'supplement');
  return fetchOne<PayrollSupplement>(endpointWithId(ENDPOINTS.payrollSupplements, id));
}

const TAX_ID_COUNTRIES = ['pt', 'de', 'it'] as const;

/**
 * List tax identifiers
 *
 * Factorial refuses this list without a country, so without one every country
 * it accepts is read. A country that cannot be read fails the whole answer,
 * because the rest of it would look complete.
 */
export async function listTaxIdentifiers(
  employeeId?: number,
  options?: PaginationInput,
  country?: TaxIdentifier['country']
): Promise<PaginatedResponse<TaxIdentifier>> {
  if (employeeId !== undefined) validateId(employeeId, 'employee');
  const lists = await Promise.all(
    (country ? [country] : TAX_ID_COUNTRIES).map(code =>
      fetchList<TaxIdentifier>(ENDPOINTS.taxIdentifiers, {
        // `employees_ids` is how the reference spells it for this list.
        params: {
          country: code,
          employees_ids: employeeId === undefined ? undefined : [employeeId],
        },
      })
    )
  );
  const all = lists.flat();
  const identifiers =
    employeeId === undefined
      ? all
      : withField(all, 'employee_id').filter(i => String(i.employee_id) === String(employeeId));
  return sliceForPagination(identifiers, buildPaginationParams(options));
}

/**
 * Get a specific tax identifier by ID
 */
export async function getTaxIdentifier(id: number): Promise<TaxIdentifier> {
  validateId(id, 'tax identifier');
  return fetchOne<TaxIdentifier>(endpointWithId(ENDPOINTS.taxIdentifiers, id));
}

/**
 * List family situations
 */
export async function listFamilySituations(
  employeeId?: number,
  options?: PaginationInput
): Promise<PaginatedResponse<FamilySituation>> {
  return fetchFilteredList<FamilySituation>(
    ENDPOINTS.familySituations,
    [
      {
        resource: 'employee',
        id: employeeId,
        param: 'employee_ids',
        takes: 'many',
        field: 'employee_id',
      },
    ],
    options
  );
}

/**
 * Get a specific family situation by ID
 */
export async function getFamilySituation(id: number): Promise<FamilySituation> {
  validateId(id, 'family situation');
  return fetchOne<FamilySituation>(endpointWithId(ENDPOINTS.familySituations, id));
}
