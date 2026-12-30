/**
 * What records are called, for an answer that would otherwise hold only IDs
 */

import { ENDPOINTS } from '../endpoints.js';
import { fetchPage } from '../http-client.js';
import type { Employee } from '../schemas.js';
import { inTime, plainLine } from '../utils.js';
import { listAllEmployees } from './employees.js';

/** How long an answer waits for names, which it can do without */
const NAMES_WAIT_MS = 5_000;

/** Records that Factorial gives by their IDs, a page at a time, and the field that names them */
const NAMED = {
  candidate: { endpoint: ENDPOINTS.candidates, field: 'full_name' },
  'application phase': { endpoint: ENDPOINTS.applicationPhases, field: 'name' },
  training: { endpoint: ENDPOINTS.trainings, field: 'name' },
  'job posting': { endpoint: ENDPOINTS.jobPostings, field: 'title' },
} as const;

/**
 * What these records are called, by ID; for the IDs of one page, 100 at most.
 * One that cannot be read is not in the answer.
 */
export async function getNames(
  kind: keyof typeof NAMED,
  wanted: unknown[]
): Promise<Map<string, string>> {
  const ids = [...new Set(wanted.filter(id => id != null).map(String))];
  if (ids.length === 0) return new Map();
  const { endpoint, field } = NAMED[kind];
  const { data } = await inTime(
    fetchPage<Record<string, unknown> | null>(endpoint, { params: { ids, page: 1, limit: 100 } }),
    NAMES_WAIT_MS
  ).catch(() => ({ data: [] }));
  // Not checked by a schema: a record in another shape must not stop the answer
  return new Map(
    data.flatMap((record): Array<[string, string]> => {
      const [id, name] = [String(record?.id), record?.[field]];
      return typeof name === 'string' && name.trim() !== '' && ids.includes(id)
        ? [[id, plainLine(name)]]
        : [];
    })
  );
}

/** Everybody by ID; nobody when the employees cannot be read in time */
export async function getPeople(): Promise<Map<string, Employee>> {
  const everybody = await inTime(listAllEmployees(), NAMES_WAIT_MS).catch(() => []);
  return new Map(everybody.filter(Boolean).map(person => [String(person.id), person]));
}
