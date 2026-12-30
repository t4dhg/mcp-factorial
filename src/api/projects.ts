/**
 * Project Management API endpoints: Projects, Tasks, Workers, Time Records
 */

import {
  fetchList,
  fetchPage,
  fetchOne,
  postOne,
  patchOne,
  postAction,
  deleteOne,
  unlessOther,
  unlessRemoved,
  listsRecord,
  type RequestOptions,
} from '../http-client.js';
import { cache, cached, CACHE_TTL } from '../cache.js';
import {
  buildPaginationParams,
  sliceForPagination,
  type PaginatedResponse,
  type PaginationInput,
} from '../pagination.js';
import type {
  Project,
  ProjectTask,
  ProjectWorker,
  TimeRecord,
  CreateProjectInput,
  UpdateProjectInput,
  CreateProjectTaskInput,
  UpdateProjectTaskInput,
  AssignProjectWorkerInput,
  CreateTimeRecordInput,
  UpdateTimeRecordInput,
} from '../schemas.js';
import { AuditAction, auditedOperation } from '../audit.js';
import { inTime, toId, validateId, type Id } from '../utils.js';
import {
  fetchFilteredList,
  NO_OTHER,
  readFiltered,
  type ListFilter,
  type OtherStatus,
  withField,
  withStatus,
} from './filtered-list.js';
import { ProjectSchema } from '../schemas/projects.js';
import { ENDPOINTS, endpointWithId } from '../endpoints.js';

/** A number of minutes or cents, also when Factorial writes them as text */
const numberOf = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) ? Number(value) : undefined;
};

/** What Factorial calculates only when a list asks for it. The fixed cost is a value that somebody gives */
const CALCULATED = [
  'inputed_minutes',
  'labor_cost_cents',
  'company_labor_cost_cents',
  'spending_cost_cents',
  'total_cost_cents',
];

/**
 * The record with null for what was not calculated. Factorial answers 0 for it,
 * says its reference, and that would be read as "nobody worked on it".
 */
function calculated<T extends object>(record: T): T {
  const zeros = Object.entries(record ?? {}).filter(
    ([field, value]) => numberOf(value) === 0 && CALCULATED.includes(field)
  );
  return zeros.length === 0
    ? record
    : { ...record, ...Object.fromEntries(zeros.map(([field]) => [field, null])) };
}

/** Longest wait for what only helps the reader */
const EXTRA_READ_MS = 5_000;

/**
 * The minutes recorded on projects or by project workers, by ID. Only the lists
 * take the parameter that has them calculated, so a single record never has them,
 * and only for the records named, because Factorial has to add them up.
 */
export async function getRecordedMinutes(
  of: 'projects' | 'projectWorkers',
  ids: ReadonlyArray<number | string>
): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  ids.forEach(id => validateId(toId(id), of === 'projects' ? 'project' : 'project worker'));
  const records = await inTime(
    fetchList<Project | ProjectWorker>(ENDPOINTS[of], {
      params: { ids: ids.map(String), include_inputed_minutes: true },
    }),
    EXTRA_READ_MS
  );
  return new Map(
    records.flatMap(record => {
      const minutes = numberOf(record.inputed_minutes);
      return minutes === undefined ? [] : [[String(record.id), minutes] as const];
    })
  );
}

// ============================================================================
// Projects - READ endpoints
// ============================================================================

/**
 * List all projects
 */
export async function listProjects(
  options?: PaginationInput & { status?: string }
): Promise<PaginatedResponse<Project> & OtherStatus> {
  const params = buildPaginationParams(options);
  const projects = await cached(
    'projects:all',
    () => fetchList<Project>(ENDPOINTS.projects),
    CACHE_TTL.default
  );
  const { status } = options ?? {};
  if (status === undefined) return { ...sliceForPagination(projects, params), ...NO_OTHER };
  const { found, ...other } = withStatus(projects, status, ProjectSchema.shape.status.options);
  return { ...sliceForPagination(found, params), ...other };
}

/**
 * Get a specific project by ID
 */
