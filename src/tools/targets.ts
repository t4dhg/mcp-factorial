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
  getTaskNames,
  getProjectWorker,
  getShift,
  getTeam,
  getTimeRecord,
  getTraining,
  getTrainingEnrollment,
  getTrainingSession,
  getLeaveTypeNames,
} from '../api/index.js';
import { cache } from '../cache.js';
import { inTime, MISLEADING_CHARACTERS, quotedValue } from '../utils.js';
import type { OperationName } from '../write-safety.js';

/**
 * A fact as it is shown. Where the text can be missing or change without the
 * record being another one, such as a name behind an ID, `is` says what counts.
 */
type Fact = string | false | null | undefined | { text: string; is: string | undefined };

/** In the place of a fact that could not be read, which says nothing about a change */
const NOT_KNOWN: Fact = { text: '', is: undefined };

/** Text somebody typed into Factorial, on one line and between quotes */
const quoted = (text: string | null | undefined): string | null =>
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

/** A record that the target points to, by name, or by its ID alone when it cannot be read */
async function named(
  kind: string,
  id: string | null | undefined,
  read: (id: number) => Promise<string | null>
): Promise<Fact> {
  if (!id) return null;
  const name = quoted(await inTime(read(Number(id)), NAME_WAIT_MS).catch(() => null));
  return {
    text: name ? `${kind} ${name} (ID ${id})` : `${kind} ID ${id} (name not read)`,
    is: String(id),
  };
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
  const reading = getLeave(id);
  const [typeName] = await getLeaveTypeNames(reading.then(record => [record]));
  const record = await reading;
  const { start_on, finish_on } = record;
  return [
    record.employee_full_name
      ? {
          text: `employee ${quoted(record.employee_full_name)} (ID ${record.employee_id})`,
          is: String(record.employee_id),
        }
      : await employee(record.employee_id),
    start_on === finish_on ? start_on : `${start_on} to ${finish_on}`,
    {
      text: quoted(typeName) ?? `leave type ${record.leave_type_id}`,
      is: String(record.leave_type_id),
    },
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
    facts: async id => {
      const record = await getProjectTask(id);
      const [names, where] = await Promise.all([
        getTaskNames([record]),
        project(record.project_id),
      ]);
      const name = quoted(names.get(String(record.task_id)));
      return [name ?? { text: 'name not read', is: undefined }, where];
    },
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
      const workerId = String(record.project_worker_id);
      return [
        {
          text: worker ? '' : `project worker ID ${workerId}, who could not be read`,
          is: workerId,
        },
        ...(worker
          ? await Promise.all([employee(worker.employee_id), project(worker.project_id)])
          : [NOT_KNOWN, NOT_KNOWN]),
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

/** What a record holds that matters to whoever confirms */
const factsOf = (operation: OperationName, id: number, wait: number): Promise<Fact[]> =>
  inTime(TARGETS[operation]!.facts(id), wait);

const textOf = (fact: Fact): string => (typeof fact === 'object' ? fact?.text : fact) || '';

/** The same on one line */
const inWords = (facts: Fact[]): string =>
  facts.map(textOf).filter(Boolean).join(', ').replace(MISLEADING_CHARACTERS, ' ') ||
  'Factorial says nothing more about it';

/** Whether a fact is another one. What could not be read once is no change */
function isOther(one: Fact, other: Fact): boolean {
  const [was, is] = [one, other].map(fact =>
    fact !== null && typeof fact === 'object' ? fact.is : textOf(fact)
  );
  return was !== undefined && is !== undefined && was !== is;
}

/** What the last questions showed, to say it when the record was another by the time it was confirmed */
const shown = new Map<string, { facts: Fact[]; at: number }>();
const MOST_SHOWN = 100;
/** After this, a confirmation is hardly the answer to that question any more */
const SHOWN_FOR_MS = 60 * 60_000;

/** Forget what the question about a record showed, because a later preview showed it again */
export const forgetQuestion = (operation: OperationName, id: number): void => {
  shown.delete(`${operation} ${id}`);
};

/** Forget what the questions showed (tests) */
export const clearShown = (): void => shown.clear();

/** The question for a confirmation, with the record it is about in front */
export async function aboutTarget(
  operation: OperationName,
  id: number,
  question: string,
  change = ''
): Promise<string> {
  const target = TARGETS[operation];
  if (!target) return question;
  const key = `${operation} ${id}`;
  shown.delete(key);
  let line: string;
  try {
    const facts = await factsOf(operation, id, LONGEST_WAIT_MS);
    shown.set(key, { facts, at: Date.now() });
    if (shown.size > MOST_SHOWN) shown.delete([...shown.keys()][0]);
    line = `${target.what} ${id}: ${inWords(facts)}.`;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    line = `${target.what} ${id} could not be read, so check the ID before you confirm: ${reason.replace(MISLEADING_CHARACTERS, ' ')}`;
  }
  return `${line}${change ? `\n${change}` : ''}\n\n${question}`;
}

/**
 * What a record is, read just before it is changed or removed, for the answer
 * afterwards: a wrong ID shows there, also when nobody was asked. It says when
 * the last question had shown something else, also when an earlier try failed.
 * The change does not wait for it long.
 */
export async function whatItWas(operation: OperationName, id: number): Promise<string> {
  const asked = shown.get(`${operation} ${id}`);
  const now = await factsOf(operation, id, NAME_WAIT_MS).catch(() => null);
  if (now === null) return 'What it was could not be read.';
  const was = `It was: ${inWords(now)}.`;
  if (!asked || Date.now() - asked.at > SHOWN_FOR_MS) return was;
  const changed = asked.facts.some((fact, i) => isOther(fact, now[i]));
  return changed ? `${was} The question showed: ${inWords(asked.facts)}.` : was;
}
