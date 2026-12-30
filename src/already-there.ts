/**
 * What a new shift or leave would lie on top of, who a new employee may be, and
 * which record a new one may repeat
 *
 * Nothing says that Factorial refuses a second record for the same time, and a
 * request that was sent twice looks like two requests. So each of these creates
 * reads what is there first and says it. It never stops a write: whether two
 * records are right is for the person to say.
 */

import { dayBefore, hours, HOURS_UNSAID, hoursOf, hoursUnsaid } from './attendance/planner.js';
import { listEditTimesheetRequests, listOpenShifts, listShiftsInRange } from './api/attendance.js';
import { withField } from './api/filtered-list.js';
import { goneWords, leftUnsaid } from './api/contracts.js';
import { searchSamePerson } from './api/employees.js';
import {
  listSameRecords,
  listSameTasks,
  type RecordKind,
  type SameRecord,
} from './api/same-records.js';
import { HALF_DAYS, listLeavesInRange } from './api/time-off.js';
import { displayName } from './time-off/approver.js';
import type {
  CreateEditTimesheetRequestInput,
  CreateEmployeeInput,
  EditTimesheetRequest,
  Employee,
  Leave,
  OpenShift,
  Shift,
} from './schemas.js';
import {
  halfDayIn,
  inTime,
  isCalendarDate,
  leaveDays,
  plainLine,
  quotedValue,
  toId,
  type Id,
} from './utils.js';

const DAY = 24 * 60;

/** Minutes after midnight; null for a time with an offset, which is not what the person's clock says */
const minutesOf = (time: string | null | undefined): number | null => {
  const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(time ?? '');
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

/** Factorial can write a time of the clock as `2000-01-01T09:00:00Z`; one with an offset stays whole */
const clockTime = (time: string | null | undefined): string | null | undefined =>
  time?.replace(/^2000-01-01T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|\+00:00)?$/, '$1');

const dayAfter = (date: string): string => {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
};

type Times = { clock_in?: string | null; clock_out?: string | null };

/** Minutes from the midnight that starts the day; null when a time that is needed is not known */
function span({ clock_in, clock_out }: Times): [number, number] | null {
  const start = minutesOf(clock_in);
  const end = minutesOf(clock_out);
  if (start === null || (end === null && clock_out)) return null;
  // Without an end it takes the rest of its day
  if (end === null) return [start, Math.max(DAY, start)];
  return [start, end < start ? end + DAY : end];
}

export interface NewShift extends Times {
  employee_id: Id;
  date: string;
}

export interface OnTop<T> {
  /** They share time with the new one */
  sure: T[];
  /** They are near it, and the times do not tell */
  unsure: T[];
}

/** Whether a shift with an offset in its times, or without a start, says that it ends the next day */
function endsNextDay({ date, clock_in, clock_out }: NewShift): boolean {
  if (!clock_out) return false;
  const time = (value: string) => value.slice(value.indexOf('T') + 1).slice(0, 5);
  if (clock_out.includes('T') && clock_out.slice(0, 10) > date) return true;
  return Boolean(clock_in) && time(clock_out) < time(clock_in ?? '');
}

/** The shifts whose time the new one shares, and those of which that cannot be told */
export function shiftsOnTop(shifts: Shift[], wanted: NewShift): OnTop<Shift> {
  const offsets = new Map([
    [dayBefore(wanted.date), -DAY],
    [wanted.date, 0],
    [dayAfter(wanted.date), DAY],
  ]);
  const own = span(wanted);
  const found: OnTop<Shift> = { sure: [], unsure: [] };
  for (const shift of shifts) {
    const offset = offsets.get(shift.date);
    if (offset === undefined || String(shift.employee_id) !== String(wanted.employee_id)) continue;
    const times = { clock_in: clockTime(shift.clock_in), clock_out: clockTime(shift.clock_out) };
    const theirs = span(times);
    if (!own || !theirs) {
      // Of the days beside it only one that is reached past midnight can matter
      const fromBefore = offset < 0 && theirs !== null && (theirs[1] > DAY || !times.clock_out);
      const intoNext = offset > 0 && (own ? own[1] > DAY : endsNextDay(wanted));
      if (offset === 0 || fromBefore || intoNext) found.unsure.push(shift);
      continue;
    }
    const [start, end] = [theirs[0] + offset, theirs[1] + offset];
    const same = start === own[0] && end === own[1];
    // Without an end nobody knows whether the new one lasts until a later one
    if (!wanted.clock_out && start > own[0]) {
      if (offset === 0) found.unsure.push(shift);
    } else if (same || (start < own[1] && own[0] < end)) found.sure.push(shift);
    // Open since yesterday: still going on, or somebody forgot to close it
    else if (offset < 0 && !times.clock_out) found.unsure.push(shift);
  }
  return found;
}

