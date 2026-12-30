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
  getNames,
  getProject,
  getRecordedMinutes,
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
  goneWords,
} from '../api/index.js';
import type { Application } from '../schemas.js';
import { HOURS_UNSAID, hoursUnsaid, shiftLine, shownTime } from '../attendance/planner.js';
import { displayName } from '../time-off/approver.js';
import { cache } from '../cache.js';
import {
  inTime,
  leaveDays,
  MISLEADING_CHARACTERS,
  exactValue,
  quotedValue,
  type Id,
  toId,
} from '../utils.js';
import type { OperationName } from '../write-safety.js';
import { forgetQuestion, lastQuestion, rememberQuestion } from './questions.js';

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

/**
 * How long the question waits for the record. A client gives up on a call after
 * about a minute, and then nobody sees the question at all.
 */
const LONGEST_WAIT_MS = 15_000;
/** The same for a name behind the record: without it, the rest is still worth showing */
const NAME_WAIT_MS = 5_000;
/** How long a change waits for what the record is: more than two such names one after the other */
const CHANGE_WAIT_MS = 12_000;

/** A record that the target points to, by name, or by its ID alone when it cannot be read */
async function named(
  kind: string,
  id: string | null | undefined,
  read: (id: Id) => Promise<string | null>
): Promise<Fact> {
  if (!id) return null;
  const name = quoted(await inTime(read(toId(id)), NAME_WAIT_MS).catch(() => null));
  return {
    text: name ? `${kind} ${name} (ID ${id})` : `${kind} ID ${id} (name not read)`,
    is: String(id),
  };
}

/** An employee, by the name that the record gives or else their own, and whether they are not active or have left */
async function employee(id: string | null | undefined, known?: string | null): Promise<Fact> {
  if (!id) return null;
  const reading = getEmployee(toId(id), { fresh: true });
  const person = await inTime(reading, NAME_WAIT_MS).catch(() => null);
  const name = quoted(known || displayName(person ?? undefined));
  const who = name ? `employee ${name} (ID ${id})` : `employee ID ${id} (name not read)`;
  const gone = goneWords(person);
  return { text: gone ? `${who}, who ${gone}` : who, is: String(id) };
}
const project = (id: string | null | undefined) =>
  named('project', id, async n => (await getProject(n, { fresh: true })).name);
const training = (id: string | null | undefined) =>
  named('training', id, async n => (await getTraining(n, { fresh: true })).name);

const minutes = (n: number | null | undefined): Fact =>
  n ? `${plural(n, 'minute')} recorded` : null;

/** The minutes recorded on a project or by a project worker, which its own record does not have */
async function recorded(of: 'projects' | 'projectWorkers', id: Id): Promise<Fact> {
  const found = await getRecordedMinutes(of, [id]).catch(() => null);
  const total = found?.get(String(id));
  return total === undefined ? { text: 'recorded time not read', is: undefined } : minutes(total);
}

/** The person and the project that a project worker stands for */
async function whose(projectWorker: string | number): Promise<Fact[]> {
  const is = String(projectWorker);
  const reading = getProjectWorker(toId(projectWorker));
  const worker = await inTime(reading, NAME_WAIT_MS).catch(() => null);
  if (!worker) {
    return [{ text: `project worker ID ${is}, who could not be read`, is }, NOT_KNOWN, NOT_KNOWN];
  }
  return [
    { text: '', is },
    ...(await Promise.all([employee(worker.employee_id), project(worker.project_id)])),
  ];
}

/** Who applied to what */
const application = (record: Application): Array<Promise<Fact>> => [
  named('candidate', record.ats_candidate_id, async n => displayName(await getCandidate(n))),
  named(
    'job posting',
    record.ats_job_posting_id,
    async n => (await getJobPosting(n, { fresh: true })).title
  ),
];