export async function getProject(id: Id, options?: { fresh?: boolean }): Promise<Project> {
  validateId(id, 'project');
  if (options?.fresh) cache.invalidate(`project:${id}`);
  return cached(
    `project:${id}`,
    async () => calculated(await fetchOne<Project>(endpointWithId(ENDPOINTS.projects, id))),
    CACHE_TTL.default
  );
}

/**
 * List project tasks
 */
export async function listProjectTasks(
  projectId?: Id,
  options?: PaginationInput
): Promise<PaginatedResponse<ProjectTask>> {
  return fetchFilteredList<ProjectTask>(
    ENDPOINTS.projectTasks,
    [
      {
        resource: 'project',
        id: projectId,
        param: 'project_ids',
        takes: 'many',
        field: 'project_id',
      },
    ],
    options
  );
}

/**
 * Get a specific project task by ID
 */
export async function getProjectTask(id: Id): Promise<ProjectTask> {
  validateId(id, 'task');
  return fetchOne<ProjectTask>(endpointWithId(ENDPOINTS.projectTasks, id));
}

/** How long an answer waits for the names of tasks, which it can do without */
const TASK_NAMES_WAIT_MS = 5_000;

/** A task that a project task points to, as far as an answer needs it */
export interface TaskValues {
  name?: unknown;
  content?: unknown;
  due_on?: unknown;
  status?: unknown;
  assignee_ids?: unknown;
}

/** Null for what is empty, and undefined for a field that Factorial does not send. Only `todo` and `done` were seen as a status */
export interface NamedTask {
  name?: string | null;
  status?: string | null;
  due_on?: string | null;
  /** `access_id` of the people, not their employee ID. Null when it is no list */
  assignee_ids?: string[] | null;
}

/** The tasks with these IDs that can be read in time. Not checked by a schema: another shape must not stop the answer */
async function readTasks(
  ids: string[],
  options?: RequestOptions
): Promise<Array<TaskValues & { id?: unknown }>> {
  // One page holds them all, and a filter that was not applied would mean every task
  const { data } = await inTime(
    fetchPage<(TaskValues & { id?: unknown }) | null>(ENDPOINTS.tasks, {
      ...options,
      params: { ids, page: 1, limit: 100 },
    }),
    TASK_NAMES_WAIT_MS
  ).catch(() => ({ data: [] }));
  return data.flatMap(task => (task && ids.includes(String(task.id)) ? [task] : []));
}

/**
 * What the task of a project task holds, or null when it cannot be read. It has
 * no start date (verified live on 2026-07-01).
 */
export async function getTaskValues(
  task: Pick<ProjectTask, 'task_id'> | null | undefined
): Promise<TaskValues | null> {
  if (!task?.task_id) return null;
  const [found] = await readTasks([String(task.task_id)]);
  if (!found) return null;
  const { name, content, due_on, status } = found;
  return { name, content, due_on, status };
}

const textOf = (value: unknown): string | null | undefined =>
  value === undefined ? undefined : typeof value === 'string' && value !== '' ? value : null;

/**
 * What these tasks of projects are called and whether they are done, by
 * `task_id`. A project task holds only IDs, and the rest is in the task that it
 * points to. One that cannot be read is not in the answer.
 */
export async function getTaskNames(
  tasks: Array<Pick<ProjectTask, 'task_id'>>,
  options?: RequestOptions
): Promise<Map<string, NamedTask>> {
  const ids = [...new Set(tasks.flatMap(task => (task?.task_id ? [String(task.task_id)] : [])))];
  if (ids.length === 0) return new Map();
  const found = await readTasks(ids, options);
  return new Map(
    found.map(({ id, name, status, due_on, assignee_ids }): [string, NamedTask] => [
      String(id),
      {
        name: textOf(name),
        status: textOf(status),
        due_on: textOf(due_on),
        assignee_ids: Array.isArray(assignee_ids)
          ? assignee_ids.map(String)
          : assignee_ids === undefined
            ? undefined
            : null,
      },
    ])
  );
}

const workerFilters = (projectId?: Id, employeeId?: Id): ListFilter<ProjectWorker>[] => [
  {
    resource: 'project',
    id: projectId,
    param: 'project_ids',
    takes: 'many',
    field: 'project_id',
  },
  {
    resource: 'employee',
    id: employeeId,
    param: 'employee_ids',
    takes: 'many',
    field: 'employee_id',
  },
];