export interface NewLeave {
  employee_id: Id;
  start_on: string;
  finish_on: string;
  /** As the tool takes it: the first or the second half of the day */
  half_day?: 'all_day' | 'start' | 'finish';
}

/** The half of a day of a leave that is there, as the tool takes it */
export const halfDayAsked = (half: string | null | undefined): NewLeave['half_day'] =>
  (['start', 'finish'] as const).find(name => HALF_DAYS[name] === halfDayIn(half)) ?? 'all_day';

/** The leaves, pending or approved, that share a day with the new one */
export function leavesOnTop(leaves: Leave[], wanted: NewLeave): Leave[] {
  const half = HALF_DAYS[wanted.half_day ?? 'all_day'];
  return leaves.filter(leave => {
    if (String(leave.employee_id) !== String(wanted.employee_id)) return false;
    if (leave.approved === false || leave.deleted_at) return false;
    if (leave.start_on > wanted.finish_on) return false;
    if (leave.finish_on !== null && leave.finish_on < wanted.start_on) return false;
    // The morning and the afternoon of one day do not meet
    return !(leave.half_day && half && halfDayIn(leave.half_day) !== half);
  });
}

/** For all of it: a write waits for this answer and can do without it */
const READ_LIMIT_MS = 5000;

const ONCE = { timeout: READ_LIMIT_MS, noRetry: true };

async function described<T>(
  what: string,
  read: () => Promise<OnTop<T>>,
  line: (record: T) => string,
  which = 'new'
): Promise<string> {
  let found: OnTop<T>;
  try {
    found = await inTime(read(), READ_LIMIT_MS);
  } catch {
    return `Whether there is already a ${what} at that time could not be read: look at the list of ${what}s.`;
  }
  const { sure, unsure } = found;
  const parts: string[] = [];
  if (sure.length > 0) {
    const one = sure.length === 1;
    parts.push(
      `There ${one ? `is already a ${what}` : `are already ${sure.length} ${what}s`} at that time: ` +
        `${sure.map(line).join('; ')}. ${which === 'new' ? 'A new' : `The ${which}`} one does not replace ${one ? 'it' : 'them'}.`
    );
  }
  if (unsure.length > 0)
    parts.push(
      `There may already be a ${what} at that time, the times do not tell: ${unsure.map(line).join('; ')}.`
    );
  return parts.join(' ');
}

/** One line on the other shifts that a new or a changed shift would overlap, or nothing */
export const shiftAlreadyThere = (wanted: NewShift, changed?: Id): Promise<string> =>
  described(
    'shift',
    async () => {
      const [from, to] = [dayBefore(wanted.date), dayAfter(wanted.date)];
      const shifts = await listShiftsInRange([wanted.employee_id], from, to, ONCE);
      return shiftsOnTop(
        shifts.filter(shift => changed === undefined || toId(shift.id) !== toId(changed)),
        wanted
      );
    },
    shift =>
      plainLine(
        `shift ${shift.id}, ${shift.date} ${clockTime(shift.clock_in) ?? '?'}-${clockTime(shift.clock_out) ?? 'open'}${shift.workable === false ? ' (a break)' : ''}`
      ),
    changed === undefined ? 'new' : 'changed'
  );

/** One line on the approved leave of the day on which work is recorded, or nothing */
export async function leaveOnDay(
  employeeId: Id,
  day: string,
  /** Gets a line for each leave, to compare a preview by */
  seen: string[] = []
): Promise<string> {
  let found: Leave[];
  try {
    const leaves = await inTime(listLeavesInRange([employeeId], day, day, ONCE), READ_LIMIT_MS);
    found = leavesOnTop(leaves, { employee_id: employeeId, start_on: day, finish_on: day });
  } catch {
    return `Whether there is approved leave on ${day} could not be read: look at the list of leaves.`;
  }
  const approved = found.filter(leave => leave.approved === true);
  if (approved.length === 0) return '';
  const lines = approved.map(leaveLine);
  seen.push(...lines);
  return (
    `There is approved leave on ${day}: ${lines.join('; ')}. ` +
    'Check that this person worked on that day.'
  );
}

