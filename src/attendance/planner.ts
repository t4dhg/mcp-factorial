/**
 * Backfill planner for attendance shifts (registro horario).
 *
 * Everything in this module is pure: no network, no clock, no configuration.
 * The caller gathers facts from the API (worked_times, estimated_times,
 * existing shifts, approved leaves) and the planner turns them plus the
 * requested segments into an explicit list of writes and skips. Every rule is
 * a unit test in src/__tests__/unit/attendance/planner.test.ts.
 */

import { leaveDays, plainLine, quotedValue, type Id } from '../utils.js';
import { createHash } from 'node:crypto';

/**
 * Printed once on every attendance write result and preview.
 *
 * A backfilled record shows the real working day and hours on the attendance
 * sheet, while Factorial's own activity log shows it was entered later through
 * the API. Both are true at once, and neither can be altered through the API.
 * Saying so plainly stops a user believing either that the entry is hidden or
 * that the working time is wrong.
 */
const ENTRY_STAMPS =
  'Separately, Factorial stamps created_at, ' +
  'updated_at and in_source/out_source with the moment and channel of entry; those are set by ' +
  'Factorial, are visible in its activity log, and cannot be set or changed through the API.';

export const ENTRY_TIME_NOTE =
  'Declared working time is the date, clock in and clock out above, and that is what the ' +
  `attendance sheet and the hour totals show. ${ENTRY_STAMPS}`;

/** The same for one record, which can be a break: its time is in no total */
export const entryTimeNote = (workable: boolean | null | undefined): string =>
  workable === false
    ? 'This record is a break (workable: false): its time is not counted in the hours worked. ' +
      ENTRY_STAMPS
    : ENTRY_TIME_NOTE;

/** A working segment on one day, in wall-clock time at the person's location */
export interface Segment {
  clock_in: string;
  clock_out: string;
}

/** One planned shift record */
export interface PlannedWrite extends Segment {
  date: string;
}

/** What is known about one calendar day for one employee */
export interface DayFacts {
  /** worked_times.day_type: workday | saturday | sunday | bank_holiday */
  day_type: string;
  /**
   * estimated_times.expected_minutes, from the contract pattern. Null when
   * Factorial gives none for the day, which is not the same as expecting no
   * work: worked_times has a row, of type workday, also for somebody who left.
   */
  expected_minutes: number | null;
  /** worked_times.tracked_minutes */
  tracked_minutes: number;
  /** Set when Factorial has a schedule for the day but not in hours, see hoursNotCounted */
  hours_not_counted?: true;
}

/** An existing shift as the API reports it; clock_out null means still open */
export interface ExistingShift {
  date: string;
  clock_in: string;
  clock_out: string | null;
  /** False where Factorial does not count the record as work */
  workable?: boolean | null;
}

/** A shift without a start, or with a time that does not say what the clock showed */
export interface UnplacedShift {
  date: string;
  clock_in: string | null;
  clock_out: string | null;
}

/** How approved leave covers a date: all of it, a half, some minutes such as `90min`, or both of these */
export type LeaveCover = 'full' | HalfDay | `${number}min` | `${HalfDay}+${number}min`;

/** The subset of a leave record the planner needs */
export interface LeaveLike {
  start_on: string;
  /** Null while the leave has no end */
  finish_on: string | null;
  half_day: string | null;
  start_time?: string | null;
  hours_amount_in_cents?: number | null;
  approved: boolean | null;
  deleted_at: string | null;
}

/**
 * How much of the requested window the API actually returned data for. Printed
 * at the top of every audit, gaps and bulk-write preview so that a gap in the
 * data is visible before anyone reasons from it.
 */
export interface FactsCoverage {
  days_in_window: number;
  days_with_contract_data: number;
  /** Weekends and bank holidays without expected hours, which need none */
  days_off_without_data?: number;
  /** Later days without expected hours, which Factorial may not have planned yet */
  days_ahead_without_data?: number;
  /** First and last date in the window with no contract data, if any */
  first_uncovered: string | null;
  last_uncovered: string | null;
  leave_records: number;
  shift_records: number;
  review_records: number;
  /**
   * Set when the signed-off-dates read (listReviews) failed; review_records
   * is then 0 and facts.reviews is empty, not because nothing is signed off
   * but because it could not be read. Printed prominently: a plan built on
   * this may queue writes to dates that are actually signed off and will be
   * refused by Factorial.
   */
  reviews_error: string | null;
  /** Days and leaves with a value that is not known here, see notKnown */
  not_known?: string;
  /** Leave of a type that Factorial calls workable, see workableLeave */
  workable_leave?: string;
  /** What can still change these days, see stillOpen */
  still_open?: string;
  /** Set when today is one of the days: it is compared as if it were over */
  not_over?: string;
  /** Set when "today" is the computer's day, not the day at the person's location */
  clock_fallback?: string;
  /** Set when days are outside the time that the person worked there, see employmentNote */
  employment?: string;
}

export interface PlanFacts {
  /** Today's date, YYYY-MM-DD, at the employee's location when its zone is known */
  today: string;
  /** The time there, HH:MM */
  time?: string;
  /** Whose clock `today` was read from, for the message about a future day */
  zone?: string;
  /** Per-date facts; a date missing from the map has no contract data */
  days: Map<string, DayFacts>;
  /** Existing shifts within the planned dates, and of the day before, which can end after midnight */
  shifts: ExistingShift[];
  /** Shifts whose time of the day is not known, see unplacedShifts */
  unplaced?: UnplacedShift[];
  /** Approved leave cover per date, see expandLeaves */
  leaves: Map<string, LeaveCover>;
  /** For a date with leave for some hours, when each of them starts, see hoursOfLeave */
  leaveHours?: Map<string, string[]>;
  /** Dates with leave that nobody decided yet, which counts for nothing else */
  askedLeave?: Set<string>;
  /** Dates whose timesheet has been signed off; closed for writing */
  reviews: Set<string>;
  /** Every leave and shift that is still open, where the coverage names the first few */
  undecided?: string;
  /** What the reads covered; absent when the facts were not read from the API */
  coverage?: FactsCoverage;
}

/** Why a day has no expected hours though Factorial sent a row for it, see hoursNotCounted */
const NOT_IN_HOURS =
  'whose expected hours are not known: Factorial counts the day in half days or has no schedule for it';

/** The types of a day that this server knows, see DayFacts */
const DAY_TYPES: ReadonlySet<string> = new Set(['workday', 'saturday', 'sunday', 'bank_holiday']);

const isWeekend = (day: DayFacts | undefined): boolean =>
  day?.day_type === 'saturday' || day?.day_type === 'sunday';

/** A day off for everyone, on which it does not matter whether hours are expected */
export const isDayOff = (day: DayFacts | undefined): boolean =>
  isWeekend(day) || day?.day_type === 'bank_holiday';

/**
 * A weekend day on which this person does not work. Factorial expects 0 minutes
 * on one (verified live), so hours that it does expect are those of a contract
 * with work on that day.
 */
const isFreeWeekend = (day: DayFacts): boolean =>
  isWeekend(day) && !((day.expected_minutes ?? 0) > 0) && !day.hours_not_counted;

/** A day on which hours can be missing */
const isWorkday = (day: DayFacts): boolean =>
  day.day_type === 'workday' || (isWeekend(day) && !isFreeWeekend(day));

/** Measure how much of a date window the per-day facts cover */
export function measureCoverage(
  dates: string[],
  days: Map<string, DayFacts>,
  leaveRecords: number,
  shiftRecords: number,
  reviewRecords: number,
  reviewsError: string | null = null,
  today?: string
): FactsCoverage {
  const unknown = dates.filter(date => {
    const day = days.get(date);
    return (day?.expected_minutes ?? null) === null && !day?.hours_not_counted;
  });
  const worked = unknown.filter(date => !isDayOff(days.get(date)));
  const uncovered = worked.filter(date => today === undefined || date <= today);
  return {
    days_in_window: dates.length,
    days_with_contract_data: dates.length - unknown.length,
    days_off_without_data: unknown.length - worked.length,
    days_ahead_without_data: worked.length - uncovered.length,
    first_uncovered: uncovered[0] ?? null,
    last_uncovered: uncovered.length > 0 ? uncovered[uncovered.length - 1] : null,
    leave_records: leaveRecords,
    shift_records: shiftRecords,
    review_records: reviewRecords,
    reviews_error: reviewsError,
  };
}