/**
 * List project workers
 */
export async function listProjectWorkers(
  projectId?: Id,
  options?: PaginationInput & { employee_id?: Id }
): Promise<PaginatedResponse<ProjectWorker>> {
  const page = await fetchFilteredList(
    ENDPOINTS.projectWorkers,
    workerFilters(projectId, options?.employee_id),
    options
  );
  const minutes = await getRecordedMinutes(
    'projectWorkers',
    page.data.flatMap(({ id }) => id ?? [])
  ).catch(() => new Map<string, number>());
  return {
    ...page,
    data: page.data.map(read => {
      const worker = calculated(read);
      return {
        ...worker,
        inputed_minutes: minutes.get(String(worker.id)) ?? worker.inputed_minutes ?? null,
      };
    }),
  };
}

/**
 * Get a specific project worker by ID
 */
export async function getProjectWorker(id: Id): Promise<ProjectWorker> {
  validateId(id, 'project worker');
  return calculated(await fetchOne<ProjectWorker>(endpointWithId(ENDPOINTS.projectWorkers, id)));
}

export interface TimeRecordFilters {
  project_id?: Id;
  employee_id?: Id;
  /** First and last day, YYYY-MM-DD */
  starts_on?: string;
  ends_on?: string;
}

/** The time of one person on one project, or of a project worker that is not known */
export interface WorkerTime {
  /** More than one when Factorial has the person on the project more than once */
  project_worker_ids: string[];
  /** Missing when Factorial does not list the project worker, or not whose it is */
  employee_id?: string;
  project_id?: string;
  records: number;
  minutes: number;
  /** Records that give no minutes, so they are not in the sum */
  without: number;
}

/** Whose time a record is, from its project worker or else, since 2026-10-01, from the record itself */
function whoseRecord(record: TimeRecord, workers: Map<string, ProjectWorker>) {
  const worker = workers.get(String(record.project_worker_id));
  return {
    employee_id: worker?.employee_id ?? record.employee_id,
    project_id: worker?.project_id ?? record.project_id,
  };
}

/** Add up records for each person on each project */
function addUp(records: TimeRecord[], workers: Map<string, ProjectWorker>): WorkerTime[] {
  const sums = new Map<string, WorkerTime>();
  for (const record of records) {
    const id = String(record.project_worker_id ?? 'not given');
    const { employee_id, project_id } = whoseRecord(record, workers);
    const whose =
      employee_id && project_id
        ? { employee_id: String(employee_id), project_id: String(project_id) }
        : undefined;
    const key = JSON.stringify(whose ?? id);
    const sum = sums.get(key) ?? {
      project_worker_ids: [],
      ...whose,
      records: 0,
      minutes: 0,
      without: 0,
    };
    if (!sum.project_worker_ids.includes(id)) sum.project_worker_ids.push(id);
    sum.records += 1;
    const minutes = numberOf(record.imputed_minutes);
    if (minutes !== undefined) sum.minutes += minutes;
    else sum.without += 1;
    sums.set(key, sum);
  }
  return [...sums.values()];
}

/**
 * List time records
 *
 * A record names a project worker, which is one person on one project, and only
 * since version 2026-10-01 also the project and the person. Two counts say what a filter had to leave
 * out: `undated`, records without a day when a range is asked for, and
 * `unplaced`, records that do not say whose they are, of a project worker that
 * Factorial does not list (a person taken off the project, perhaps), when a project or a person is asked for. A
 * record that is both counts as unplaced. `sums` adds up every record found, not
 * only the page, for each person on each project.
 */
export async function listTimeRecords(
  projectWorkerId?: Id,
  options: PaginationInput & TimeRecordFilters = {}
): Promise<
  PaginatedResponse<TimeRecord> & {
    undated: number;
    unplaced: number;
    sums: WorkerTime[];
    workersUnread: boolean;
  }
