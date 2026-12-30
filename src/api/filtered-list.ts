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
import { validateId, type Id } from '../utils.js';

/**
 * The records, when a filter can be applied to them by this field. Factorial
 * sends a field without a value as null, so when no record has the field at all
 * it was renamed or removed. Every record would then fail the filter, and
 * "Found 0" would be read as "there is none".
 */
export function withField<T extends object>(records: T[], ...anyOf: Array<keyof T & string>): T[] {
  if (records.length > 0 && !records.some(r => anyOf.some(field => r[field] !== undefined))) {
    throw new Error(
      `Factorial sent ${records.length} record(s) without ${anyOf.join(' or ')}, which this answer needs, ` +
        'so what belongs in it is not known. Factorial may have renamed the field.'
    );
  }
  return records;
}

/** Records with a status that this server has no name for, so that a filter cannot find them */
export interface OtherStatus {
  /** How many of those looked at have such a status, or none */
  otherStatus: number;
  /** Which ones, as they came */
  otherStatuses: string[];
}

const statusText = (status: unknown): string =>
  typeof status === 'string' ? status : status == null ? 'no status' : JSON.stringify(status);

/**
 * The records with this status, and what the others say when it is a status
 * outside `known`. When Factorial renames one, "Found 0" would be read as
 * "there is none".
 */
export function withStatus<T extends { status?: string | null }>(
  records: T[],
  status: string,
  known: readonly string[]
): { found: T[] } & OtherStatus {
  const others = withField(records, 'status').filter(
    record => record.status !== status && !known.includes(String(record.status))
  );
  return {
    found: records.filter(record => record.status === status),
    otherStatus: others.length,
    otherStatuses: [...new Set(others.map(({ status }) => statusText(status)))],
  };
}

export const NO_OTHER: OtherStatus = { otherStatus: 0, otherStatuses: [] };

export interface ListFilter<T> {
  /** What the id identifies, for the message when it is not valid */
  resource: string;
  /** The id asked for; undefined lists everything */
  id: Id | undefined;
  /** The query parameter the reference documents for it */
  param: string;
  /** Whether that parameter takes one id or an array of them */
  takes: 'one' | 'many';
  /** The field of each record that holds the id */
  field: keyof T & string;
}

/**
 * Read every page of a list and keep the records that every filter asks for.
 *
 * Factorial answers a filter it does not know with every record and no error,
 * so the filter is sent to keep the answer small and applied again here to keep
 * it true: a record of somebody else must never be shown as this person's.
 */
export async function readFiltered<T extends object>(
  endpoint: string,
  filters: ListFilter<T>[]
): Promise<T[]> {
  const given = filters.filter(filter => filter.id !== undefined);
  given.forEach(({ id, resource }) => validateId(id, resource));
  const params = Object.fromEntries(
    given.map(({ id, param, takes }) => [param, takes === 'many' ? [id as number] : id])
  );
  const records = await fetchList<T>(endpoint, given.length > 0 ? { params } : undefined);
  given.forEach(({ field }) => withField(records, field));
  return records.filter(record =>
    given.every(({ id, field }) => String(record[field]) === String(id))
  );
}

/**
 * The records of the employees asked for; every record when nobody was named.
 * Factorial applies the filter. It is applied again because one it stopped
 * knowing would be ignored without an error, and the hours or the leave of
 * somebody else would be read as this person's.
 */
export function ofEmployees<T extends { employee_id: string }>(
  records: T[],
  ids?: ReadonlyArray<number | string>
): T[] {
  if (!ids || ids.length === 0) return records;
  const wanted = new Set(ids.map(String));
  return records.filter(record => wanted.has(record.employee_id));
}

/** The page asked for of what readFiltered gives */
export async function fetchFilteredList<T extends object>(
  endpoint: string,
  filters: ListFilter<T>[],
  options?: PaginationInput
): Promise<PaginatedResponse<T>> {
  return sliceForPagination(await readFiltered(endpoint, filters), buildPaginationParams(options));
}