/** One line for the header of an audit, gaps or preview */
export function formatCoverage(coverage: FactsCoverage): string {
  const day = coverage.days_in_window === 1 ? 'day' : 'days';
  const leaveRecord = coverage.leave_records === 1 ? 'leave record' : 'leave records';
  const shiftRecord = coverage.shift_records === 1 ? 'shift record' : 'shift records';
  const signedOffDay = coverage.review_records === 1 ? 'signed-off day' : 'signed-off days';
  const off = coverage.days_off_without_data ?? 0;
  const ahead = coverage.days_ahead_without_data ?? 0;
  const excused = [
    off > 0 && `${off} without it ${off === 1 ? 'is a day off' : 'are days off'}`,
    ahead > 0 && `${ahead} without it ${ahead === 1 ? 'is' : 'are'} still to come`,
  ].filter(Boolean);
  const daysOff = excused.length > 0 ? ` (${excused.join(', ')})` : '';
  const base =
    `Data read: contract data for ${coverage.days_with_contract_data} of ${coverage.days_in_window} ${day}${daysOff}, ` +
    `${coverage.leave_records} ${leaveRecord}, ${coverage.shift_records} ${shiftRecord}, ` +
    `${coverage.review_records} ${signedOffDay}.`;
  const reviewsWarning = coverage.reviews_error
    ? ` Signed-off dates could not be read (${coverage.reviews_error}); none are known here, so a ` +
      'plan below may queue writes to dates that are actually signed off and will be refused by ' +
      'Factorial.'
    : '';
  const clockWarning = coverage.clock_fallback ? ` ${coverage.clock_fallback}` : '';
  const open = coverage.still_open ? ` ${coverage.still_open}` : '';
  const notKnownHere = coverage.not_known ? ` ${coverage.not_known}` : '';
  const notOver = coverage.not_over ? ` ${coverage.not_over}` : '';
  const employment = coverage.employment ? ` ${coverage.employment}` : '';
  const workable = coverage.workable_leave ? ` ${coverage.workable_leave}` : '';
  const warnings = `${employment}${notKnownHere}${workable}${reviewsWarning}${clockWarning}${notOver}${open}`;
  if (coverage.first_uncovered === null) return `${base}${warnings}`;
  return (
    `${base} Days without contract data (${coverage.first_uncovered} to ${coverage.last_uncovered}) ` +
    'have no expected hours, and log_range never writes them; they are usually before the start or after the end of ' +
    `employment. If that is not the case here, the read is incomplete and the result must not be trusted.${warnings}`
  );
}

export interface RangeRequest {
  mode: 'range';
  employee_id: Id;
  dates: string[];
  segments: Segment[];
  skip_leave: boolean;
  /** Vary each written time by up to this many minutes, deterministically per record */
  jitter_minutes?: number;
  /** Shift each whole day by up to this many minutes, deterministically per day */
  variation_minutes?: number;
  /** Dates inside the range to leave alone, for days not worked */
  exclude_dates?: string[];
}

export interface DaysRequest {
  mode: 'days';
  employee_id: Id;
  days: Array<{ date: string; segments: Segment[] }>;
  skip_leave: boolean;
  /** Vary each written time by up to this many minutes, deterministically per record */
  jitter_minutes?: number;
  /** Shift each whole day by up to this many minutes, deterministically per day */
  variation_minutes?: number;
}

export type PlanRequest = RangeRequest | DaysRequest;

export type SkipReason =
  | 'future_date'
  | 'weekend'
  | 'bank_holiday'
  | 'not_workable'
  | 'no_contract_data'
  | 'on_leave'
  | 'half_day_leave'
  | 'hours_on_leave'
  | 'signed_off'
  | 'excluded';

export interface SkippedDay {
  date: string;
  reason: SkipReason;
  detail?: string;
}

export interface SkippedSegment extends Segment {
  date: string;
  reason: 'overlaps_existing';
  detail: string;
}

export interface BackfillPlan {
  writes: PlannedWrite[];
  skippedDays: SkippedDay[];
  skippedSegments: SkippedSegment[];
  /** Shifts still open that began the day before a written one, and may go on into it */
  openBefore: ExistingShift[];
  /** Shifts on a written day or the day before it that the records may overlap, and nobody can tell */
  unplaced: UnplacedShift[];
  /**
   * Written days that already hold other shifts, on top of which the records
   * come. `minutes` is the whole day, or null when a shift there has not ended
   * or does not count as work.
   */
  alongside: Array<{ date: string; existing: string[]; minutes: number | null }>;
  /**
   * Written days for which Factorial counts more than the shifts with that date
   * add up to: a shift can count for another day than its own (reference_date).
   */
  counted: Array<{ date: string; tracked: number; dated: number; after: number }>;
  /** Written days that would not hold what is expected, with the leave and the holiday taken off */
  unlikeContract: Array<{ date: string; expected: number; after: number }>;
  /** The records that end after now, and the sentence that says so; empty when all of it is past */
  ahead: { records: PlannedWrite[]; now: string };
  /** Written days that approved leave covers, or a part of them */
  onLeave: Array<{ date: string; cover: LeaveCover; hours: string[] }>;
  /** Written days that are a bank holiday, which only log_days writes on */
  holidays: string[];
  /** Written weekend days on which the contract expects hours, for a pattern that covers a range */
  weekends: string[];
  totals: { days: number; records: number; minutes: number };
}