> {
  const { project_id, employee_id, starts_on, ends_on } = options;
  if (project_id !== undefined) validateId(project_id, 'project');
  if (employee_id !== undefined) validateId(employee_id, 'employee');
  const placed = project_id !== undefined || employee_id !== undefined;
  const readWorkers = () => readFiltered<ProjectWorker>(ENDPOINTS.projectWorkers, []);
  let assigned = placed ? await readWorkers() : [];
  if (project_id !== undefined) withField(assigned, 'project_id');
  if (employee_id !== undefined) withField(assigned, 'employee_id');
  const all = await readFiltered<TimeRecord>(ENDPOINTS.timeRecords, [
    {
      resource: 'project worker',
      id: projectWorkerId,
      param: 'project_worker_ids',
      takes: 'many',
      field: 'project_worker_id',
    },
  ]);
  let workersUnread = false;
  // Without a filter by them they only say whose the time is
  if (!placed && all.length > 0) {
    assigned = await inTime(readWorkers(), EXTRA_READ_MS).catch(() => {
      workersUnread = true;
      return [];
    });
  }
  const workers = new Map(assigned.map(worker => [String(worker.id), worker]));
  const ranged = starts_on !== undefined || ends_on !== undefined;
  const inRange = (record: TimeRecord) => {
    const date = record.date?.slice(0, 10);
    return !ranged || (!!date && (starts_on ?? date) <= date && date <= (ends_on ?? date));
  };
  /** Whether it is of the project and the person asked for; undefined when nothing says it */
  const isAsked = (record: TimeRecord): boolean | undefined => {
    const whose = whoseRecord(record, workers);
    const pairs = [
      [project_id, whose.project_id],
      [employee_id, whose.employee_id],
    ].filter(([asked]) => asked !== undefined);
    if (pairs.some(([asked, is]) => is != null && String(is) !== String(asked))) return false;
    const listed = workers.has(String(record.project_worker_id));
    return pairs.every(([, is]) => is != null) || (listed ? false : undefined);
  };
  if (placed) withField(all, 'project_worker_id');
  const theirs = all.filter(record => !placed || isAsked(record));
  const found = theirs.filter(inRange);
  return {
    ...sliceForPagination(found, buildPaginationParams(options)),
    sums: addUp(found, workers),
    workersUnread,
    undated: ranged ? theirs.filter(({ date }) => !date).length : 0,
    unplaced: placed
      ? all.filter(record => isAsked(record) === undefined && (!record.date || inRange(record)))
          .length
      : 0,
  };
}

/**
 * Get a specific time record by ID
 */
export async function getTimeRecord(id: Id): Promise<TimeRecord> {
  validateId(id, 'time record');
  return fetchOne<TimeRecord>(endpointWithId(ENDPOINTS.timeRecords, id));
}

// ============================================================================
// Projects - WRITE endpoints
// ============================================================================

/**
 * Create a new project
 */
export async function createProject(input: CreateProjectInput): Promise<Project> {
  return auditedOperation(AuditAction.CREATE, 'project', undefined, async () => {
    const project = await postOne<Project>(ENDPOINTS.projects, input);
    cache.invalidatePrefix('projects');
    return calculated(project);
  });
}

/**
 * Update a project
 */
export async function updateProject(id: Id, input: UpdateProjectInput): Promise<Project> {
  validateId(id, 'project');

  return auditedOperation(AuditAction.UPDATE, 'project', id, async () => {
    const project = await patchOne<Project>(endpointWithId(ENDPOINTS.projects, id), input);
    cache.invalidate(`project:${id}`);
    cache.invalidatePrefix('projects');
    return calculated(project);
  });
}

/**
 * Change the status of a project, which has a request of its own
 */
export async function changeProjectStatus(id: Id, status: string): Promise<Project> {
  validateId(id, 'project');

  return auditedOperation(AuditAction.UPDATE, 'project', id, async () => {
    const project = await postAction<Project>(
      ENDPOINTS.projectStatus,
      { id: String(id), status },
      { doubt: unlessOther(id, 'project') }
    );
    cache.invalidate(`project:${id}`);
    cache.invalidatePrefix('projects');
    return calculated(project);
  });
}

/**
 * Delete a project
 */
