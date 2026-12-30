/**
 * Projects tool registration
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { recordAlreadyThere, taskAlreadyThere, workerAlreadyThere } from '../already-there.js';
import * as z from 'zod';
import { oneAtATime } from './one-at-a-time.js';
import { peopleAsNamed, whoIs } from './people-named.js';
import { ownEmployeeHint } from '../attendance/identity.js';
import { getBaseUrl } from '../config.js';
import { checkConfirmation, refusalOf } from './shared.js';
import { aboutTarget, askAboutNew, askedFor, whatItWas, whoseTime } from './targets.js';
import {
  asJson,
  textResponse,
  formatToolError,
  narrowedBy,
  otherStatusNote,
  type ToolResult,
} from '../tool-utils.js';
import {
  CreateTimeRecordInputSchema,
  ProjectSchema,
  UpdateProjectTaskInputSchema,
  UpdateTimeRecordInputSchema,
  type Employee,
} from '../schemas.js';
import { inTime, isCalendarDate, plainLine, quotedValue, type Id } from '../utils.js';
import { displayName, loadEmployeeDirectory } from '../time-off/approver.js';
import {
  createdResponse,
  noted,
  notShown,
  readBefore,
  requireChange,
  requireStartAndEnd,
  updateNoted,
} from './saved.js';
import { changeTask, STATUS_AS_SHOWN, taskCreated } from './task-values.js';
import { formatPaginationInfo } from '../pagination.js';
import {
  getUnknownRecordNote,
  listProjects,
  getProject,
  getRecordedMinutes,
  listProjectTasks,
  getPeople,
  goneWords,
  getTaskNames,
  type NamedTask,
  listProjectWorkers,
  getProjectWorker,
  getShift,
  listTimeRecords,
  type WorkerTime,
  createProject,
  updateProject,
  changeProjectStatus,
  deleteProject,
  createProjectTask,
  updateProjectTask,
  deleteProjectTask,
  assignProjectWorker,
  removeProjectWorker,
  createTimeRecord,
  getTimeRecord,
  updateTimeRecord,
  deleteTimeRecord,
} from '../api/index.js';
import { idParam } from '../schemas/shared.js';
import { byAccess, withPeople } from './with-people.js';

const taskStatus = UpdateProjectTaskInputSchema.shape.status;
/** The first version of the API that takes a day and minutes for a time record */
const TIME_WITHOUT_SHIFT_SINCE = '2026-10-01';
/** The version that requests go to; an address of one's own can name another, or none */
const versionInUse = () => /\/(\d{4}-\d{2}-\d{2})(?![^/?])/.exec(getBaseUrl())?.[1];
const PROJECT_STATUSES = ['active', 'closed', 'draft'];
const TASK_STATUS_ERROR = 'Error: a task status is one of todo, in_progress, done, discarded';

/**
 * Whether the project worker and the shift are of two people, or that it is not known.
 * Factorial's reference does not say that it checks that the two go together.
 */
async function twoPeople(
  workerId: Id,
  shiftId: Id
): Promise<{ differ?: string; people?: string[]; note?: string }> {
  const [worker, shift] = await Promise.all([
    readBefore(getProjectWorker(workerId)),
    readBefore(getShift(shiftId)),
  ]);
  if (!worker?.employee_id || !shift) {
    return {
      note: 'Whether the project worker and the shift are of the same person could not be read.',
    };
  }
  const [works, clocked] = [worker.employee_id, shift.employee_id].map(id => plainLine(String(id)));
  if (works === clocked) return {};
  return {
    differ: `project worker ${workerId} is employee ${works}, but shift ${shiftId} is of employee ${clocked}.`,
    people: [works, clocked],
  };
}

/** Longest wait for what only helps the reader */
const EXTRA_READ_MS = 5_000;

/** What Factorial calculates only when asked is null here, and that is no zero */
function notCalculated(records: Array<{ inputed_minutes?: number | null }>): string {
  const minutes = records.some(({ inputed_minutes }) => inputed_minutes === null);
  const cost = records.some(record =>
    Object.entries(record).some(([field, value]) => /_cost_cents$/.test(field) && value === null)
  );
  return (
    (minutes
      ? '\n\nWhere inputed_minutes is null, the minutes recorded could not be read: use list_time.'
      : '') +
    (cost
      ? '\n\nA cost that is null, other than the fixed one, was not calculated: this server does not ask Factorial for costs.'
      : '')
  );
}

