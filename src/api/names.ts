/**
 * What records are called, for an answer that would otherwise hold only IDs
 */

import { ENDPOINTS, endpointWithId } from '../endpoints.js';
import { NotFoundError, ValidationError } from '../errors.js';
import { fetchList, fetchOne, fetchPage } from '../http-client.js';
import type { Employee } from '../schemas.js';
import { inTime, plainLine, type Id } from '../utils.js';
import { listAllEmployees } from './employees.js';
import { withField } from './filtered-list.js';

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

/**
 * Said under a list that has nothing of somebody: an ID that nobody has reads as
 * "this person has none". Nothing when all are employees, or that cannot be read.
 */
export async function getUnknownIdNote(...ids: Array<Id | null | undefined>): Promise<string> {
  const asked = [...new Set(ids.filter(id => id != null).map(String))];
  const people = asked.length > 0 ? await getPeople() : new Map<string, Employee>();
  const unknown = people.size > 0 ? asked.filter(id => !people.has(id)) : [];
  if (unknown.length === 0) return '';
  // The author of a document and the assignee of a task are given by another number
  const access = unknown.flatMap(id => {
    const person = [...people.values()].find(({ access_id }) => String(access_id) === id);
    return person
      ? [` ${id} is an access_id: the employee ID of that person is ${person.id}.`]
      : [];
  });
  return `\n\nNot in the list of employees, so check the ID: ${unknown.join(', ')}.${access.join('')}`;
}

/** Records that a list is narrowed to by their ID */
const NARROWED_TO = {
  project: ENDPOINTS.projects,
  'project worker': ENDPOINTS.projectWorkers,
  training: ENDPOINTS.trainings,
  'job posting': ENDPOINTS.jobPostings,
  candidate: ENDPOINTS.candidates,
  location: ENDPOINTS.locations,
  'leave type': ENDPOINTS.leaveTypes,
} as const;

/** Kinds for which Factorial answers 400, and not 404, when there is no such record */
const ANSWERS_400: string[] = [ENDPOINTS.locations, ENDPOINTS.candidates, ENDPOINTS.leaveTypes];

/**
 * Whether no record has an ID. The whole list is read, and an ID that it lacks is
 * asked for alone, because a list can leave records out, such as archived ones.
 */
async function hasNone(endpoint: string, id: Id): Promise<boolean> {
  // A number above 2^53 was rounded on its way here: it may be the ID of another one
  if (typeof id === 'number' && !Number.isSafeInteger(id)) return false;
  const all = withField(await fetchList<{ id: Id }>(endpoint), 'id');
  if (all.some(one => String(one.id) === String(id))) return false;
  return fetchOne(endpointWithId(endpoint, id)).then(
    () => false,
    error =>
      error instanceof NotFoundError ||
      (error instanceof ValidationError && ANSWERS_400.includes(endpoint))
  );
}

/**
 * Said under a list that has nothing of a record: an ID that no record has reads
 * as "this one has none". Nothing when it cannot be read in time.
 */
export async function getUnknownRecordNote({
  employee,
  ...wanted
}: Partial<Record<keyof typeof NARROWED_TO | 'employee', Id | undefined>>): Promise<string> {
  const [people, ...notes] = await Promise.all([
    getUnknownIdNote(employee),
    ...Object.entries(NARROWED_TO).map(async ([kind, endpoint]) => {
      const id = wanted[kind as keyof typeof NARROWED_TO];
      if (id === undefined) return '';
      const none = await inTime(hasNone(endpoint, id), NAMES_WAIT_MS).catch(() => false);
      return none ? ` There is no ${kind} with the ID ${id}, so check it.` : '';
    }),
  ]);
  const said = notes.join('').trim();
  return people + (said && `\n\n${said}`);
}