async function leave(id: Id): Promise<Fact[]> {
  const reading = getLeave(id);
  const [typeName] = await getLeaveTypeNames(reading.then(record => [record]));
  const record = await reading;
  return [
    await employee(record.employee_id, record.employee_full_name),
    leaveDays(record),
    {
      text:
        quoted(typeName) ??
        (record.leave_type_id === null
          ? 'without a leave type'
          : `leave type ${record.leave_type_id}`),
      is: String(record.leave_type_id),
    },
    record.half_day && `half day (${record.half_day})`,
    record.start_time && `from ${shownTime(record.start_time)}`,
    record.hours_amount_in_cents ? `${record.hours_amount_in_cents / 100} hours` : null,
    !record.hours_amount_in_cents && hoursUnsaid(record) && HOURS_UNSAID,
    record.approved === null ? 'pending' : record.approved ? 'approved' : 'rejected',
    record.deleted_at && 'already cancelled',
  ];
}

async function posting(id: Id): Promise<Fact[]> {
  const record = await getJobPosting(id, { fresh: true });
  return [quoted(record.title), record.status && `now ${record.status}`];
}

/** For each operation: what its record is called, and what to say about it */
const TARGETS: Partial<
  Record<OperationName, { what: string; facts: (id: Id) => Promise<Fact[]> }>