export async function deleteProject(id: Id): Promise<void> {
  validateId(id, 'project');

  return auditedOperation(AuditAction.DELETE, 'project', id, async () => {
    await postAction(
      ENDPOINTS.projectDelete,
      { id: String(id) },
      {
        doubt: unlessRemoved(
          answer => String((answer as Project | null)?.id) === String(id),
          `project ${id}`,
          'Check with list whether it is still there'
        ),
      }
    );
    cache.invalidate(`project:${id}`);
    cache.invalidatePrefix('projects');
  });
}

/** A task as Factorial takes it: its description is called `content` */
function taskBody({ description, ...task }: UpdateProjectTaskInput) {
  return { ...task, content: description };
}

/**
 * Create a project task
 */
export async function createProjectTask(input: CreateProjectTaskInput): Promise<ProjectTask> {
  return auditedOperation(AuditAction.CREATE, 'project_task', undefined, async () => {
    return postOne<ProjectTask>(ENDPOINTS.projectTasks, {
      ...taskBody(input),
      status: input.status ?? 'todo',
    });
  });
}

/**
 * Update a project task
 */
export async function updateProjectTask(
  id: Id,
  input: UpdateProjectTaskInput
): Promise<ProjectTask> {
  validateId(id, 'task');

  return auditedOperation(AuditAction.UPDATE, 'project_task', id, async () => {
    return patchOne<ProjectTask>(endpointWithId(ENDPOINTS.projectTasks, id), taskBody(input));
  });
}

/**
 * Delete a project task
 */
export async function deleteProjectTask(id: Id): Promise<void> {
  validateId(id, 'task');

  return auditedOperation(AuditAction.DELETE, 'project_task', id, async () => {
    await postAction(
      ENDPOINTS.projectTasksDestroy,
      { ids: [String(id)] },
      {
        doubt: unlessRemoved(
          listsRecord(id),
          `task ${id}`,
          'Check with list_tasks whether it is still there'
        ),
      }
    );
  });
}

/**
 * Assign a worker to a project
 */
export async function assignProjectWorker(input: AssignProjectWorkerInput): Promise<ProjectWorker> {
  return auditedOperation(AuditAction.ASSIGN, 'project_worker', undefined, async () => {
    return calculated(await postOne<ProjectWorker>(ENDPOINTS.projectWorkers, input));
  });
}

/**
 * Remove a worker from a project
 */
export async function removeProjectWorker(id: Id): Promise<void> {
  validateId(id, 'project worker');

  return auditedOperation(AuditAction.UNASSIGN, 'project_worker', id, async () => {
    await postAction(
      ENDPOINTS.projectWorkerUnassign,
      { id: String(id) },
      {
        doubt: unlessRemoved(
          answer => {
            const worker = answer as { id?: unknown; assigned?: unknown } | null;
            return String(worker?.id) === String(id) && worker?.assigned === false;
          },
          `project worker ${id}`,
          'Check with list_workers whether its assigned is false'
        ),
      }
    );
  });
}

/** Factorial has the minutes under another name */
const writtenTime = ({ minutes: imputed_minutes, ...rest }: UpdateTimeRecordInput) => ({
  ...rest,
  imputed_minutes,
});

/**
 * Create a time record
 */
export async function createTimeRecord(input: CreateTimeRecordInput): Promise<TimeRecord> {
  return auditedOperation(AuditAction.CREATE, 'time_record', undefined, async () => {
    return postOne<TimeRecord>(ENDPOINTS.timeRecords, writtenTime(input));
  });
}

/**
 * Update a time record
 */
export async function updateTimeRecord(id: Id, input: UpdateTimeRecordInput): Promise<TimeRecord> {
  validateId(id, 'time record');

  return auditedOperation(AuditAction.UPDATE, 'time_record', id, async () => {
    return patchOne<TimeRecord>(endpointWithId(ENDPOINTS.timeRecords, id), writtenTime(input));
  });
}

/**
 * Delete a time record
 */
export async function deleteTimeRecord(id: Id): Promise<void> {
  validateId(id, 'time record');

  return auditedOperation(AuditAction.DELETE, 'time_record', id, async () => {
    await deleteOne(endpointWithId(ENDPOINTS.timeRecords, id));
  });
}