/** One line on a shift that ends before it starts, so on the next day, or nothing */
export function overMidnight(date: string | undefined, times: Times): string {
  const [began, ended] = [clockTime(times.clock_in) ?? '', clockTime(times.clock_out) ?? ''];
  // With its day: what Factorial makes of an end before the start is not known
  if (began && ended && (began + ended).includes('T')) {
    const mixed = !(began.includes('T') && ended.includes('T'));
    // A placeholder day tells nothing about a time that has no day
    if (mixed && (!date || /^2000-01-01T/m.test(`${began}\n${ended}`))) return '';
    const at = (time: string) => (time.includes('T') ? time : `${date}T${time}`).slice(0, 16);
    const before =
      began.includes('T') && ended.includes('T')
        ? Date.parse(ended) < Date.parse(began)
        : at(ended) < at(began);
    return before
      ? `The end ${plainLine(ended)} is before the start ${plainLine(began)}: check the times.`
      : '';
  }
  const [start, end] = [minutesOf(began), minutesOf(ended)];
  if (start === null || end === null || end >= start) return '';
  return (
    `The end is before the start, so this shift ends on the next day, ${date ? `${dayAfter(date)}, ` : ''}` +
    `and is ${hours(end + DAY - start)} long. Check that this is meant.`
  );
}

/**
 * One line on a clock-out at this moment that closed a shift of another day, or nothing.
 * The clock of another zone can be more than a day away from the one of the person.
 */
export function closedLongAgo(
  shift: Shift | OpenShift,
  now: { today: string; time: string; fallback: boolean }
): string {
  const began = /^\d{2}:\d{2}/.exec(clockTime(shift.clock_in) ?? '')?.[0];
  if (!began || !isCalendarDate(shift.date)) return '';
  const next = dayAfter(shift.date);
  const over = now.fallback ? dayAfter(dayAfter(next)) : next;
  if (`${over}T${began}` > `${now.today}T${now.time}`) return '';
  return (
    `This closed shift ${shift.id}, which began on ${shift.date} at ${began}, a day or more ago. A shift keeps only ` +
    'the time of day of its end, so its hours are probably wrong: ask when that work ended, and correct ' +
    'clock_out with action update. Look at status too, because another shift may still be open.'
  );
}

/** The shifts that somebody has not clocked out of, or null when they could not be read */
async function openLines(employeeId: Id): Promise<string[] | null> {
  try {
    return (await inTime(listOpenShifts(employeeId, ONCE), READ_LIMIT_MS)).map(shift =>
      plainLine(
        `shift ${shift.id}, since ${shift.date} ${(clockTime(shift.clock_in) ?? '?').replace(/^(\d{2}:\d{2}):\d{2}$/, '$1')}${shift.workable === false ? ' (a break)' : ''}`
      )
    );
  } catch {
    return null;
  }
}

/** One line on what a clock-out at this moment is about, for its preview */
export async function openToClose(employeeId: Id): Promise<string> {
  const open = await openLines(employeeId);
  if (!open) return 'What is open for this person could not be read: look at status first.';
  if (open.length === 0)
    return 'Nothing is open for this person, so there may be nothing to close.';
  const one = `Open now: ${open.sort().join('; ')}.`;
  return open.length === 1
    ? one
    : `${one} Factorial decides which one this closes: to close a certain one, use action update with its id.`;
}

/**
 * One line on the shifts that somebody has not clocked out of, or nothing.
 * `seen` gets a line for each of them, to compare a preview by.
 */
export async function openAlready(employeeId: Id, seen: string[] = []): Promise<string> {
  const open = await openLines(employeeId);
  if (!open) return 'Whether a shift was already open could not be read: look at status.';
  if (open.length === 0) return '';
  seen.push(...open);
  const one = open.length === 1;
  return (
    `There ${one ? 'was already an open shift' : `were already ${open.length} open shifts`}: ${open.join('; ')}. ` +
    `Nobody clocked out of ${one ? 'it' : 'them'}, so look at status before you count ${one ? 'both' : 'them all'}.`
  );
}