export interface Gap {
  date: string;
  expected_minutes: number;
  tracked_minutes: number;
  missing_minutes: number;
  half_day_leave: 'beggining_of_day' | 'end_of_day' | null;
  /** Set on a day with leave for some hours: missing_minutes leaves them out */
  leave_minutes?: number;
  /**
   * The timesheet for this date has been signed off and is closed for
   * writing. log_range and log_days both skip it (daySkipReason's signed_off
   * rule); only create_edit_request can reach it. Still reported as a gap,
   * since the hours are genuinely missing, but the caller must not be told
   * to fill it the same way as an open date.
   */
  signed_off: boolean;
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const END_OF_DAY = 24 * 60;

/**
 * A day whose tracked minutes are within this distance of the expected minutes
 * counts as complete. Real clock-ins are never exact, and jittered backfills
 * are deliberately not, so a strict comparison would flag nearly every day.
 */
export const DEFAULT_TOLERANCE_MINUTES = 15;

/** A preview gives each record a line up to this many; above it, days with the same times share one */
export const PREVIEW_FULL_LIST_MAX = 62;
/** Days named individually in the overlap-skip summary before it gives a count */
const PREVIEW_SKIP_DAYS_MAX = 10;

/** Parse "HH:MM" into minutes since midnight; anything else is rejected */
export function parseHHMM(value: string): number {
  const match = HHMM.exec(value);
  if (!match) {
    throw new Error(`Time ${quotedValue(value)} must be HH:MM in 24-hour time`);
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * A time of the clock as Factorial may write it, as "HH:MM": with seconds, or
 * on the placeholder day of open shifts, `2000-01-01T09:00:00.000Z`, where the
 * Z can also be written +00:00. Anything
 * else comes back as it is: what a time with an offset says on the clock at
 * the person's location is not known here.
 */
export function clockOfRecord(time: string): string {
  const match =
    /^((?:[01]\d|2[0-3]):[0-5]\d):\d{2}(?:\.\d+)?$/.exec(time) ??
    /^2000-01-01T((?:[01]\d|2[0-3]):[0-5]\d)(?::\d{2}(?:\.\d+)?)?(?:Z|\+00:00)$/.exec(time);
  return match ? match[1] : time;
}

/** 09:00 for 2000-01-01T09:00:00Z, and its seconds only when there are any */
export function shownTime(time: string): string {
  const clock = clockOfRecord(time);
  const seconds = /\d:\d{2}(:(?!00)\d{2})/.exec(time)?.[1] ?? '';
  return clock === time ? time : clock + seconds;
}

/** A shift in a sentence: its day and its times */
export function shiftLine(shift: {
  date: string;
  clock_in: string | null;
  clock_out: string | null;
}): string {
  const [start, end] = [shift.clock_in, shift.clock_out].map(time => time && shownTime(time));
  return plainLine(`${shift.date} ${start ?? '?'}-${end ?? 'open'}`);
}

/** True when two [start, end) intervals share any time; touching does not count */
export function intervalsOverlap(a: [number, number], b: [number, number]): boolean {
  return a[0] < b[1] && b[0] < a[1];
}

export function assertDate(value: string): void {
  const match = DATE.exec(value);
  const parsed = match ? Date.parse(`${value}T00:00:00Z`) : NaN;
  if (!match || Number.isNaN(parsed)) {
    throw new Error(`Date "${value}" must be YYYY-MM-DD`);
  }
  // Date.parse silently rolls an impossible date (2026-02-30) over into the
  // next valid one (2026-03-02). A rolled-over date must be rejected, not
  // written to a different day than the caller typed: reparse the accepted
  // instant and compare it against the three numbers actually given.
  const rolled = new Date(parsed);
  const [year, month, day] = value.split('-').map(Number);
  if (
    rolled.getUTCFullYear() !== year ||
    rolled.getUTCMonth() !== month - 1 ||
    rolled.getUTCDate() !== day
  ) {
    throw new Error(`Date "${value}" does not exist`);
  }
}

/**
 * Turn a local day and wall-clock time into a Date in the zone the
 * server runs in, which is the zone `formatLocalIso` stamps an offset from.
 *
 * This exists so a person who forgot to clock can say when they actually
 * started or stopped. The declared moment is what Factorial records as the
 * working time; the moment of the API call is recorded separately by Factorial
 * as created_at and cannot be set through the API.
 */
export function declaredMoment(date: string, time: string): Date {
  assertDate(date);
  const minutes = parseHHMM(time);
  const [year, month, day] = date.split('-').map(Number);
  return new Date(year, month - 1, day, Math.floor(minutes / 60), minutes % 60, 0, 0);
}

/** The most days that one call reads or plans: five years, more than the hours of anybody have to be kept */
const MOST_DAYS = 5 * 366;

/** Every date of a window that somebody asked for. A mistyped year would make it hundreds of thousands */
export function daysOfWindow(start: string, end: string): string[] {
  assertDate(start);
  assertDate(end);
  const days = (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1;
  if (days > MOST_DAYS) {
    throw new Error(
      `${start} to ${end} is ${days} days, and one call takes at most ${MOST_DAYS}, which is five years. ` +
        'Nothing was read or written. Check the years, or ask for a part at a time.'
    );
  }
  return enumerateDates(start, end);
}

/** Every date from start to end inclusive */
export function enumerateDates(start: string, end: string): string[] {
  assertDate(start);
  assertDate(end);
  if (start > end) {
    throw new Error(`start_on ${start} is after end_on ${end}`);
  }
  const dates: string[] = [];
  const cursor = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (cursor <= last) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

/**
 * Validate the segments of one day: HH:MM only, clock_in strictly before
 * clock_out, no overnight shifts, no overlap between segments.
 */
export function validateSegments(segments: Segment[]): void {
  if (segments.length === 0) {
    throw new Error('segments must contain at least one {clock_in, clock_out} entry');
  }
  const intervals = segments.map(segment => {
    const start = parseHHMM(segment.clock_in);
    const end = parseHHMM(segment.clock_out);
    if (end < start) {
      throw new Error(
        `Segment ${segment.clock_in}-${segment.clock_out} ends before it starts. Overnight shifts ` +
          'are not supported by the bulk actions; use the create action with reference_date instead.'
      );
    }
    if (end === start) {
      throw new Error(
        `Segment ${segment.clock_in}-${segment.clock_out}: clock_in must be before clock_out`
      );
    }
    return [start, end] as [number, number];
  });
  for (let i = 0; i < intervals.length; i++) {
    for (let j = i + 1; j < intervals.length; j++) {
      if (intervalsOverlap(intervals[i], intervals[j])) {
        throw new Error(
          `Segments ${segments[i].clock_in}-${segments[i].clock_out} and ` +
            `${segments[j].clock_in}-${segments[j].clock_out} overlap each other`
        );
      }
    }
  }
}

type HalfDay = 'beggining_of_day' | 'end_of_day';

/** A cover in its parts: a half of the day, and the minutes of leaves for some hours */
export function partsOf(cover: LeaveCover | null | undefined): {
  half: HalfDay | null;
  minutes: number;
} {
  const half = (['beggining_of_day', 'end_of_day'] as const).find(part => cover?.startsWith(part));
  return { half: half ?? null, minutes: Number(/(\d+)min$/.exec(cover ?? '')?.[1] ?? 0) };
}

/** A cover as a person reads it */
export function leaveText(cover: LeaveCover): string {
  const { half, minutes } = partsOf(cover);
  if (cover === 'full') return 'leave for the whole day';
  return [half && `half-day leave (${half})`, minutes && `${hours(minutes)} of leave`]
    .filter(Boolean)
    .join(' and ');
}

/** The half of the day of a leave. Factorial spells the first one wrong, and may correct that. */
function halfOf({ half_day }: LeaveLike): HalfDay | undefined {
  if (half_day === 'beginning_of_day') return 'beggining_of_day';
  return half_day === 'beggining_of_day' || half_day === 'end_of_day' ? half_day : undefined;
}

/**
 * What one leave takes of each of its days. A leave for some hours has a start
 * time and its total, in hundredths of an hour. Over several days nobody can
 * tell which day has how many, so there it counts as every other leave.
 */
function coverOf(leave: LeaveLike): LeaveCover {
  const half = halfOf(leave);
  if (half) return half;
  const hundredths = leave.hours_amount_in_cents ?? 0;
  return leave.start_time && hundredths > 0 && leave.start_on === leave.finish_on
    ? `${Math.round((hundredths * 60) / 100)}min`
    : 'full';
}

/**
 * Whether a leave of one day may be for some hours only, because Factorial did
 * not send what tells. It sends both fields with every leave, null when empty.
 */
export const hoursUnsaid = (
  leave: Pick<
    LeaveLike,
    'start_on' | 'finish_on' | 'half_day' | 'start_time' | 'hours_amount_in_cents'
  >
): boolean =>
  leave.start_on === leave.finish_on &&
  !leave.half_day &&
  (leave.start_time === undefined || leave.hours_amount_in_cents === undefined);

/** The start and the length of a leave for some hours, known by its start as in `coverOf`; else nothing */
export const hoursOf = ({
  start_time,
  hours_amount_in_cents: hundredths,
}: Pick<LeaveLike, 'start_time' | 'hours_amount_in_cents'>): {
  start_time?: string;
  hours?: number;
} =>
  start_time && hundredths && hundredths > 0
    ? { start_time: shownTime(start_time), hours: hundredths / 100 }
    : {};

/** What a question about a leave says then */
export const HOURS_UNSAID = "whether it is for some hours only is not in Factorial's answer";

/** Two leaves on one day: the hours add up, and two different halves are the whole day */
function together(one: LeaveCover, other: LeaveCover): LeaveCover {
  if (one === 'full' || other === 'full') return 'full';
  const [first, second] = [partsOf(one), partsOf(other)];
  if (first.half && second.half && first.half !== second.half) return 'full';
  const half = first.half ?? second.half;
  const minutes = first.minutes + second.minutes;
  if (!half) return `${minutes}min`;
  return minutes > 0 ? `${half}+${minutes}min` : half;
}

/** Whether a leave ends before it starts, so that nobody can tell which days it is on */
const isBackwards = ({ start_on, finish_on }: Pick<LeaveLike, 'start_on' | 'finish_on'>) =>
  Boolean(finish_on && finish_on < start_on);

/**
 * Turn leave records into a per-date cover map. Only approved, undeleted
 * leaves count; a pending (approved: null) or rejected leave does not block
 * anything. A leave with no end covers every day to `until`, the last one that
 * was asked for. One that ends before it starts is on no day, see `notKnown`.
 */
export function expandLeaves(leaves: LeaveLike[], until: string): Map<string, LeaveCover> {
  const cover = new Map<string, LeaveCover>();
  for (const leave of leaves) {
    if (leave.approved !== true || leave.deleted_at !== null || isBackwards(leave)) continue;
    const last = leave.finish_on ?? (leave.start_on > until ? leave.start_on : until);
    const kind = coverOf(leave);
    for (const date of enumerateDates(leave.start_on, last)) {
      const existing = cover.get(date);
      cover.set(date, existing === undefined ? kind : together(existing, kind));
    }
  }
  return cover;
}

/** The first few of a list, and how many more there are */
export const firstFew = (all: string[]): string =>
  all.slice(0, 5).join('; ') + (all.length > 5 ? `; and ${all.length - 5} more` : '');

/**
 * Whether 0 expected minutes of a day say nothing about its hours: Factorial counts it in half days,
 * or has nothing to count from. 0 half days are a day without work.
 */
export function hoursNotCounted(day: {
  expected_minutes: number;
  estimated_half_days?: number | null;
  source?: string | null;
  time_unit?: string | null;
}): boolean {
  if (day.expected_minutes > 0) return false;
  if (day.time_unit === 'half_day') return day.estimated_half_days !== 0;
  return day.time_unit === 'none' || day.source === 'none';
}

/**
 * What was read and is not known here, so that it is not taken for a fact: a day
 * without a type or with a new one counts as a workday, and a leave for a part of
 * the day that is not known as the whole day. `types` is null for a day without one.
 */
export function notKnown(
  types: Array<{ date: string; day_type: string | null }>,
  leaves: Array<LeaveLike & { id: number | string }>,
  uncounted: string[] = []
): string | undefined {
  const byDate = [...types].sort((a, b) => a.date.localeCompare(b.date));
  const none = byDate.filter(day => day.day_type === null).map(day => day.date);
  const other = byDate
    .filter(day => day.day_type !== null && !DAY_TYPES.has(day.day_type))
    .map(day => plainLine(`${day.date} (${day.day_type})`));
  const parts = leaves
    .filter(leave => leave.approved === true && leave.deleted_at === null)
    .filter(leave => leave.half_day && !halfOf(leave) && coverOf(leave) === 'full')
    .map(leave => plainLine(`${leaveDays(leave)} (leave ${leave.id}: ${leave.half_day})`))
    .sort();
  const unsized = leaves
    .filter(leave => leave.approved === true && leave.deleted_at === null)
    .filter(hoursUnsaid)
    .map(leave => plainLine(`${leaveDays(leave)} (leave ${leave.id})`))
    .sort();
  const backwards = leaves
    .filter(leave => leave.approved === true && leave.deleted_at === null)
    .filter(isBackwards)
    .map(leave => plainLine(`leave ${leave.id} from ${leave.start_on} to ${leave.finish_on}`))
    .sort();
  const sentences = [
    backwards.length > 0 &&
      `Approved leave that ends before it starts: ${firstFew(backwards)}. Which days it is for ` +
        'is not known, so it counts on none here. Look at it in Factorial before you write on days near it.',
    uncounted.length > 0 &&
      `Factorial gives 0 expected minutes for ${firstFew([...uncounted].sort())}, ` +
        'but counts these days in half days or has no schedule for them. So the hours that are ' +
        'expected there are not known, and whether any are missing cannot be told.',
    none.length > 0 &&
      `Factorial does not say whether these are workdays or bank holidays: ${firstFew(none)}. ` +
        'Here they count as workdays with no hours tracked. Check them before you write.',
    other.length > 0 &&
      `Days of a type that is not known here: ${firstFew(other)}. gaps leaves them out, and ` +
        'audit and log_range take them as workdays. Check them before you write.',
    parts.length > 0 &&
      `Leave for a part of the day that is not known here: ${firstFew(parts)}. Each of ` +
        'those days counts as a whole day of leave.',
    unsized.length > 0 &&
      `Factorial did not send whether leave is for some hours only: ${firstFew(unsized)}. It ` +
        'counts as whole days of leave here. Look at it in Factorial before you call a day free or complete.',
  ].filter(Boolean);
  return sentences.length > 0 ? sentences.join(' ') : undefined;
}

/**
 * Approved leave of a type that Factorial calls workable. What it means for the
 * hours of the day is not in the reference, and was not seen on a real account.
 */
export function workableLeave(
  leaves: Array<LeaveLike & { id: number | string; leave_type_id?: number | string | null }>,
  workableTypes: ReadonlySet<string>
): string | undefined {
  const named = leaves
    .filter(leave => leave.approved === true && leave.deleted_at === null && !isBackwards(leave))
    .filter(leave => workableTypes.has(String(leave.leave_type_id)))
    .map(leave => plainLine(`${leaveDays(leave)} (leave ${leave.id})`))
    .sort();
  if (named.length === 0) return undefined;
  return (
    `Leave of a type that Factorial calls workable, which can be work somewhere else: ${firstFew(named)}. ` +
    'It counts as leave here, so the hours that it covers are never shown as missing. Whether they were worked, only the person can say.'
  );
}

/** Leave that nobody decided yet or that has no end, and shifts that nobody closed: the days do not show it */
export function stillOpen(
  leaves: Array<LeaveLike & { id: number | string }>,
  shifts: Array<UnplacedShift & Pick<ExistingShift, 'workable'>>,
  listed: (all: string[]) => string = firstFew
): string | undefined {
  const named = (some: typeof leaves) =>
    some
      .filter(leave => leave.deleted_at === null)
      .sort(
        (a, b) => a.start_on.localeCompare(b.start_on) || String(a.id).localeCompare(String(b.id))
      )
      .map(leave => {
        const cover = coverOf(leave);
        return plainLine(
          `${leaveDays(leave)}${cover === 'full' ? '' : `, ${leaveText(cover)}`} (leave ${leave.id})`
        );
      });
  const asked = named(leaves.filter(leave => leave.approved === null));
  const endless = named(leaves.filter(leave => leave.approved && leave.finish_on === null));
  const open = shifts.filter(shift => shift.clock_in !== null && shift.clock_out === null);
  const starts = (some: typeof open) =>
    some.map(shift => plainLine(`${shift.date} from ${shift.clock_in}`)).sort();
  const unclosed = starts(open.filter(shift => shift.workable !== false));
  const breaks = starts(open.filter(shift => shift.workable === false));
  const parts = [
    asked.length > 0 &&
      `Leave asked for and not decided yet: ${listed(asked)}. Here it does not count as leave.`,
    endless.length > 0 &&
      `Approved leave without an end date: ${listed(endless)}. Each counts on every day from its start, so check that it still goes on.`,
    unclosed.length > 0 &&
      `Shifts without a clock-out: ${listed(unclosed)}. Their hours may be missing from the tracked time.`,
    breaks.length > 0 &&
      `Breaks without an end: ${listed(breaks)}. What was worked after them may not be on record.`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : undefined;
}

/** The approved leaves for some hours of each date, as `1h30 from 09:00`, in the order of the day */
export function hoursOfLeave(leaves: LeaveLike[]): Map<string, string[]> {
  const all = new Map<string, string[]>();
  const minutesOff = (leave: LeaveLike) => partsOf(coverOf(leave)).minutes;
  const starts = (leave: LeaveLike) =>
    /(?:^|T| )((?:[01]\d|2[0-3]):[0-5]\d)/.exec(leave.start_time ?? '')?.[1] ?? '';
  const inOrder = [...leaves].sort(
    (a, b) => starts(a).localeCompare(starts(b)) || minutesOff(a) - minutesOff(b)
  );
  for (const leave of inOrder) {
    if (leave.approved !== true || leave.deleted_at !== null) continue;
    const minutes = minutesOff(leave);
    if (minutes === 0) continue;
    const start = starts(leave) || 'a time that cannot be read';
    all.set(leave.start_on, [
      ...(all.get(leave.start_on) ?? []),
      `${hours(minutes)} from ${start}`,
    ]);
  }
  return all;
}

function daySkipReason(date: string, request: PlanRequest, facts: PlanFacts): SkippedDay | null {
  if (date > facts.today) {
    return {
      date,
      reason: 'future_date',
      detail: `today is ${facts.today} in ${facts.zone ?? 'the zone of the machine running the server'}`,
    };
  }
  if (request.mode === 'range' && request.exclude_dates?.includes(date)) {
    return { date, reason: 'excluded', detail: 'listed in exclude_dates' };
  }
  // Applies in both modes. A signed-off date refuses a write whatever the
  // calendar says about it, so log_days must not bypass this the way it
  // deliberately bypasses the weekend and holiday rules.
  if (facts.reviews.has(date)) {
    return {
      date,
      reason: 'signed_off',
      detail: 'the timesheet for this date has been signed off and is closed for writing',
    };
  }
  const day = facts.days.get(date);
  if (request.mode === 'range') {
    if (day && isFreeWeekend(day)) return { date, reason: 'weekend' };
    if (day?.day_type === 'bank_holiday') {
      return { date, reason: 'bank_holiday' };
    }
    // A date the API said nothing about is not a fact about the contract, so
    // it gets its own reason: the planner must never present a gap in the
    // data as a day that was not workable.
    if (!day || day.expected_minutes === null) {
      if (day?.hours_not_counted && request.skip_leave && facts.leaves.get(date) === 'full') {
        return { date, reason: 'on_leave', detail: 'approved leave' };
      }
      return {
        date,
        reason: 'no_contract_data',
        detail: day?.hours_not_counted
          ? NOT_IN_HOURS
          : 'Factorial gives no expected hours for this date',
      };
    }
    if (day.expected_minutes <= 0) {
      return { date, reason: 'not_workable', detail: 'contract expects 0 minutes' };
    }
  }
  if (request.skip_leave) {
    const cover = facts.leaves.get(date);
    if (cover && wholeDayOff(facts.days.get(date), cover)) {
      return { date, reason: 'on_leave', detail: 'approved leave' };
    }
    if (cover && partsOf(cover).minutes > 0 && request.mode === 'range') {
      return {
        date,
        reason: 'hours_on_leave',
        detail: `approved: ${leaveText(cover)}; write the hours that were worked with log_days`,
      };
    }
    if (cover && request.mode === 'range') {
      return {
        date,
        reason: 'half_day_leave',
        detail: `approved half-day leave (${cover}); write it with log_days if the other half was worked`,
      };
    }
  }
  return null;
}

/** Whether a shift ends on the day after its date */
const endsNextDay = (shift: ExistingShift): boolean =>
  shift.clock_out !== null && parseHHMM(shift.clock_out) < parseHHMM(shift.clock_in);

/** A shift's times. Factorial leaves one that is not workable out of the hours of the day (verified live). */
export const shiftTimes = (
  shift: Pick<ExistingShift, 'clock_in' | 'clock_out' | 'workable'>
): string =>
  `${shift.clock_in}-${shift.clock_out ?? 'open'}` +
  (shift.workable === false ? ' (not counted as work)' : '');

/** How long the shifts that count as work lasted, or null when one is open */
const minutesOf = (shifts: ExistingShift[]): number | null =>
  shifts.reduce<number | null>((sum, shift) => {
    if (sum === null || shift.workable === false) return sum;
    if (shift.clock_out === null) return null;
    const end = parseHHMM(shift.clock_out) + (endsNextDay(shift) ? END_OF_DAY : 0);
    return sum + end - parseHHMM(shift.clock_in);
  }, 0);

const ASK_IF_MEANT =
  'A shift is a record of hours that were worked. Ask the person whether this is meant.';

/** How sure it is: on the clock of another zone the shift can be over */
const aheadOf = (now: string, unsure?: boolean): string =>
  unsure
    ? `Perhaps not worked yet: the zone of the person's location is not known, and it is ${now}`
    : `Not worked yet: it is ${now}`;

/**
 * A time that a change leaves as it is in its shift, or nothing when it cannot
 * be read. When the change moves the shift to another day, a time with a day of
 * its own would hold it on the old one.
 */
export function keptTime(
  time: string | null | undefined,
  from: string | null | undefined,
  to: string | undefined
): string | undefined {
  const clock = clockOfRecord(time ?? '');
  if (HHMM.test(clock)) return clock;
  if (!clock.includes('T') || Number.isNaN(Date.parse(clock))) return undefined;
  return to === undefined || to === from ? clock : clock.slice(11, 16);
}

/** What to say of a shift that is written before it is over; empty when it is not known to be */
export function notWorkedYet(
  clock: { today: string; time: string; zone: string; fallback?: boolean },
  /** The same moment as the clock, for a time that is given with its offset */
  now: Date,
  shift: { date: string; clock_in?: string | null; clock_out?: string | null }
): string {
  const [start, end] = [shift.clock_in, shift.clock_out].map(t => (t ? clockOfRecord(t) : ''));
  const last = end || start;
  const isMoment = last.includes('T');
  let ahead: boolean;
  if (isMoment) {
    ahead = Date.parse(last) > now.getTime();
  } else if (last === '') {
    // Without a time, only a day that has not begun is known to be ahead
    ahead = shift.date > clock.today;
  } else {
    if (!HHMM.test(last)) return '';
    const began = start.includes('T') ? start.slice(11, 16) : start;
    const nextDay = HHMM.test(began) && end !== '' && end < began;
    const day = nextDay ? dayAfter(shift.date) : shift.date;
    ahead = `${day} ${last}` > `${clock.today} ${clock.time}`;
  }
  if (!ahead) return '';
  const when = aheadOf(
    `${clock.today} ${clock.time} in ${clock.zone}`,
    clock.fallback && !isMoment
  );
  return `${when}, and this shift ${end ? 'ends' : 'starts'} later. ${ASK_IF_MEANT}`;
}

export function dayBefore(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

const dayAfter = (date: string): string => {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
};

/** The shifts of which it is not known what part of the day they take */
export const unplacedShifts = (shifts: UnplacedShift[]): UnplacedShift[] =>
  shifts.filter(
    ({ clock_in, clock_out }) =>
      !HHMM.test(clock_in ?? '') || (clock_out !== null && !HHMM.test(clock_out))
  );

const timesOf = ({ date, clock_in, clock_out }: UnplacedShift): string =>
  plainLine(`${date} ${clock_in ?? '?'}-${clock_out ?? 'open'}`);

function existingIntervals(shifts: ExistingShift[], date: string): Array<[number, number, string]> {
  const yesterday = dayBefore(date);
  const fromYesterday = shifts
    .filter(shift => shift.date === yesterday && HHMM.test(shift.clock_in))
    .filter(shift => HHMM.test(shift.clock_out ?? '') && endsNextDay(shift))
    .map((shift): [number, number, string] => [
      0,
      parseHHMM(shift.clock_out as string),
      `${shiftTimes(shift)} of ${yesterday}`,
    ]);
  const today = shifts
    .filter(shift => shift.date === date)
    .map((shift): [number, number, string] => {
      let start: number;
      let end: number;
      try {
        start = parseHHMM(shift.clock_in);
        end = shift.clock_out === null ? END_OF_DAY : parseHHMM(shift.clock_out);
      } catch {
        throw new Error(
          `An existing shift on ${date} has times the planner cannot read ` +
            `(${plainLine(`${shift.clock_in}-${shift.clock_out ?? 'open'}`)}), so nothing was written. ` +
            'The record itself may be right: do not change or delete it for this. ' +
            'Leave that day out, or look at it in Factorial.'
        );
      }
      // An overnight existing shift (clock_out before clock_in) occupies to end of day.
      if (end < start) end = END_OF_DAY;
      return [start, end, shiftTimes(shift)];
    });
  return [...fromYesterday, ...today];
}

function formatHHMM(minutes: number): string {
  const clamped = Math.max(0, Math.min(END_OF_DAY - 1, minutes));
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
}

/** Deterministic integer in [-magnitude, magnitude] derived from the record's identity */
function deterministicOffset(seed: string, magnitude: number): number {
  if (magnitude <= 0) return 0;
  const digest = createHash('sha256').update(seed).digest();
  const value = digest.readUInt32BE(0) % (2 * magnitude + 1);
  return value - magnitude;
}

/**
 * Apply per-record variation to a day's segments. Nobody clocks in at exactly
 * 09:00 every day, so a month of identical times is the one pattern a real
 * registro never shows. The variation is derived from a hash of the employee,
 * the date and the segment, so re-planning the same request yields the same
 * times: the preview shows exactly what will be written, the confirmation
 * token binds to it, and a retry after a partial failure recognises its own
 * earlier writes. Segments never cross each other or midnight.
 *
 * Both ends of a segment move by the same offset, so the day's total is
 * unchanged and an audit of a jittered backfill reads complete at any
 * tolerance. Only where a segment would otherwise run into its neighbour or
 * past midnight is an end clamped, and then that segment shrinks by at most
 * the magnitude.
 */
export function jitterSegments(
  employeeId: Id,
  date: string,
  segments: Segment[],
  magnitude: number
): Segment[] {
  if (magnitude <= 0) return segments;
  const ordered = [...segments].sort((a, b) => parseHHMM(a.clock_in) - parseHHMM(b.clock_in));
  const result: Segment[] = [];
  let previousEnd = -Infinity;
  ordered.forEach((segment, index) => {
    const baseStart = parseHHMM(segment.clock_in);
    const baseEnd = parseHHMM(segment.clock_out);
    const nextStart =
      index + 1 < ordered.length ? parseHHMM(ordered[index + 1].clock_in) : Infinity;
    const offset = deterministicOffset(`${employeeId}|${date}|${index}`, magnitude);
    let start = baseStart + offset;
    let end = baseEnd + offset;
    // Never start before the previous segment ended, never end after the next one may start.
    start = Math.max(start, previousEnd, 0);
    end = Math.min(end, nextStart - magnitude - 1, END_OF_DAY - 1);
    if (end <= start) {
      start = baseStart;
      end = baseEnd;
    }
    previousEnd = end;
    result.push({ clock_in: formatHHMM(start), clock_out: formatHHMM(end) });
  });
  return result;
}

/**
 * Shift a whole day by one offset, so the start time drifts from day to day.
 *
 * This is the variation `jitter_minutes` cannot produce. Jitter moves each
 * segment of a day independently around the pattern, which varies the shape of
 * a day but leaves every day starting near the same time. Reconstructed
 * records that all begin at 09:00 give themselves away; this moves the whole
 * day together, so the pattern within it survives intact.
 *
 * Deterministic from the employee and the date, so the preview, the token and
 * any retry all agree. Compose it before jitter, never after.
 */
export function varySegments(
  employeeId: Id,
  date: string,
  segments: Segment[],
  magnitude: number
): Segment[] {
  if (magnitude <= 0) return segments;
  const ordered = [...segments].sort((a, b) => parseHHMM(a.clock_in) - parseHHMM(b.clock_in));
  const offset = deterministicOffset(`variation|${employeeId}|${date}`, magnitude);
  const earliest = parseHHMM(ordered[0].clock_in);
  const latest = parseHHMM(ordered[ordered.length - 1].clock_out);
  // Clamp the whole day rather than any single segment, so the offset stays
  // uniform and no segment changes length.
  const applied = Math.max(-earliest, Math.min(offset, END_OF_DAY - 1 - latest));
  return ordered.map(segment => ({
    clock_in: formatHHMM(parseHHMM(segment.clock_in) + applied),
    clock_out: formatHHMM(parseHHMM(segment.clock_out) + applied),
  }));
}

/**
 * Build the plan. Skip reasons are evaluated in the documented order and the
 * first match wins. Explicit days skip the weekday, holiday and workability
 * rules on purpose: migration must be able to write a Saturday someone worked.
 */
export function buildBackfillPlan(request: PlanRequest, facts: PlanFacts): BackfillPlan {
  const requested: Array<{ date: string; segments: Segment[] }> =
    request.mode === 'range'
      ? request.dates.map(date => ({ date, segments: request.segments }))
      : request.days;

  if (request.mode === 'range') {
    validateSegments(request.segments);
  } else {
    const seen = new Set<string>();
    for (const day of request.days) {
      assertDate(day.date);
      if (seen.has(day.date)) {
        throw new Error(`Date ${day.date} appears more than once in days`);
      }
      seen.add(day.date);
      validateSegments(day.segments);
    }
  }

  const writes: PlannedWrite[] = [];
  const skippedDays: SkippedDay[] = [];
  const skippedSegments: SkippedSegment[] = [];
  const writtenDates = new Set<string>();
  let minutes = 0;

  for (const { date, segments } of requested) {
    const skip = daySkipReason(date, request, facts);
    if (skip) {
      skippedDays.push(skip);
      continue;
    }
    const existing = existingIntervals(facts.shifts, date);
    // Variation moves the whole day; jitter then varies segments inside it.
    const varied = varySegments(
      request.employee_id,
      date,
      segments,
      request.variation_minutes ?? 0
    );
    const planned = jitterSegments(request.employee_id, date, varied, request.jitter_minutes ?? 0);
    for (const segment of planned) {
      const interval: [number, number] = [
        parseHHMM(segment.clock_in),
        parseHHMM(segment.clock_out),
      ];
      const clash = existing.find(([start, end]) => intervalsOverlap(interval, [start, end]));
      if (clash) {
        skippedSegments.push({
          date,
          ...segment,
          reason: 'overlaps_existing',
          detail: `overlaps existing ${clash[2]}`,
        });
        continue;
      }
      writes.push({ date, ...segment });
      writtenDates.add(date);
      minutes += interval[1] - interval[0];
    }
  }

  const alongside = [...writtenDates].sort().flatMap(date => {
    const existing = facts.shifts.filter(shift => shift.date === date);
    if (existing.length === 0) return [];
    const all = [...existing, ...writes.filter(write => write.date === date)];
    return [
      {
        date,
        existing: existing.map(shiftTimes).sort(),
        // A sum without a shift of that day would be too low
        minutes: facts.unplaced?.some(shift => shift.date === date) ? null : minutesOf(all),
      },
    ];
  });

  const counted: BackfillPlan['counted'] = [];
  const unlikeContract: BackfillPlan['unlikeContract'] = [];
  for (const date of [...writtenDates].sort()) {
    const day = facts.days.get(date);
    // Nobody knows yet how long an open shift will be, nor whether its hours are counted already
    const open = facts.shifts.some(shift => shift.date === date && shift.clock_out === null);
    if (!day || open) continue;
    const tracked = day.tracked_minutes;
    const after = tracked + (minutesOf(writes.filter(write => write.date === date)) ?? 0);
    const dated = minutesOf(facts.shifts.filter(shift => shift.date === date)) ?? 0;
    // A shift whose time cannot be read is named by itself
    if (
      tracked - dated > DEFAULT_TOLERANCE_MINUTES &&
      !facts.unplaced?.some(shift => shift.date === date)
    )
      counted.push({ date, tracked, dated, after });
    if (day.expected_minutes === null || day.hours_not_counted || !DAY_TYPES.has(day.day_type))
      continue;
    const cover = facts.leaves.get(date) ?? null;
    // Hours on a day that is free are what log_days is for, and leave is named by itself
    if (wholeDayOff(day, cover) || day.day_type === 'bank_holiday' || isFreeWeekend(day)) continue;
    const expected = owedWithLeave(day.expected_minutes, cover);
    if (Math.abs(after - expected) > DEFAULT_TOLERANCE_MINUTES)
      unlikeContract.push({ date, expected, after });
  }

  const onLeave = [...writtenDates].sort().flatMap(date => {
    const cover = facts.leaves.get(date);
    return cover ? [{ date, cover, hours: facts.leaveHours?.get(date) ?? [] }] : [];
  });

  const holidays = [...writtenDates]
    .filter(date => facts.days.get(date)?.day_type === 'bank_holiday')
    .sort();

  // The days of log_days are named one by one by who asks for them
  const weekends =
    request.mode === 'range'
      ? [...writtenDates].filter(date => isWeekend(facts.days.get(date))).sort()
      : [];

  const { today, time = '24:00', zone = 'the zone of the machine running the server' } = facts;

  return {
    writes,
    alongside,
    counted,
    unlikeContract,
    onLeave,
    holidays,
    weekends,
    // A later day is skipped above. Not in the fingerprint: with time, this only gets shorter
    ahead: {
      records: writes.filter(write => write.date === today && write.clock_out > time),
      now: aheadOf(`${today} ${time} in ${zone}`, facts.coverage?.clock_fallback !== undefined),
    },
    skippedDays,
    skippedSegments,
    openBefore: facts.shifts.filter(
      shift =>
        shift.clock_out === null &&
        HHMM.test(shift.clock_in) &&
        [...writtenDates].some(date => dayBefore(date) === shift.date)
    ),
    unplaced: (facts.unplaced ?? []).filter(
      ({ date }) => writtenDates.has(date) || writtenDates.has(dayAfter(date))
    ),
    totals: { days: writtenDates.size, records: writes.length, minutes },
  };
}

/**
 * Stable digest of who and what a plan writes, including the note stored on
 * every record, and of what else the preview shows: the other shifts and the
 * leave on the written days, the open shifts of the day before, and the shifts
 * that cannot be placed. The confirmation token is bound to it.
 */
export function planFingerprint(
  employeeId: Id,
  writes: PlannedWrite[],
  observations?: string,
  {
    alongside,
    counted = [],
    onLeave,
    holidays = [],
    openBefore,
    unplaced,
    said = [],
  }: Pick<BackfillPlan, 'alongside' | 'onLeave' | 'openBefore' | 'unplaced'> & {
    counted?: BackfillPlan['counted'];
    holidays?: string[];
    /** What the preview says of the person and the days, such as a last day */
    said?: (string | undefined)[];
  } = {
    alongside: [],
    onLeave: [],
    openBefore: [],
    unplaced: [],
  }
): string {
  const canonical = [
    ...writes.map(w => `${w.date} ${w.clock_in} ${w.clock_out}`).sort(),
    ...alongside.map(day => `${day.date} holds ${day.existing.join(' ')}`),
    ...counted.map(day => `${day.date} counts ${day.tracked}`),
    ...onLeave.map(day => `${day.date} is on leave ${[day.cover, ...day.hours].join(', ')}`),
    ...holidays.map(date => `${date} is a holiday`),
    ...openBefore.map(shift => `${shift.date} ${shift.clock_in} is open`).sort(),
    ...unplaced.map(shift => `${timesOf(shift)} is not placed`).sort(),
    ...said.filter(Boolean),
  ].join('\n');
  return createHash('sha256')
    .update(`${employeeId}\n${observations ?? ''}\n${canonical}`)
    .digest('hex');
}

/** What a day with leave for a part of it still asks for; the contract pattern does not know leave */
export function owedWithLeave(expected: number, cover: LeaveCover | null): number {
  const { half, minutes } = partsOf(cover);
  return Math.max(0, (half ? Math.round(expected / 2) : expected) - minutes);
}

/** The minutes that a day still asks for; below 0 when more were tracked */
const lacking = (day: DayFacts, cover: LeaveCover | null): number =>
  (cover === 'full' ? 0 : owedWithLeave(day.expected_minutes ?? 0, cover)) - day.tracked_minutes;

/** Whether leave takes the whole day: by itself, or because its hours are all that the day asks for */
const wholeDayOff = (day: DayFacts | undefined, cover: LeaveCover | null | undefined): boolean => {
  const expected = day?.expected_minutes ?? 0;
  return (
    cover === 'full' || (Boolean(cover) && expected > 0 && owedWithLeave(expected, cover!) <= 0)
  );
};

/** The days a search for gaps had to judge, and on how many of them the expected hours are known */
export interface JudgedDays {
  workdays: number;
  known: number;
}

/** Count the workdays up to today without full-day leave, and those with expected hours */
export function countJudgedDays(dates: string[], facts: PlanFacts): JudgedDays {
  const workdays = dates.filter(date => {
    const day = facts.days.get(date);
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    // A day of a type that is not known here is no gap either, see computeGaps
    const off = day ? !isWorkday(day) : weekday === 0 || weekday === 6;
    return date <= facts.today && !off && !wholeDayOff(day, facts.leaves.get(date));
  });
  const known = workdays.filter(date => (facts.days.get(date)?.expected_minutes ?? null) !== null);
  return { workdays: workdays.length, known: known.length };
}

/**
 * Workdays up to today where the contract expects more than was tracked and no
 * full-day leave applies. Future dates are left out, since log_range would
 * refuse them anyway.
 */
export function computeGaps(facts: PlanFacts, toleranceMinutes = DEFAULT_TOLERANCE_MINUTES): Gap[] {
  const gaps: Gap[] = [];
  for (const [date, day] of [...facts.days.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (date > facts.today) continue;
    if (!isWorkday(day)) continue;
    if (day.expected_minutes === null) continue;
    const cover = facts.leaves.get(date) ?? null;
    const missing = lacking(day, cover);
    if (missing <= toleranceMinutes) continue;
    gaps.push({
      date,
      expected_minutes: day.expected_minutes,
      tracked_minutes: day.tracked_minutes,
      missing_minutes: missing,
      half_day_leave: partsOf(cover).half,
      leave_minutes: partsOf(cover).minutes || undefined,
      signed_off: facts.reviews.has(date),
    });
  }
  return gaps;
}

export type LedgerStatus =
  | 'future'
  | 'weekend'
  | 'bank_holiday'
  | 'not_workable'
  | 'no_contract_data'
  | 'on_leave'
  | 'half_day_leave'
  | 'complete'
  | 'missing'
  | 'short'
  | 'over';

/** On such a day no hours are asked for, whatever the contract pattern says */
export const NOTHING_OWED: ReadonlySet<LedgerStatus> = new Set<LedgerStatus>([
  'bank_holiday',
  'on_leave',
  'not_workable',
  'future',
]);

export interface LedgerDay {
  date: string;
  day_type: string | null;
  /** 0 when Factorial gives none, see expected_known */
  expected_minutes: number;
  /** False when Factorial gives no expected hours for the day */
  expected_known: boolean;
  tracked_minutes: number;
  leave: LeaveCover | null;
  shifts: Array<Omit<ExistingShift, 'date'> & { minutes: number | null }>;
  status: LedgerStatus;
  /** The timesheet for this date has been signed off; it is closed for writing */
  signed_off: boolean;
  /** tracked minus what the day asks for after holidays and leave; negative means hours are missing. 0 when the expected hours are not known */
  delta_minutes: number;
}

/**
 * One row per calendar day in the range, with everything the planner knows
 * about it, for auditing what was clocked against what the contract, the
 * company calendar and the leave record say should have been.
 */
export function computeLedger(
  dates: string[],
  facts: PlanFacts,
  toleranceMinutes = DEFAULT_TOLERANCE_MINUTES
): LedgerDay[] {
  return dates.map(date => {
    const day = facts.days.get(date);
    const leave = facts.leaves.get(date) ?? null;
    const shifts = facts.shifts
      .filter(s => s.date === date)
      .sort((a, b) => a.clock_in.localeCompare(b.clock_in))
      .map(s => ({
        clock_in: s.clock_in,
        clock_out: s.clock_out,
        ...(s.workable === false && { workable: false }),
        minutes:
          // The hours of the day come from Factorial, so a time that cannot be read costs only this
          s.clock_out === null || !HHMM.test(s.clock_in) || !HHMM.test(s.clock_out)
            ? null
            : parseHHMM(s.clock_out) - parseHHMM(s.clock_in) + (endsNextDay(s) ? END_OF_DAY : 0),
      }));
    const expected = day?.expected_minutes ?? 0;
    const tracked = day?.tracked_minutes ?? 0;
    const owed = owedWithLeave(expected, leave);
    let status: LedgerStatus;
    if (date > facts.today) status = 'future';
    else if (!day) status = 'no_contract_data';
    else if (isFreeWeekend(day)) status = 'weekend';
    else if (day?.day_type === 'bank_holiday') status = 'bank_holiday';
    else if (wholeDayOff(day, leave)) status = 'on_leave';
    else if (day.expected_minutes === null) status = 'no_contract_data';
    else if (partsOf(leave).half) status = 'half_day_leave';
    else if (expected <= 0) status = 'not_workable';
    else if (owed - tracked > toleranceMinutes) status = tracked === 0 ? 'missing' : 'short';
    else if (tracked - owed > toleranceMinutes) status = 'over';
    else status = 'complete';
    return {
      date,
      day_type: day?.day_type ?? null,
      expected_minutes: expected,
      expected_known: (day?.expected_minutes ?? null) !== null,
      tracked_minutes: tracked,
      leave,
      shifts,
      status,
      signed_off: facts.reviews.has(date),
      delta_minutes:
        (day?.expected_minutes ?? null) === null
          ? 0
          : tracked - (NOTHING_OWED.has(status) ? 0 : owed),
    };
  });
}

/** 720 -> "12h", 750 -> "12h30" */
export function hours(minutes: number): string {
  const whole = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${whole}h` : `${whole}h${String(rest).padStart(2, '0')}`;
}

/** The records a line per run of days with the same times: long plans stay readable, and whole */
function recordsByRun(writes: PlannedWrite[]): string[] {
  const byDate = new Map<string, string[]>();
  for (const w of writes) {
    byDate.set(w.date, [...(byDate.get(w.date) ?? []), `${w.clock_in}-${w.clock_out}`]);
  }
  const runs: Array<{ first: string; last: string; days: number; times: string }> = [];
  for (const [date, segments] of [...byDate].sort(([a], [b]) => a.localeCompare(b))) {
    const times = segments.sort().join(' ');
    const run = runs.at(-1);
    if (run?.times === times && run.last === dayBefore(date)) {
      run.last = date;
      run.days += 1;
    } else {
      runs.push({ first: date, last: date, days: 1, times });
    }
  }
  return runs.map(({ first, last, days, times }) =>
    days === 1
      ? `    ${first} ${times}`
      : `    ${first} .. ${last} (${days} days) ${times}, each day`
  );
}

function countBy<T extends string>(items: Array<{ reason: T }>): Map<T, number> {
  const counts = new Map<T, number>();
  for (const item of items) counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
  return counts;
}

/** A line for the days that expect the same and get more, and one for those that get less */
function differencesByHours(days: BackfillPlan['unlikeContract']): string[] {
  const groups = new Map<string, BackfillPlan['unlikeContract']>();
  for (const day of days) {
    const key = `${day.expected} ${day.after > day.expected}`;
    groups.set(key, [...(groups.get(key) ?? []), day]);
  }
  return [...groups.values()].map(group => {
    const after = group.map(day => day.after);
    const [least, most] = [Math.min(...after), Math.max(...after)].map(hours);
    const dates = group.slice(0, 31).map(day => day.date);
    const further = group.length - dates.length;
    return (
      `    ${hours(group[0].expected)} expected, ${least === most ? least : `${least} to ${most}`} in all: ` +
      `${dates.join(', ')}${further > 0 ? ` and ${further} more` : ''}`
    );
  });
}

/**
 * Render the plan the way the confirmation step shows it. It always names the
 * person, because the company-wide key makes writing someone else's hours the
 * mistake worth catching.
 */
export function formatPlanPreview(
  plan: BackfillPlan,
  employee: { id: Id; name: string },
  range: { start: string; end: string },
  request: PlanRequest,
  observations?: string,
  coverage?: FactsCoverage
): string {
  const lines: string[] = [];
  // The coverage line goes first, as it does in an audit. A result that is
  // truncated or spilled to a file still shows what the plan was based on.
  if (coverage) {
    lines.push(formatCoverage(coverage));
    lines.push('');
  }
  lines.push(`Plan for ${employee.name} (${employee.id})`);
  lines.push(`${range.start} .. ${range.end}`);
  lines.push('');
  const totalsDay = plan.totals.days === 1 ? 'day' : 'days';
  const totalsRecord = plan.totals.records === 1 ? 'shift record' : 'shift records';
  lines.push(
    `  ${plan.totals.days} ${totalsDay} to write, ${plan.totals.records} ${totalsRecord}, ${hours(plan.totals.minutes)}`
  );
  if (request.mode === 'range') {
    lines.push(`  ${request.segments.map(s => `${s.clock_in}-${s.clock_out}`).join(' and ')}`);
  }
  if (observations) {
    lines.push(`  Note on every record: "${observations}"`);
  }
  if (request.variation_minutes && request.variation_minutes > 0) {
    const variationMinute = request.variation_minutes === 1 ? 'minute' : 'minutes';
    lines.push(
      `  Each day starts up to ${request.variation_minutes} ${variationMinute} earlier or later than the pattern, the whole day moving together (fixed per day, listed below).`
    );
  }
  if (request.jitter_minutes && request.jitter_minutes > 0) {
    const jitterMinute = request.jitter_minutes === 1 ? 'minute' : 'minutes';
    lines.push(
      `  Each time varies by up to ${request.jitter_minutes} ${jitterMinute} from the pattern (fixed per record, listed below).`
    );
  }
  if (plan.writes.length > 0) {
    lines.push('');
    lines.push('  Records to write:');
    if (plan.writes.length <= PREVIEW_FULL_LIST_MAX) {
      for (const w of plan.writes) lines.push(`    ${w.date} ${w.clock_in}-${w.clock_out}`);
    } else {
      lines.push(...recordsByRun(plan.writes));
    }
  }

  if (plan.alongside.length > 0) {
    const count = plan.alongside.length;
    lines.push('');
    lines.push(
      `  ${count} of these days already ${count === 1 ? 'holds' : 'hold'} other shifts, and the new records come on top. Check that the hours are not the same work twice:`
    );
    for (const { date, existing, minutes } of plan.alongside) {
      // The sum that Factorial counts is said below, and two of them for a day say nothing
      const saidBelow = [...plan.counted, ...plan.unlikeContract].some(
        day => day.date === date && day.after !== minutes
      );
      lines.push(
        `    ${date} has ${existing.join(', ')}` +
          (minutes === null || saidBelow ? '' : `; ${hours(minutes)} in all with the new records`)
      );
    }
  }

  if (plan.counted.length > 0) {
    lines.push('');
    lines.push(
      '  Factorial already counts more hours on these days than the shifts with that date have. A shift with the ' +
        'date of another day, such as one that went on past midnight, can count for them. Check that the new ' +
        'records are not the same work twice:'
    );
    for (const { date, tracked, dated, after } of plan.counted) {
      lines.push(
        `    ${date} already counts ${hours(tracked)}, and its shifts have ${hours(dated)}; ${hours(after)} in all with the new records`
      );
    }
  }

  if (plan.unlikeContract.length > 0) {
    lines.push('');
    lines.push(
      `  With the new records, ${plan.unlikeContract.length} of these days would not hold the hours that are ` +
        'expected of the person on them. Check the times of:'
    );
    lines.push(...differencesByHours(plan.unlikeContract));
  }

  if (plan.ahead.records.length > 0) {
    lines.push('');
    lines.push(
      `  ${plan.ahead.now}, and these records end later: ` +
        `${plan.ahead.records.map(w => `${w.date} ${w.clock_in}-${w.clock_out}`).join(', ')}. ${ASK_IF_MEANT}`
    );
  }

  if (plan.holidays.length > 0) {
    lines.push('');
    lines.push(
      `  Bank holidays among these days: ${plan.holidays.join('; ')}. Check that the person worked on them.`
    );
  }

  if (plan.weekends.length > 0) {
    lines.push('');
    lines.push(
      `  The contract expects hours on a weekend here, so the pattern is written on it too: ${plan.weekends.join('; ')}. ` +
        'Put a day that was not worked in exclude_dates.'
    );
  }

  if (plan.onLeave.length > 0) {
    lines.push('');
    lines.push('  Approved leave on these days. Check that the new records are not in it:');
    for (const { date, cover, hours: each } of plan.onLeave) {
      lines.push(
        `    ${date} has ${leaveText(cover)}${each.length ? ` (${each.join(', ')})` : ''}`
      );
    }
  }

  if (plan.skippedDays.length > 0) {
    lines.push('');
    lines.push(
      `  Skipping ${plan.skippedDays.length} day${plan.skippedDays.length === 1 ? '' : 's'}:`
    );
    const labels: Record<SkipReason, string> = {
      future_date: 'in the future',
      weekend: 'weekend',
      bank_holiday: 'bank holiday',
      not_workable: 'not workable under the contract',
      no_contract_data:
        'without contract data in Factorial for the date (not written; usually before the start or after the end of employment)',
      on_leave: 'approved leave',
      half_day_leave: 'half-day leave, write it with log_days if the other half was worked',
      hours_on_leave: 'leave for some hours, write the hours that were worked with log_days',
      signed_off:
        'signed off in Factorial and closed for writing (ask the approver to reopen, or file an edit request)',
      excluded: 'excluded by the caller',
    };
    const notInHours = ({ detail }: SkippedDay) => detail === NOT_IN_HOURS;
    const uncounted = plan.skippedDays.filter(notInHours);
    const others = plan.skippedDays.filter(day => !notInHours(day));
    if (uncounted.length > 0) {
      const dates = uncounted.map(day => day.date).join(', ');
      lines.push(`    ${uncounted.length} ${NOT_IN_HOURS} (not written: ${dates})`);
    }
    for (const [reason, count] of countBy(others)) {
      const days = others.filter(d => d.reason === reason);
      let suffix = reason === 'weekend' ? '' : ` (${days.map(d => d.date).join(', ')})`;
      // The person may be a day ahead of or behind the clock that decided
      if (reason === 'future_date') suffix += `: ${days[0].detail}`;
      lines.push(`    ${count} ${labels[reason]}${suffix}`);
    }
  }

  if (plan.skippedSegments.length > 0) {
    const byDate = new Map<string, string[]>();
    for (const { date, detail } of plan.skippedSegments) {
      byDate.set(date, [...(byDate.get(date) ?? []), detail]);
    }
    lines.push('');
    const segmentCount = plan.skippedSegments.length;
    const dayCount = byDate.size;
    lines.push(
      `  ${segmentCount} segment${segmentCount === 1 ? '' : 's'} on ${dayCount} day${dayCount === 1 ? '' : 's'} overlap existing shifts and are skipped:`
    );
    const dates = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b));
    for (const [date, details] of dates.slice(0, PREVIEW_SKIP_DAYS_MAX)) {
      const count = `${details.length} segment${details.length === 1 ? '' : 's'}`;
      lines.push(`    ${date}  ${count} skipped: ${[...new Set(details)].join(', ')}`);
    }
    if (dates.length > PREVIEW_SKIP_DAYS_MAX) {
      const further = dates.length - PREVIEW_SKIP_DAYS_MAX;
      lines.push(
        `    ... ${further} further day${further === 1 ? '' : 's'} not listed; run audit with format: "table" to see them all ...`
      );
    }
  }

  for (const shift of plan.openBefore) {
    const next = plan.writes.find(({ date }) => dayBefore(date) === shift.date);
    lines.push('');
    lines.push(
      `  The shift that began on ${shift.date} at ${shift.clock_in} is still open. If it went on past ` +
        `midnight, the records of ${next?.date} may overlap it. If it is over, close it ` +
        'first with clock_out and the date and time it ended: without them, now is recorded as its end. Ask when it ended if you do not know.'
    );
  }

  if (plan.unplaced.length > 0) {
    lines.push('');
    lines.push(
      `  What part of the day these existing shifts take cannot be read: ${firstFew(plan.unplaced.map(timesOf))}. ` +
        'The records may overlap them. Look at them in Factorial first.'
    );
  }

  if (plan.writes.length > 0) {
    lines.push('');
    lines.push(ENTRY_TIME_NOTE);
  }

  return lines.join('\n');
}