/** The answer to a write, which reads no minutes and no costs, with what a null in it means */
function saidOfWrite(result: ToolResult, record: object | undefined): ToolResult {
  const [first] = result.content;
  const uncounted = Object.entries(record ?? {}).some(
    ([field, value]) => value === null && /^inputed_minutes$|(?<!^fixed)_cost_cents$/.test(field)
  );
  return uncounted
    ? textResponse(
        `${first.text}\n\nWhere inputed_minutes or a cost other than the fixed one is null, it was not calculated: that is no zero.`
      )
    : result;
}

/** The time of every record found, in all and for each person on each project */
async function timeInAll(sums: WorkerTime[], workersUnread: boolean): Promise<string> {
  if (sums.length === 0) return '';
  const total = sums.reduce((all, { records }) => all + records, 0);
  const people = sums.some(({ employee_id }) => employee_id)
    ? await inTime(loadEmployeeDirectory(), EXTRA_READ_MS).catch(() => null)
    : null;
  const sum = (field: 'minutes' | 'without') => sums.reduce((all, one) => all + one[field], 0);
  const said = ({ minutes, without }: Pick<WorkerTime, 'minutes' | 'without'>) =>
    `${minutes} minutes` +
    (without > 0 ? ` and ${without} without minutes, whose time is not known` : '');
  const lines = sums.map(one => {
    const { employee_id, project_id, project_worker_ids, records } = one;
    const worker = `project worker ${project_worker_ids.join(' and ')}`;
    const known = people?.get(employee_id ?? '');
    const name = displayName(known);
    const gone = goneWords(known) && `, who ${goneWords(known)}`;
    const person = name
      ? `${quotedValue(name)} (employee ${employee_id}${gone})`
      : `employee ${employee_id}${gone}`;
    const who = employee_id
      ? `${person} on project ${project_id}, ${worker}`
      : `${worker}${workersUnread ? '' : ', whose project or person could not be found'}`;
    return `- ${plainLine(who)}: ${said(one)} (records: ${records})`;
  });
  const unread =
    workersUnread && !sums.every(({ employee_id }) => employee_id)
      ? 'The list of project workers could not be read, so nothing here says which project and person each one named only by its project worker is. They are not known to be missing: list_workers gives the list, or the reason.\n'
      : '';
  const unnamed =
    people?.size || !sums.some(({ employee_id }) => employee_id)
      ? ''
      : 'The employees could not be read, so nothing here says who has left.\n';
  return `In all ${total} records found, not only those on this page: ${said({ minutes: sum('minutes'), without: sum('without') })}.\n${unread}${unnamed}${lines.join('\n')}\n\n`;
}

