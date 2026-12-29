/**
 * Lists that can be narrowed to one employee, posting, training or project
 */

import { fetchList } from '../http-client.js';
import {
  buildPaginationParams,
  sliceForPagination,
  type PaginatedResponse,
  type PaginationInput,
} from '../pagination.js';
import { validateId } from '../utils.js';

interface ListFilter<T> {
  /** What the id identifies, for the message when it is not valid */
  resource: string;
  /** The id asked for; undefined lists everything */
  id: number | undefined;
  /** The query parameter the reference documents for it */
  param: string;
  /** Whether that parameter takes one id or an array of them */
  takes: 'one' | 'many';
  /** The field of each record that holds the id */
  field: keyof T & string;
}

/**
 * Read every page of a list, keep the records the filter asks for, and return
 * the page asked for.
 *
 * Factorial answers a filter it does not know with every record and no error,
 * so the filter is sent to keep the answer small and applied again here to keep
 * it true: a record of somebody else must never be shown as this person's.
 */
export async function fetchFilteredList<T>(
  endpoint: string,
  filter: ListFilter<T>,
  options?: PaginationInput
): Promise<PaginatedResponse<T>> {
  const { id, param, takes, field, resource } = filter;
  const page = buildPaginationParams(options);
  if (id === undefined) {
    return sliceForPagination(await fetchList<T>(endpoint), page);
  }

  validateId(id, resource);
  const records = await fetchList<T>(endpoint, {
    params: { [param]: takes === 'many' ? [id] : id },
  });
  return sliceForPagination(
    records.filter(record => String(record[field]) === String(id)),
    page
  );
}