/** One line on the undecided edit requests about the same day or the same shift, or nothing */
export async function requestAlreadyThere(
  wanted: Pick<CreateEditTimesheetRequestInput, 'employee_id' | 'date' | 'attendance_shift_id'>
): Promise<string> {
  const about = ({ date, attendance_shift_id: shift }: EditTimesheetRequest) =>
    shift && wanted.attendance_shift_id
      ? toId(shift) === wanted.attendance_shift_id
      : Boolean(date) && date === wanted.date;
  let found: EditTimesheetRequest[];
  try {
    const all = await inTime(listEditTimesheetRequests([wanted.employee_id], ONCE), READ_LIMIT_MS);
    // Without them one about this reads as about something else
    withField(all, wanted.date ? 'date' : 'attendance_shift_id');
    if (wanted.attendance_shift_id) withField(all, 'attendance_shift_id');
    found = all.filter(request => (request.approved ?? null) === null && about(request));
    // A decided one would be called pending
    if (found.some(({ approved }) => approved === undefined)) throw new Error('No state');
  } catch {
    return 'Whether there is already a request about this could not be read: look at list_edit_requests.';
  }
  if (found.length === 0) return '';
  const one = found.length === 1;
  const line = (request: EditTimesheetRequest) =>
    `request ${request.id}, ${quotedValue(request.request_type).slice(1, -1)}${request.date ? ` on ${request.date}` : ''} ` +
    `${clockTime(request.clock_in) ?? '?'}-${clockTime(request.clock_out) ?? '?'}`;
  return (
    `There ${one ? 'is already a request' : `are already ${found.length} requests`} about this, not decided yet: ` +
    `${found.map(line).join('; ')}. A new one does not replace ${one ? 'it' : 'them'}.`
  );
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Whether a leave takes only some hours of its day, or that Factorial does not say */
function hoursThere(leave: Leave): string {
  const { start_time, hours } = hoursOf(leave);
  if (hours) return `, ${hours} hours from ${plainLine(start_time ?? '')}`;
  return hoursUnsaid(leave) ? `, ${HOURS_UNSAID}` : '';
}

const leaveLine = (leave: Leave): string =>
  `leave ${leave.id}, ${leaveDays(leave)}` +
  `${leave.half_day ? `, half a day (${leave.half_day})` : ''}${hoursThere(leave)}, ${leave.approved ? 'approved' : 'pending'}`;

/** One line on the other leaves that a new or a changed leave shares a day with, or nothing */
export const leaveAlreadyThere = (wanted: NewLeave, changed?: Id): Promise<string> =>
  described(
    'leave',
    async () => {
      // Dates are compared as text, so one that is written in another way cannot be
      if (!DATE.test(wanted.start_on) || !DATE.test(wanted.finish_on))
        throw new Error('Not a date');
      const leaves = await listLeavesInRange(
        [wanted.employee_id],
        wanted.start_on,
        wanted.finish_on,
        ONCE
      );
      const others = leaves.filter(({ id }) => changed === undefined || toId(id) !== toId(changed));
      return { sure: leavesOnTop(others, wanted), unsure: [] };
    },
    leaveLine,
    changed === undefined ? 'new' : 'changed'
  );

/** One line on the people who may be the new employee, or nothing */
export async function employeeAlreadyThere(
  wanted: Pick<CreateEmployeeInput, 'first_name' | 'last_name' | 'email'>
): Promise<string> {
  let found: Awaited<ReturnType<typeof searchSamePerson>>;
  try {
    found = await inTime(searchSamePerson(wanted, ONCE), READ_LIMIT_MS);
  } catch {
    return 'Whether this person was already there could not be read: search for the name.';
  }
  const named = (person: Employee) => {
    const name = displayName(person);
    return name ? quotedValue(name) : 'without a name that can be read';
  };
  const line = (person: Employee) =>
    `employee ${person.id}, ${named(person)}` +
    (person.active === false ? ', not active' : leftUnsaid(person) ? `, ${goneWords(person)}` : '');
  const said = (people: Employee[], what: string, other = '') => {
    if (people.length === 0) return [];
    const more = people.length - 5;
    const who =
      people.length === 1
        ? `was already ${other ? 'another' : 'an'} employee`
        : `were already ${people.length} ${other}employees`;
    return [
      `There ${who} with this ${what}: ` +
        `${people.slice(0, 5).map(line).join('; ')}${more > 0 ? `; and ${more} more` : ''}.`,
    ];
  };
  const parts = [
    ...said(found.byEmail, 'email'),
    ...said(found.byName, 'name', found.byEmail.length > 0 ? 'other ' : ''),
  ];
  if (parts.length > 0)
    parts.push(
      'If that is the same person, a new record puts them in Factorial more than once: tell the user.'
    );
  if (found.unread.length > 0) {
    const ids = found.unread.map(person => String(person.id));
    parts.push(
      `The email or the name of ${ids.length > 1 ? 'employees' : 'employee'} ${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ` and ${ids.length - 5} more` : ''} ` +
        `is in a form that could not be compared, so look whether ${ids.length > 1 ? 'one of them' : 'that'} is the same person.`
    );
  }
  if (found.missing.length > 0)
    parts.push(
      `Factorial sent no ${found.missing.join(' and no ')} of anybody, so whether somebody with this ${found.missing.join(' or ')} was already there is not known.`
    );
  return parts.join(' ');
}

const ALIKE: Record<RecordKind | 'task', string> = {
  task: 'with this name in this project',
  team: 'with this name',
  location: 'with this name',
  'work area': 'with this name at this location',
  project: 'with this name',
  training: 'with this name',
  session: 'with this name in this training',
  'job posting': 'with this title',
  candidate: 'with this email',
  'project worker': 'for this person on this project',
  application: 'of this candidate for this job posting',
  'time record': 'of this project worker',
};

/**
 * One line on the records that a new one may repeat, or nothing. After a
 * request whose result is not known, sending it again would make a second one.
 */
export const recordAlreadyThere = (
  kind: RecordKind,
  wanted: Record<string, unknown>
): Promise<string> =>
  alreadyThere(
    kind,
    async () => ({ same: await listSameRecords(kind, wanted, ONCE) }),
    kind === 'time record' && wanted.attendance_shift_id
      ? ' for this shift'
      : wanted[kind === 'session' ? 'starts_at' : 'date']
        ? ' on this day'
        : ''
  );

/**
 * The same for a person on a project, and the project worker that they are when
 * Factorial says that they are on it now: there is nothing to assign then
 */
export async function workerAlreadyThere(wanted: {
  project_id: Id;
  employee_id: Id;
}): Promise<{ note: string; assigned?: string }> {
  let assigned: string | undefined;
  const note = await alreadyThere('project worker', async () => {
    const same = await listSameRecords('project worker', wanted, ONCE);
    assigned = same.find(worker => worker.assigned)?.id;
    return { same };
  });
  return { note, assigned };
}

/** The same for a task of a project */
export const taskAlreadyThere = (wanted: { project_id: Id; name: string }): Promise<string> =>
  alreadyThere('task', async () => {
    const { same, complete } = await listSameTasks(wanted, ONCE);
    if (same.length === 0 && !complete) throw new Error('Names are missing');
    return same.length > 0 && !complete ? { same, partial: true } : { same };
  });

async function alreadyThere(
  kind: RecordKind | 'task',
  read: () => Promise<{ same: SameRecord[]; partial?: boolean }>,
  when = ''
): Promise<string> {
  const alike = `${ALIKE[kind]}${when}`;
  let found: SameRecord[];
  let partial: boolean | undefined;
  try {
    ({ same: found, partial } = await inTime(read(), READ_LIMIT_MS));
  } catch {
    return `Whether there was already a ${kind} ${alike} could not be read: look at the list.`;
  }
  if (found.length === 0) return '';
  const one = found.length === 1;
  const more = found.length - 5;
  const line = ({ id, name, state }: (typeof found)[number]) =>
    `${kind} ${plainLine(id)}${name ? `, ${quotedValue(name)}` : ''}${state ? `, ${plainLine(state)}` : ''}`;
  return (
    `There ${one ? `was already one ${alike}` : `were already ${found.length} ${alike}`}: ` +
    `${found.slice(0, 5).map(line).join('; ')}${more > 0 ? `; and ${more} more` : ''}. ` +
    `${partial ? `Not every ${kind} could be read, so there may be more. ` : ''}` +
    'If this was meant to be the same, there may now be one too many, unless the answer has the same ID: tell the user.'
  );
}