> = {
  terminate_employee: {
    what: 'Employee',
    facts: async id => {
      const record = await getEmployee(id, { fresh: true });
      return [
        quoted(displayName(record)),
        quoted(record.email),
        record.terminated_on && `already has the termination date ${record.terminated_on}`,
      ];
    },
  },
  update_employee: {
    what: 'Employee',
    facts: async id => {
      const record = await getEmployee(id, { fresh: true });
      const manager = await employee(record.manager_id);
      const led = manager && typeof manager === 'object' && `managed by ${manager.text}`;
      return [
        quoted(displayName(record)),
        quoted(record.email),
        led ? { text: led, is: String(record.manager_id) } : 'without a manager',
        record.terminated_on && `with the termination date ${record.terminated_on}`,
      ];
    },
  },
  update_team: {
    what: 'Team',
    facts: async id => {
      const record = await getTeam(id, { fresh: true });
      return [
        quoted(record.name),
        Array.isArray(record.employee_ids) && plural(record.employee_ids.length, 'member'),
        Array.isArray(record.lead_ids) && plural(record.lead_ids.length, 'lead'),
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
      const record = await getLocation(id, { fresh: true });
      return [quoted(record.name), quoted(record.city), record.main && 'main location'];
    },
  },
  cancel_leave: { what: 'Leave', facts: leave },
  reject_leave: { what: 'Leave', facts: leave },
  delete_shift: {
    what: 'Shift',
    facts: async id => {
      const record = await getShift(id);
      return [await employee(record.employee_id), shiftLine(record), quoted(record.observations)];
    },
  },
  delete_project: {
    what: 'Project',
    facts: async id => {
      const [record, time] = await Promise.all([
        getProject(id, { fresh: true }),
        recorded('projects', id),
      ]);
      return [quoted(record.name), record.status, time];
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
      const task = names.get(String(record.task_id));
      return [
        quoted(task?.name) ?? { text: 'name not read', is: undefined },
        where,
        task?.status && `shown as ${task.status}`,
      ];
    },
  },
  remove_project_worker: {
    what: 'Project worker',
    facts: async id => {
      const [record, time] = await Promise.all([
        getProjectWorker(id),
        recorded('projectWorkers', id),
      ]);
      return [
        ...(await Promise.all([employee(record.employee_id), project(record.project_id)])),
        time,
        record.assigned === false && 'already removed from it',
      ];
    },
  },
  delete_time: {
    what: 'Time record',
    facts: async id => {
      const record = await getTimeRecord(id);
      return [
        ...(await whose(record.project_worker_id)),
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
      return [quoted(displayName(record)), quoted(record.email)];
    },
  },
  move_application: {
    what: 'Application',
    facts: async id => {
      const record = await getApplication(id);
      const phase = async (n: Id) =>
        (await getNames('application phase', [n])).get(String(n)) ?? null;
      return [
        ...(await Promise.all([
          ...application(record),
          named('phase', record.ats_application_phase_id, phase),
        ])),
        record.qualified === false && 'disqualified',
      ];
    },
  },
  delete_application: {
    what: 'Application',
    facts: async id => Promise.all(application(await getApplication(id))),
  },
  delete_training: {
    what: 'Training',
    facts: async id => {
      const record = await getTraining(id, { fresh: true });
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
const factsOf = (operation: OperationName, id: Id, wait: number): Promise<Fact[]> =>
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

/**
 * Whose time a record is, for the answer to its update. Its own values hold only
 * the ID of a project worker. The update does not wait for it longer than for the record.
 */
export async function whoseTime(
  reading: Promise<{ project_worker_id?: string | number | null }>
): Promise<string> {
  const facts = reading.then(({ project_worker_id: id }) => (id == null ? null : whose(id)));
  const known = await inTime(facts, NAME_WAIT_MS).catch(() => null);
  return known ? `It is of ${inWords(known)}.` : 'Whose it is could not be read.';
}

/**
 * The question for a confirmation, with the record it is about in front. `change` is what
 * a confirmation has to ask for again, and `note` only helps whoever reads the question.
 */
export async function aboutTarget(
  operation: OperationName,
  id: Id,
  question: string,
  change = '',
  note = ''
): Promise<string> {
  const target = TARGETS[operation];
  if (!target) return question;
  // The one before is no longer the last one, also while this one is being read
  forgetQuestion(operation, id);
  let facts: Fact[] | undefined;
  let line: string;
  try {
    facts = await factsOf(operation, id, LONGEST_WAIT_MS);
    line = `${target.what} ${id}: ${inWords(facts)}.`;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    line = `${target.what} ${id} could not be read, so check the ID before you confirm: ${reason.replace(MISLEADING_CHARACTERS, ' ')}`;
  }
  rememberQuestion(operation, id, { facts, change });
  return `${[line, change, note].filter(Boolean).join('\n')}\n\n${question}`;
}

/** The question about a record that is not there yet: all it can show is what was asked for */
export function askAboutNew(
  operation: OperationName,
  question: string,
  change: string,
  note = ''
): string {
  rememberQuestion(operation, undefined, { change });
  return `${[change, note].filter(Boolean).join('\n')}\n\n${question}`;
}

/** What an update asks for, in one line that is the same for the same update */
export const askedFor = (changes: Record<string, unknown>): string => {
  const given = Object.entries(changes).filter(([, value]) => value !== undefined);
  return `Asked: ${given.map(([name, value]) => `${name} ${exactValue(value)}`).join(', ')}.`;
};

/**
 * What a record is, read just before it is changed or removed, for the answer
 * afterwards: a wrong ID shows there, also when nobody was asked. It says when
 * the last question had shown something else, also when an earlier try failed,
 * and when it had asked for another change. The change does not wait for it long.
 */
export async function whatItWas(operation: OperationName, id: Id, change = ''): Promise<string> {
  return Object.values(await sinceTheQuestion(operation, id, change)).join('');
}

/** The same, but empty when the last question had shown this record and this change */
export async function whatItWasIfOther(operation: OperationName, id: Id, change: string) {
  const { was, since } = await sinceTheQuestion(operation, id, change);
  return since && was + since;
}

async function sinceTheQuestion(operation: OperationName, id: Id, change: string) {
  const asked = lastQuestion(operation, id);
  const now = await factsOf(operation, id, CHANGE_WAIT_MS).catch(() => null);
  const was = now ? `It was: ${inWords(now)}.` : 'What it was could not be read.';
  if (!asked) return { was, since: '' };
  const facts = asked.facts as Fact[] | undefined;
  const other = now && facts?.some((fact, i) => isOther(fact, now[i]));
  const since =
    (other ? ` The question showed: ${inWords(facts ?? [])}.` : '') +
    (asked.change === change
      ? ''
      : ` The last question was about something else. ${asked.change} ${change.replace('Asked:', 'Sent now:')} Tell the person.`);
  return { was, since };
}
