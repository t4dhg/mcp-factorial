/**
 * What an action that asks for a confirmation is about to change.
 *
 * An ID says nothing to the person who has to confirm. The question names the
 * record behind it: whose it is, what it is called and what goes with it. It is
 * read at that moment. A record that cannot be read does not stop the action,
 * because Factorial decides that: the question says so instead.
 */
import {
  getApplication,
  getCandidate,
  getEmployee,
  getJobPosting,
  getLeave,
  getLocation,
  getProject,
  getProjectTask,
  getProjectWorker,
  getShift,
  getTeam,
  getTimeRecord,
  getTraining,
  getTrainingEnrollment,
  getTrainingSession,
} from '../api/index.js';
import { cache } from '../cache.js';
import { MISLEADING_CHARACTERS, quotedValue } from '../utils.js';
import type { OperationName } from '../write-safety.js';

type Fact = string | false | null | undefined;

/** Text somebody typed into Factorial, on one line and between quotes */
const quoted = (text: string | null | undefined): Fact =>
  text ? quotedValue(text.slice(0, 200)) : null;

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

// These are kept for some minutes after a read, and a name from then can be wrong
const freshProject = (id: number) => {
  cache.invalidate(`project:${id}`);
  return getProject(id);
};
const freshTraining = (id: number) => {
  cache.invalidate(`training:${id}`);
  return getTraining(id);
};
const freshPosting = (id: number) => {
  cache.invalidate(`job_posting:${id}`);
  return getJobPosting(id);
};

/**
 * How long the question waits for the record. A client gives up on a call after
 * about a minute, and then nobody sees the question at all.
 */
const LONGEST_WAIT_MS = 15_000;
/** The same for a name behind the record: without it, the rest is still worth showing */
const NAME_WAIT_MS = 5_000;

async function inTime<T>(read: Promise<T>, longest: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Factorial took too long.')), longest);
  });
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A record that the target points to, by name, or by its ID alone when it cannot be read */
async function named(
  kind: string,
  id: string | null | undefined,
  read: (id: number) => Promise<string | null>
): Promise<Fact> {
  if (!id) return null;
  const name = quoted(await inTime(read(Number(id)), NAME_WAIT_MS).catch(() => null));
  return name ? `${kind} ${name} (ID ${id})` : `${kind} ID ${id} (name not read)`;
}

const employee = (id: string | null | undefined) =>
  named('employee', id, async n => (await getEmployee(n, { fresh: true })).full_name);
const project = (id: string | null | undefined) =>
  named('project', id, async n => (await freshProject(n)).name);
const training = (id: string | null | undefined) =>
  named('training', id, async n => (await freshTraining(n)).name);

const minutes = (n: number | null | undefined): Fact =>
  n ? `${plural(n, 'minute')} recorded` : null;

async function leave(id: number): Promise<Fact[]> {
  const record = await getLeave(id);
  const { start_on, finish_on } = record;
  return [
    record.employee_full_name
      ? `employee ${quoted(record.employee_full_name)} (ID ${record.employee_id})`
      : await employee(record.employee_id),
    start_on === finish_on ? start_on : `${start_on} to ${finish_on}`,
    quoted(record.leave_type_name),
    record.half_day && `half day (${record.half_day})`,
    record.start_time && `from ${record.start_time}`,
    record.hours_amount_in_cents ? `${record.hours_amount_in_cents / 100} hours` : null,
    record.approved === null ? 'pending' : record.approved ? 'approved' : 'rejected',
    record.deleted_at && 'already cancelled',
  ];
}

async function posting(id: number): Promise<Fact[]> {
  const record = await freshPosting(id);
  return [quoted(record.title), record.status && `now ${record.status}`];
}

/** For each operation: what its record is called, and what to say about it */
const TARGETS: Partial<
  Record<OperationName, { what: string; facts: (id: number) => Promise<Fact[]> }>
