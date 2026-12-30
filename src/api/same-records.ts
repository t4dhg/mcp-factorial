/**
 * Records that are already there, for a creation that may be a repeated one
 */

import { ENDPOINTS } from '../endpoints.js';
import { fetchList, type QueryParamValue, type RequestOptions } from '../http-client.js';
import { sameText, type Id } from '../utils.js';
import { withField } from './filtered-list.js';
import { getTaskNames, type NamedTask } from './projects.js';
import type { ProjectTask } from '../schemas.js';

/** How many names are read at once */
const NAMES = 100;

interface Kind {
  endpoint: string;
  /** Compared as text: capitals and spaces at the ends or in a row do not count */
  text?: string;
  /** Compared by its day: a session with the same name on another day is another one */
  day?: string;
  /** Compared as IDs; the query parameter that narrows the list to one, where there is one */
  ids?: Record<string, { param: string; takes: 'one' | 'many' }>;
  /** Shown with the record */
  shown?: string;
}

const many = (param: string) => ({ param, takes: 'many' }) as const;

/** What makes two records of a kind look like one that was sent twice */
const KINDS = {
  team: { endpoint: ENDPOINTS.teams, text: 'name' },
  location: { endpoint: ENDPOINTS.locations, text: 'name' },
  'work area': {
    endpoint: ENDPOINTS.workAreas,
    text: 'name',
    ids: { location_id: many('location_ids') },
  },
  project: { endpoint: ENDPOINTS.projects, text: 'name' },
  training: { endpoint: ENDPOINTS.trainings, text: 'name' },
  session: {
    endpoint: ENDPOINTS.trainingSessions,
    text: 'name',
    day: 'starts_at',
    ids: { training_id: many('training_ids') },
  },
  'job posting': { endpoint: ENDPOINTS.jobPostings, text: 'title' },
  // The emails[] filter is not sent: whether Factorial compares capitals is not known
  candidate: { endpoint: ENDPOINTS.candidates, text: 'email', shown: 'full_name' },
  'project worker': {
    endpoint: ENDPOINTS.projectWorkers,
    ids: { project_id: many('project_ids'), employee_id: many('employee_ids') },
  },
  application: {
    endpoint: ENDPOINTS.applications,
    ids: {
      ats_job_posting_id: { param: 'ats_job_posting_id', takes: 'one' },
      ats_candidate_id: many('ats_candidate_ids'),
    },
  },
  'time record': {
    endpoint: ENDPOINTS.timeRecords,
    ids: {
      project_worker_id: many('project_worker_ids'),
      attendance_shift_id: many('attendance_shift_ids'),
    },
    day: 'date',
  },
} satisfies Record<string, Kind>;

export type RecordKind = keyof typeof KINDS;

export interface SameRecord {
  id: string;
  /** Its name, title or person; empty for a record that has only IDs */
  name: string;
  /** What Factorial says of its state, unless it is active; empty when nothing */
  state: string;
  /** Set when Factorial says of a project worker that they are on the project now */
  assigned?: true;
}

/**
 * The days that a value can mean: the one it is written with and, for a moment
 * with an offset, the one it has on the clock of this server. Midnight here can
 * be written as the evening before in UTC.
 */
function daysOf(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  const written = value.slice(0, 10);
  const moment = new Date(value);
  if (!/T.*(Z|[+-]\d{2}:?\d{2})$/i.test(value) || Number.isNaN(moment.getTime())) return [written];
  const here = new Date(moment.getTime() - moment.getTimezoneOffset() * 60_000);
  return [written, here.toISOString().slice(0, 10)];
}

const sameDay = (one: unknown, wanted: unknown): boolean =>
  daysOf(one).some(day => daysOf(wanted).includes(day));

function stateOf(record: Record<string, unknown>): string {
  if (record.archived_at) return 'archived';
  if (record.assigned === false) return 'not assigned now';
  return typeof record.status === 'string' && record.status !== 'active' ? record.status : '';
}

/**
 * The records of a kind that have the same text and the same IDs as a new one.
 * Read from Factorial, not from the cache: it may have been made a moment ago.
 */
export async function listSameRecords(
  kind: RecordKind,
  wanted: Record<string, unknown>,
  options?: RequestOptions
): Promise<SameRecord[]> {
  const { endpoint, text, shown = text, ...compared }: Kind = KINDS[kind];
  // What the new one does not say cannot tell it apart: a time record can have no shift
  const ids = Object.fromEntries(
    Object.entries(compared.ids ?? {}).filter(([field]) => wanted[field] != null)
  );
  const day = compared.day && wanted[compared.day] ? compared.day : undefined;
  const params: Record<string, QueryParamValue> = {};
  for (const [field, { param, takes }] of Object.entries(ids)) {
    const id = String(wanted[field]);
    params[param] = takes === 'many' ? [id] : id;
  }
  const records = await fetchList<Record<string, unknown>>(endpoint, { ...options, params });
  const fields = [...Object.keys(ids), ...(text ? [text] : []), ...(day ? [day] : [])];
  // A field that no record has would make every comparison say "none"
  fields.forEach(field => withField(records, field));
  return records
    .filter(
      record =>
        Object.keys(ids).every(field => String(record[field]) === String(wanted[field])) &&
        (!day || sameDay(record[day], wanted[day])) &&
        (!text ||
          (sameText(wanted[text]) !== '' && sameText(record[text]) === sameText(wanted[text])))
    )
    .map(record => ({
      id: String(record.id),
      name: shown && typeof record[shown] === 'string' ? record[shown] : '',
      state: stateOf(record),
      ...(record.assigned === true && { assigned: true as const }),
    }));
}

/** After this no further page of names is asked for */
const NAMES_LIMIT_MS = 4_000;

/**
 * The tasks of a project that have this name. A project task holds only IDs, so
 * the names are read from the tasks that they point to, one page after another
 * and none after the first that fails: the new task waits for this.
 */
export async function listSameTasks(
  { project_id, name }: { project_id: Id; name: string },
  options?: RequestOptions
): Promise<{
  same: SameRecord[];
  /** Whether each name was read: another one with this name may be among the others */
  complete: boolean;
}> {
  const until = Date.now() + NAMES_LIMIT_MS;
  const params = { project_ids: [project_id] };
  const all = await fetchList<ProjectTask>(ENDPOINTS.projectTasks, { ...options, params });
  withField(all, 'project_id');
  // One that points to no task has no name at all
  const tasks = all.filter(
    task => String(task.project_id) === String(project_id) && task.task_id != null
  );
  const same: SameRecord[] = [];
  for (let start = 0; start < tasks.length; start += NAMES) {
    const page = tasks.slice(start, start + NAMES);
    const names =
      Date.now() < until ? await getTaskNames(page, options) : new Map<string, NamedTask>();
    for (const { id, task_id } of page) {
      const found = names.get(String(task_id));
      if (found?.name && sameText(found.name) === sameText(name)) {
        const state = !found.status || found.status === 'todo' ? '' : `shown as ${found.status}`;
        same.push({ id: String(id), name: found.name, state });
      }
    }
    if (page.some(({ task_id }) => !names.get(String(task_id))?.name))
      return { same, complete: false };
  }
  return { same, complete: true };
}