export function registerProjectsTool(server: McpServer) {
  server.registerTool(
    'factorial_projects',
    {
      title: 'FactorialHR Projects',
      description:
        'Project management: projects, tasks, workers, time records. list_time also adds up the minutes of every record found, on all pages, for each person on each project: limit 1 is enough for these totals. Factorial documents no request to change the time, date or description of a time record, so check the answer of update_time.',
      inputSchema: {
        action: z
          .enum([
            'list',
            'get',
            'create',
            'update',
            'delete',
            'list_tasks',
            'create_task',
            'update_task',
            'delete_task',
            'list_workers',
            'assign_worker',
            'remove_worker',
            'list_time',
            'create_time',
            'update_time',
            'delete_time',
          ])
          .describe('Action'),
        id: idParam.optional().describe('Project/task/worker/time record ID'),
        project_id: idParam
          .optional()
          .describe('Project ID. list_tasks, list_workers, list_time: only that project'),
        employee_id: idParam
          .optional()
          .describe('Employee ID. list_workers, list_time: only that person'),
        project_worker_id: idParam.optional().describe('Project worker ID'),
        name: z.string().optional().describe('Name'),
        description: z.string().optional().describe('Description. Not saved by create_time'),
        status: z
          .string()
          .optional()
          .describe(
            'Project: active or closed for a new one, or also draft on update; list: only that status, also processing. Task: todo, in_progress, done or discarded'
          ),
        starts_on: z
          .string()
          .optional()
          .describe(
            'Start date (YYYY-MM-DD). list_time: the first day, without records that have no day'
          ),
        ends_on: z
          .string()
          .optional()
          .describe(
            'End date (YYYY-MM-DD). list_time: the last day, without records that have no day'
          ),
        attendance_shift_id: idParam
          .optional()
          .describe('create_time: the shift whose time is recorded, or else date and minutes'),
        minutes: z.number().optional().describe('Minutes'),
        date: z.string().optional().describe('YYYY-MM-DD'),
        page: z.number().optional().default(1).describe('Page number'),
        limit: z.number().optional().default(100).describe('Items per page'),
        confirm: z
          .boolean()
          .optional()
          .describe('Confirm a delete, or a create_time of two people'),
      },
    },
    oneAtATime('factorial_projects', async args => {
      try {
        switch (args.action) {
          case 'list': {
            const statuses = ProjectSchema.shape.status;
            const status = statuses.safeParse(args.status).data;
            const unknown = args.status !== undefined && status === undefined;
            const note = unknown
              ? `status was not applied, so projects of every status are listed: a project is ${statuses.options.join(', ')}.\n\n`
              : '';
            const result = await listProjects({
              status,
              page: args.page,
              limit: args.limit,
            });
            const summary = result.data.map(p => ({
              id: p.id,
              name: p.name,
              status: p.status,
              start_date: p.start_date,
              due_date: p.due_date,
            }));
            return textResponse(
              `${note}${otherStatusNote(result)}Found ${result.data.length} projects${narrowedBy({ status })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(summary)}`
            );
          }

          case 'get': {
            if (!args.id) return textResponse('Error: id is required');
            const [project, minutes] = await Promise.all([
              getProject(args.id),
              getRecordedMinutes('projects', [args.id]).catch(() => null),
            ]);
            const inputed_minutes =
              minutes?.get(String(args.id)) ?? project.inputed_minutes ?? null;
            const record = { ...project, inputed_minutes };
            return textResponse(`Project details:\n\n${asJson(record)}${notCalculated([record])}`);
          }

          case 'create': {
            if (!args.name) return textResponse('Error: name is required');
            const status = args.status;
            if (status !== undefined && status !== 'active' && status !== 'closed') {
              return textResponse('Error: a new project can be active or closed');
            }
            const asked = {
              name: args.name,
              description: args.description,
              starts_on: args.starts_on,
              ends_on: args.ends_on,
              status,
            };
            requireStartAndEnd(asked);
            const note = await recordAlreadyThere('project', asked);
            const record = await noted(
              createProject({
                name: args.name,
                description: args.description,
                start_date: args.starts_on,
                due_date: args.ends_on,
                status,
              }),
              () => note
            );
            const created = createdResponse({
              what: 'Project',
              record,
              asked,
              note,
              recordField: { starts_on: 'start_date', ends_on: 'due_date' },
            });
            return saidOfWrite(created, record);
          }

          case 'update': {
            if (!args.id) return textResponse('Error: id is required');
            const { id, name, description, starts_on, ends_on, status } = args;
            const fields = { name, description, starts_on, ends_on };
            requireChange({ ...fields, status });
            requireStartAndEnd(fields);
            // Before anything is sent, so that a wrong status leaves nothing half done
            if (status !== undefined && !PROJECT_STATUSES.includes(status)) {
              return textResponse('Error: a project status is one of active, closed, draft');
            }

            const others = Object.values(fields).some(value => value !== undefined);
            let saved: object | undefined;
            const updated = await updateNoted(
              {
                what: 'Project',
                asked: { ...fields, status },
                recordField: { starts_on: 'start_date', ends_on: 'due_date' },
              },
              getProject(id, { fresh: true }),
              async replaced => {
                const record = others
                  ? await noted(
                      updateProject(id, {
                        name,
                        description,
                        start_date: starts_on,
                        due_date: ends_on,
                      }),
                      () => status && `The change of the status was not sent. ${replaced}`
                    )
                  : undefined;
                saved = record;
                if (status === undefined) return record;
                try {
                  // An empty answer must not hide what the first request saved
                  saved = { ...record, ...(await changeProjectStatus(id, status)) };
                  return saved;
                } catch (error) {
                  if (!others) throw error;
                  const reason = error instanceof Error ? error.message : 'unknown error';
                  throw new Error(
                    `The request to change the status gave an error: ${reason.replace(/\.$/, '')}. The other changes were sent before it. Read the project to see what was saved. ${replaced}`,
                    { cause: error }
                  );
                }
              }
            );
            return saidOfWrite(updated, saved);
          }

          case 'delete': {
            if (!args.id) return textResponse('Error: id is required');
            const check = checkConfirmation('delete_project', args.confirm, args.id);
            if (check.needsConfirmation) {
              return textResponse(await aboutTarget('delete_project', args.id, check.message));
            }
            const was = await whatItWas('delete_project', args.id);
            await deleteProject(args.id);
            return textResponse(`Project ${args.id} deleted successfully. ${was}`);
          }

          case 'list_tasks': {
            const result = await listProjectTasks(args.project_id, {
              page: args.page,
              limit: args.limit,
            });
            const [named, people] = await Promise.all([
              getTaskNames(result.data),
              result.data.some(task => task?.task_id) ? getPeople() : new Map<string, Employee>(),
            ]);
            const assignee = byAccess(people);
            // Undefined when no task came with the field, which asJson says; null when it is only empty
            const read = [...named.values()];
            const shown = <T>(field: keyof NamedTask, value: T | null | undefined) =>
              read.length > 0 && read.every(task => task[field] === undefined)
                ? undefined
                : (value ?? null);
            const rows = result.data.map(task => {
              const found = named.get(String(task?.task_id));
              return {
                ...task,
                name: shown('name', found?.name),
                status: shown('status', found?.status),
                due_on: shown('due_on', found?.due_on),
                assignees: shown('assignee_ids', found?.assignee_ids?.map(assignee)),
              };
            });
            const unread = rows.some(row => row.assignees?.some(one => 'access_id' in one));
            const whom = !unread
              ? ''
              : people.size === 0
                ? '\n\nThe employees could not be read, so an assignee is given by the access_id only. That ID is not an employee ID.'
                : '\n\nAn assignee with an access_id could not be found among the employees. That ID is not an employee ID.';
            const unknown = result.data.filter(task => !named.has(String(task?.task_id))).length;
            const missing =
              unknown > 0
                ? `\n\nWhat Factorial holds about ${unknown} of these tasks could not be read, so their name, status, due_on and assignees are not known: null there does not mean that there is none.`
                : '';
            return textResponse(
              `Found ${result.data.length} tasks${narrowedBy({ project_id: args.project_id })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(rows)}${rows.some(row => row.status) ? `\n\n${STATUS_AS_SHOWN}` : ''}${whom}${missing}${result.data.length === 0 ? await getUnknownRecordNote({ project: args.project_id }) : ''}`
            );
          }

          case 'create_task': {
            if (!args.project_id || !args.name) {
              return textResponse('Error: project_id and name are required');
            }
            const status = taskStatus.safeParse(args.status);
            if (!status.success) return textResponse(TASK_STATUS_ERROR);
            const { project_id, name, description, starts_on, ends_on } = args;
            requireStartAndEnd({ starts_on, ends_on });
            const note = await taskAlreadyThere({ project_id, name });
            const task = createProjectTask({
              project_id,
              name,
              description,
              starts_on,
              due_on: ends_on,
              status: status.data,
            });
            const asked = {
              project_id,
              name,
              description,
              starts_on,
              ends_on,
              status: status.data,
            };
            return await taskCreated(await noted(task, () => note), asked, note);
          }

          case 'update_task': {
            if (!args.id) return textResponse('Error: id is required');
            const status = taskStatus.safeParse(args.status);
            if (!status.success) return textResponse(TASK_STATUS_ERROR);
            const { project_id, name, description, starts_on, ends_on } = args;
            const asked = {
              name,
              description,
              starts_on,
              ends_on,
              status: status.data,
              project_id,
            };
            requireChange(asked);
            requireStartAndEnd(asked);
            const { ends_on: due_on, ...changes } = asked;
            const id = args.id;
            return await changeTask(id, asked, () => updateProjectTask(id, { ...changes, due_on }));
          }

          case 'delete_task': {
            if (!args.id) return textResponse('Error: id is required');
            const check = checkConfirmation('delete_task', args.confirm, args.id);
            if (check.needsConfirmation) {
              return textResponse(await aboutTarget('delete_task', args.id, check.message));
            }
            const was = await whatItWas('delete_task', args.id);
            await deleteProjectTask(args.id);
            return textResponse(`Task ${args.id} deleted successfully. ${was}`);
          }

          case 'list_workers': {
            const result = await listProjectWorkers(args.project_id, {
              employee_id: args.employee_id,
              page: args.page,
              limit: args.limit,
            });
            const { rows, marks, note } = await withPeople(result.data);
            return textResponse(
              `Found ${result.data.length} project workers${narrowedBy({ project_id: args.project_id, employee_id: args.employee_id })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(rows, marks)}${note}${notCalculated(result.data)}${result.data.length === 0 ? await getUnknownRecordNote({ employee: args.employee_id, project: args.project_id }) : ''}`
            );
          }

          case 'assign_worker': {
            if (!args.project_id || !args.employee_id) {
              return textResponse(
                `Error: project_id and employee_id are required.${ownEmployeeHint(args.employee_id)}`
              );
            }
            const wanted = { project_id: args.project_id, employee_id: args.employee_id };
            const [who, there] = await Promise.all([
              whoIs('employee_id', args.employee_id),
              workerAlreadyThere(wanted),
            ]);
            if (there.assigned) {
              return textResponse(
                `Error: employee ${args.employee_id} is on project ${args.project_id} already, as project worker ${plainLine(there.assigned)}. ${who ? `${who} ` : ''}Nothing was sent.`
              );
            }
            const note = [who, there.note].filter(Boolean).join(' ');
            const worker = await noted(assignProjectWorker(wanted), () => note);
            const missing = notShown({ record: worker, asked: wanted });
            const other =
              missing.length > 0
                ? `, but Factorial's answer does not show the value given for: ${missing.join(', ')}. Do not assign it again; check with list_workers`
                : '';
            if (String(worker.assigned) === 'false') {
              const doubt = [
                `Factorial recorded this with assigned: false${missing.length > 0 ? `, and its answer does not show the value given for: ${missing.join(', ')}` : ''}, so nothing shows that the person is on the project. Do not assign them again; check with list_workers.`,
                note,
              ];
              return saidOfWrite(
                textResponse(`${doubt.filter(Boolean).join(' ')}\n\n${asJson(worker)}`),
                worker
              );
            }
            const assigned = textResponse(
              `Worker assigned${other}${note ? `. ${note}` : other ? '.' : ':'}\n\n${asJson(worker)}`
            );
            return saidOfWrite(assigned, worker);
          }

          case 'remove_worker': {
            if (!args.id) return textResponse('Error: id (project_worker_id) is required');
            const check = checkConfirmation('remove_project_worker', args.confirm, args.id);
            if (check.needsConfirmation) {
              return textResponse(
                await aboutTarget('remove_project_worker', args.id, check.message)
              );
            }
            const was = await whatItWas('remove_project_worker', args.id);
            await removeProjectWorker(args.id);
            return textResponse(`Worker ${args.id} removed from project. ${was}`);
          }

          case 'list_time': {
            const day = (given: string | undefined) =>
              given !== undefined && isCalendarDate(given) ? given : undefined;
            const [from, to] = [day(args.starts_on), day(args.ends_on)];
            const ignored = [
              args.starts_on !== from && 'starts_on',
              args.ends_on !== to && 'ends_on',
            ].filter(name => name !== false);
            const result = await listTimeRecords(args.project_worker_id, {
              project_id: args.project_id,
              employee_id: args.employee_id,
              starts_on: from,
              ends_on: to,
              page: args.page,
              limit: args.limit,
            });
            const leftOut = [
              ignored.length > 0 &&
                `Not applied, because it is not a day that exists, YYYY-MM-DD: ${ignored.join(', ')}.`,
              from !== undefined &&
                to !== undefined &&
                from > to &&
                `No day is in this range: starts_on ${from} is after ends_on ${to}.`,
              result.undated > 0 &&
                `Left out because Factorial gives them no day: ${result.undated}.`,
              result.unplaced > 0 &&
                `Left out because Factorial does not list their project worker and does not say whose they are: ${result.unplaced}.`,
            ].filter(line => line !== false);
            const note = leftOut.length > 0 ? `${leftOut.join('\n')}\n\n` : '';
            const time = await timeInAll(result.sums, result.workersUnread);
            return textResponse(
              `${note}${time}Found ${result.data.length} time records${narrowedBy({
                project_worker_id: args.project_worker_id,
                project_id: args.project_id,
                employee_id: args.employee_id,
                starts_on: from,
                ends_on: to,
              })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(result.data)}${result.data.length === 0 ? await getUnknownRecordNote({ employee: args.employee_id, project: args.project_id, 'project worker': args.project_worker_id }) : ''}`
            );
          }

          case 'create_time': {
            if (!args.project_worker_id) {
              return textResponse('Error: project_worker_id is required');
            }
            if (!args.attendance_shift_id && !(args.date && args.minutes)) {
              return textResponse(
                'Error: give attendance_shift_id, the shift whose time is recorded, or both date and minutes. Nothing was sent.'
              );
            }
            const asked = {
              project_worker_id: args.project_worker_id,
              attendance_shift_id: args.attendance_shift_id,
              minutes: args.minutes,
              date: args.date,
              description: args.description,
            };
            const refused = refusalOf(CreateTimeRecordInputSchema.safeParse(asked));
            if (refused) return textResponse(`${refused}. Nothing was sent.`);
            // Factorial would keep a record that holds no time
            const version = versionInUse();
            if (!args.attendance_shift_id && version && version < TIME_WITHOUT_SHIFT_SINCE) {
              return textResponse(
                `Error: version ${version} of the Factorial API, which FACTORIAL_API_VERSION or FACTORIAL_BASE_URL sets, does not take date and minutes. Give attendance_shift_id, or use version ${TIME_WITHOUT_SHIFT_SINCE} or later. Nothing was sent.`
              );
            }
            const two = args.attendance_shift_id
              ? await twoPeople(args.project_worker_id, args.attendance_shift_id)
              : {};
            if (two.differ) {
              const operation = 'create_time_of_two_people';
              const change = `CHECK THIS: ${two.differ}\n${askedFor(asked)}`;
              const check = checkConfirmation(operation, args.confirm, undefined, change);
              if (check.needsConfirmation) {
                const names = await peopleAsNamed();
                const who = (two.people ?? [])
                  .filter(id => names.get(id))
                  .map(id => `Employee ${id} is ${names.get(id)}.`)
                  .join(' ');
                return textResponse(askAboutNew(operation, check.message, change, who));
              }
            }
            // The shift tells the record apart, whatever day comes with it
            const there = await recordAlreadyThere('time record', {
              ...asked,
              date: args.attendance_shift_id ? undefined : args.date,
            });
            const whose =
              two.differ &&
              `As confirmed: ${two.differ} If that is not meant, remove the record with delete_time.`;
            const note = [whose, two.note, there].filter(Boolean).join(' ');
            const record = await noted(
              createTimeRecord({ ...asked, project_worker_id: args.project_worker_id }),
              () => note
            );
            return createdResponse({
              what: 'Time record',
              record,
              asked,
              note,
              recordField: { minutes: 'imputed_minutes', description: 'observations' },
            });
          }

          case 'update_time': {
            if (!args.id) return textResponse('Error: id is required');
            const asked = { minutes: args.minutes, date: args.date, description: args.description };
            requireChange(asked);
            const refused = refusalOf(UpdateTimeRecordInputSchema.safeParse(asked));
            if (refused) return textResponse(`${refused}. Nothing was sent.`);
            const id = args.id;
            const reading = getTimeRecord(id);
            return await updateNoted(
              {
                what: 'Time record',
                asked,
                recordField: { minutes: 'imputed_minutes', description: 'observations' },
              },
              reading,
              () => updateTimeRecord(id, asked),
              // Its own values hold no person, only the ID of a project worker
              { which: whoseTime(reading) }
            );
          }

          case 'delete_time': {
            if (!args.id) return textResponse('Error: id is required');
            const check = checkConfirmation('delete_time', args.confirm, args.id);
            if (check.needsConfirmation) {
              return textResponse(await aboutTarget('delete_time', args.id, check.message));
            }
            const was = await whatItWas('delete_time', args.id);
            await deleteTimeRecord(args.id);
            return textResponse(`Time record ${args.id} deleted successfully. ${was}`);
          }
        }
      } catch (error) {
        return formatToolError(error);
      }
    })
  );
}