> = {
  terminate_employee: {
    what: 'Employee',
    facts: async id => {
      const record = await getEmployee(id, { fresh: true });
      return [
        quoted(record.full_name),
        quoted(record.email),
        record.terminated_on && `already has the termination date ${record.terminated_on}`,
      ];
    },
  },
  delete_team: {
    what: 'Team',
    facts: async id => {
      cache.invalidate(`team:${id}`);
      const record = await getTeam(id);
      return [
        quoted(record.name),
        Array.isArray(record.employee_ids) && plural(record.employee_ids.length, 'member'),
      ];
    },
  },
  delete_location: {
    what: 'Location',
    facts: async id => {
      cache.invalidate(`location:${id}`);
      const record = await getLocation(id);
      return [quoted(record.name), quoted(record.city), record.main && 'main location'];
    },
  },
  cancel_leave: { what: 'Leave', facts: leave },
  reject_leave: { what: 'Leave', facts: leave },
  delete_shift: {
    what: 'Shift',
    facts: async id => {
      const record = await getShift(id);
      return [
        await employee(record.employee_id),
        `${record.date} ${record.clock_in ?? '?'}-${record.clock_out ?? 'open'}`,
        quoted(record.observations),
      ];
    },
  },
  delete_project: {
    what: 'Project',
    facts: async id => {
      const record = await freshProject(id);
      return [quoted(record.name), record.status, minutes(record.inputed_minutes)];
    },
  },
  delete_task: {
    what: 'Task',
    facts: async id => [
      await project((await getProjectTask(id)).project_id),
      'the name of the task is not read here',
    ],
  },
  remove_project_worker: {
    what: 'Project worker',
    facts: async id => {
      const record = await getProjectWorker(id);
      return [
        ...(await Promise.all([employee(record.employee_id), project(record.project_id)])),
        minutes(record.inputed_minutes),
        record.assigned === false && 'already removed from it',
      ];
    },
  },
  delete_time: {
    what: 'Time record',
    facts: async id => {
      const record = await getTimeRecord(id);
      const worker = await inTime(
        getProjectWorker(Number(record.project_worker_id)),
        NAME_WAIT_MS
      ).catch(() => null);
      return [
        ...(worker
          ? await Promise.all([employee(worker.employee_id), project(worker.project_id)])
          : [`project worker ID ${record.project_worker_id}, who could not be read`]),
        record.date,
        minutes(record.imputed_minutes),
        quoted(record.observations),
      ];
    },
  },
  create_public_job_posting: { what: 'Job posting', facts: posting },
  delete_job_posting: { what: 'Job posting', facts: posting },
  delete_candidate: {
    what: 'Candidate',
    facts: async id => {
      const record = await getCandidate(id);
      return [quoted(record.full_name), quoted(record.email)];
    },
  },
  delete_application: {
    what: 'Application',
    facts: async id => {
      const record = await getApplication(id);
      return Promise.all([
        named('candidate', record.ats_candidate_id, async n => (await getCandidate(n)).full_name),
        named('job posting', record.ats_job_posting_id, async n => (await freshPosting(n)).title),
      ]);
    },
  },
  delete_training: {
    what: 'Training',
    facts: async id => {
      const record = await freshTraining(id);
      return [
        quoted(record.name),
        record.status,
        record.total_participants ? plural(record.total_participants, 'participant') : null,
      ];
    },
  },
  delete_session: {
    what: 'Session',
    facts: async id => {
      const record = await getTrainingSession(id);
      return [
        quoted(record.name),
        await training(record.training_id),
        record.starts_at && `starts ${record.starts_at}`,
      ];
    },
  },
  remove_enrollment: {
    what: 'Enrolment',
    facts: async id => {
      const record = await getTrainingEnrollment(id);
      const names = [employee(record.employee_id), training(record.training_id)];
      return [...(await Promise.all(names)), record.status && `status ${record.status}`];
    },
  },
};

/** The question for a confirmation, with the record it is about in front */
export async function aboutTarget(
  operation: OperationName,
  id: number,
  question: string,
  change = ''
): Promise<string> {
  const target = TARGETS[operation];
  if (!target) return question;
  let line: string;
  try {
    const facts = (await inTime(target.facts(id), LONGEST_WAIT_MS)).filter(
      fact => typeof fact === 'string' && fact !== ''
    );
    const said = facts.join(', ').replace(MISLEADING_CHARACTERS, ' ');
    line = `${target.what} ${id}: ${said || 'Factorial says nothing more about it'}.`;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    line = `${target.what} ${id} could not be read, so check the ID before you confirm: ${reason.replace(MISLEADING_CHARACTERS, ' ')}`;
  }
  return `${line}${change ? `\n${change}` : ''}\n\n${question}`;
}
