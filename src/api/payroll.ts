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
import { validateId, type Id } from '../utils.js';
import { fetchFilteredList, readFiltered, withField } from './filtered-list.js';
import { ENDPOINTS, endpointWithId } from '../endpoints.js';

/**
 * List payroll supplements for an employee
 */
export async function listPayrollSupplements(
  employeeId?: Id,
  options?: PaginationInput & { starts_on?: string; ends_on?: string }
): Promise<PaginatedResponse<PayrollSupplement> & { undated: number }> {
  const { starts_on: from, ends_on: to } = options ?? {};
  const theirs = await readFiltered<PayrollSupplement>(ENDPOINTS.payrollSupplements, [
    {
      resource: 'employee',
      id: employeeId,
      param: 'employee_ids',
      takes: 'many',
      field: 'employee_id',
    },
  ]);
  const page = buildPaginationParams(options);
  if (from === undefined && to === undefined) {
    return { ...sliceForPagination(theirs, page), undated: 0 };
  }
  // The reference does not say which day its `from` and `to` compare, so they are not sent
  const dated = withField(theirs, 'effective_on').filter(one => one.effective_on);
  const found = dated.filter(one => {
    const day = (one.effective_on ?? '').slice(0, 10);
    return (from === undefined || day >= from) && (to === undefined || day <= to);
  });
  return { ...sliceForPagination(found, page), undated: theirs.length - dated.length };
}

/**
 * Get a specific payroll supplement by ID
 */
export async function getPayrollSupplement(id: Id): Promise<PayrollSupplement> {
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
  employeeId?: Id,
  options?: PaginationInput,
  country?: TaxIdentifier['country']
): Promise<PaginatedResponse<TaxIdentifier>> {
  if (employeeId !== undefined) validateId(employeeId, 'employee');
  const lists = await Promise.all(
    (country ? [country] : TAX_ID_COUNTRIES).map(async code => {
      const records = await fetchList<TaxIdentifier>(ENDPOINTS.taxIdentifiers, {
        // `employees_ids` is how the reference spells it for this list.
        params: {
          country: code,
          employees_ids: employeeId === undefined ? undefined : [employeeId],
        },
      });
      // With a filter that is ignored, each country would give the records of all
      const known: readonly unknown[] = TAX_ID_COUNTRIES;
      const countryOf = (i: TaxIdentifier) => i.country?.toLowerCase();
      const other = withField(records, 'country').filter(i => !known.includes(countryOf(i)));
      if (other.length > 0) {
        throw new Error(
          `Factorial sent ${other.length} tax identifier(s) for ${code} with no country or one that is not ` +
            `${TAX_ID_COUNTRIES.join(', ')}, so what belongs in this answer is not known.`
        );
      }
      return records.filter(i => countryOf(i) === code);
    })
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
export async function getTaxIdentifier(id: Id): Promise<TaxIdentifier> {
  validateId(id, 'tax identifier');
  return fetchOne<TaxIdentifier>(endpointWithId(ENDPOINTS.taxIdentifiers, id));
}

/**
 * List family situations
 */
export async function listFamilySituations(
  employeeId?: Id,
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
export async function getFamilySituation(id: Id): Promise<FamilySituation> {
  validateId(id, 'family situation');
  return fetchOne<FamilySituation>(endpointWithId(ENDPOINTS.familySituations, id));
}
