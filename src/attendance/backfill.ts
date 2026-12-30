/**
 * Gathers facts, plans, and executes bulk shift entry.
 *
 * The planner in planner.ts is pure; this module is the impure shell around
 * it: it reads worked_times, estimated_times, existing shifts and leaves,
 * writes the planned records one POST at a time, and invalidates the shift
 * cache before planning and after writing whatever happened in between.
 */

import { cache } from '../cache.js';
import {
  AuthorizationError,
  CallEndedError,
  UnknownEmployeeError,
  WriteOutcomeUnknownError,
} from '../errors.js';
import { employmentNote, firstDayOf } from './employment.js';
import { clockOf, type LocalClock } from './zone.js';
import {
  createShift,
  listEstimatedTimes,
  listReviews,
  listShiftsInRange,
  listWorkedTimes,
} from '../api/attendance.js';
import { getEmployeesTogether } from '../api/employees.js';
import { getWorkableLeaveTypes, listLeavesInRange } from '../api/time-off.js';
import type { AttendanceReview, Shift } from '../schemas.js';
import {
  assertDate,
  buildBackfillPlan,
  clockOfRecord,
  computeGaps,
  computeLedger,
  countJudgedDays,
  dayBefore,
  daysOfWindow,
  enumerateDates,
  expandLeaves,
  hoursOfLeave,
  hoursNotCounted,
  isDayOff,
  notKnown,
  stillOpen,
  unplacedShifts,
  workableLeave,
  measureCoverage,
  type BackfillPlan,
  type DayFacts,
  type JudgedDays,
  type FactsCoverage,
  type Gap,
  type LedgerDay,
  type PlanFacts,
  type PlanRequest,
  type PlannedWrite,
} from './planner.js';
import { dayIn, type Id } from '../utils.js';
import { resolveEmployeeName } from './identity.js';

/** What Factorial holds about the attendance of some people in a date window */
type WindowReads = Awaited<ReturnType<typeof readWindow>>;

async function readWindow(employeeIds: Id[], startOn: string, endOn: string) {
  // A plan must never reason from a shift list older than the call. None of
  // the reads below is cached today; this keeps that true if one becomes so.
  cache.invalidatePrefix('shifts');

  // Every read below is exhaustive across pages (fetchList follows
  // meta.has_next_page). estimated_times and worked_times page at 100 days,
  // so a single-page read once made every window over 100 days go blind
  // after day 100 and report the rest as not workable.
  // listReviews is the only read this function isolates: it is a newer,
  // less-verified signal (verified on one day only) than the
  // others. When it fails no date is known as signed off, so a write to such
  // a day is planned, and Factorial refuses it; the preview says so. Letting it reject the whole
  // Promise.all would turn one tenant's 403 or schema mismatch on this one
  // endpoint into a hard outage of every attendance read (audit, gaps,
  // log_range, log_days and all five prompts), not just the signed-off
  // signal it actually carries.
  const range = { employee_ids: employeeIds, start_on: startOn, end_on: endOn };
  const reading = listLeavesInRange(employeeIds, startOn, endOn);
  const [worked, estimated, shifts, leaves, workableTypes, reviewsResult] = await Promise.all([
    listWorkedTimes(range),
    listEstimatedTimes(range),
    // The day before as well: a shift that began then can end on the first day
    listShiftsInRange(employeeIds, dayBefore(startOn), endOn),
    reading,
    getWorkableLeaveTypes(reading),
    listReviews(range).then(
      (reviews): { reviews: AttendanceReview[]; error: string | null } => ({
        reviews,
        error: null,
      }),
      (error: unknown): { reviews: AttendanceReview[]; error: string | null } => ({
        reviews: [],
        error: error instanceof Error ? error.message : String(error),
      })
    ),
  ]);
  return {
    worked,
    estimated,
    shifts,
    // A time can follow the day, and the days are compared and counted below
    leaves: leaves.map(leave => ({
      ...leave,
      start_on: dayIn(leave.start_on) ?? leave.start_on,
      finish_on: dayIn(leave.finish_on) ?? leave.finish_on,
    })),
    workableTypes,
    reviewsResult,
  };
}

/** Read everything the planner needs for one employee and date window */
export async function gatherFacts(
  employeeId: Id,
  startOn: string,
  endOn: string,
  now: Date = new Date(),
  options?: { fresh?: boolean }
): Promise<PlanFacts> {
  [startOn, endOn].forEach(assertDate);
  const [clock, employment, reads] = await Promise.all([
    clockOf(employeeId, now),
    employmentNote(employeeId, startOn, endOn, options),
    readWindow([employeeId], startOn, endOn),
  ]);
  return factsFrom(reads, startOn, endOn, clock, employment);
}

/** The facts of the one employee that these reads are about */
function factsFrom(
  { worked, estimated, shifts, leaves, workableTypes, reviewsResult }: WindowReads,
  startOn: string,
  endOn: string,
  clock: LocalClock,
  employment: string
): PlanFacts {
  const reviews = reviewsResult.reviews;
  const reviewsError = reviewsResult.error;

  // A day that was not asked for would count as one with missing hours
  const isAsked = ({ date }: { date: string }) =>
    date.slice(0, 10) >= startOn && date.slice(0, 10) <= endOn;
  const days = new Map<string, DayFacts>();
  const types: Array<{ date: string; day_type: string | null }> = worked.filter(isAsked);
  for (const day of worked.filter(isAsked)) {
    days.set(day.date, {
      day_type: day.day_type,
      expected_minutes: null,
      tracked_minutes: day.tracked_minutes,
    });
  }
  for (const day of estimated.filter(isAsked)) {
    const existing = days.get(day.date);
    const facts: DayFacts = existing ?? {
      day_type: 'workday',
      expected_minutes: null,
      tracked_minutes: 0,
    };
    if (!existing) {
      types.push({ date: day.date, day_type: null });
      days.set(day.date, facts);
    }
    // On a day off nothing is expected, whatever it is counted in, but for half days of a weekend
    const counted = !hoursNotCounted(day);
    const halfDays = facts.day_type !== 'bank_holiday' && (day.estimated_half_days ?? 0) > 0;
    if (!counted && (!isDayOff(facts) || halfDays)) facts.hours_not_counted = true;
    else facts.expected_minutes = day.expected_minutes;
  }

  const onTheClock = shifts.map(s => ({
    date: s.date,
    clock_in: s.clock_in === null ? null : clockOfRecord(s.clock_in),
    clock_out: s.clock_out && clockOfRecord(s.clock_out),
    workable: s.workable,
  }));
  const inWindow = onTheClock.filter(isAsked);
  const open = stillOpen(leaves, inWindow);
  const cover = expandLeaves(leaves, endOn);
  const uncounted = [...days]
    .filter(
      ([date, day]) => day.hours_not_counted && date <= clock.today && cover.get(date) !== 'full'
    )
    .map(([date]) => date);
  const unknown = notKnown(types, leaves, uncounted);
  const workable = workableLeave(leaves, workableTypes);

  return {
    today: clock.today,
    time: clock.time,
    zone: clock.zone,
    days,
    shifts: onTheClock.filter((s): s is typeof s & { clock_in: string } => s.clock_in !== null),
    unplaced: unplacedShifts(onTheClock),
    leaves: cover,
    leaveHours: hoursOfLeave(leaves),
    askedLeave: new Set(
      expandLeaves(
        leaves
          // One that ends before it starts is on no day, and must not stop the read
          .filter(l => l.approved === null && (!l.finish_on || l.finish_on >= l.start_on))
          .map(one => ({ ...one, approved: true })),
        endOn
      ).keys()
    ),
    reviews: new Set(reviews.map(review => review.date)),
    undecided: stillOpen(leaves, inWindow, all => all.join('; ')),
    coverage: {
      ...measureCoverage(
        enumerateDates(startOn, endOn),
        days,
        leaves.length,
        inWindow.length,
        reviews.length,
        reviewsError,
        clock.today
      ),
      ...(employment && { employment }),
      ...(unknown && { not_known: unknown }),
      ...(workable && { workable_leave: workable }),
      ...(open && { still_open: open }),
      ...(clock.today >= startOn &&
        clock.today <= endOn && {
          not_over:
            `Today, ${clock.today}, is not over: it is ${clock.time} in ${clock.zone}. ` +
            'What it still lacks may be hours that have not come yet.',
        }),
      ...(clock.fallback && {
        clock_fallback:
          "The time zone of the person's location is not known, so today is taken as " +
          `${clock.today}, from ${clock.zone}.`,
      }),
    },
  };
}

function coverageOf(facts: PlanFacts): FactsCoverage {
  if (!facts.coverage) throw new Error('facts read from the API always carry coverage');
  return facts.coverage;
}

/** Plan without writing */
export async function planBackfill(
  request: PlanRequest,
  startOn: string,
  endOn: string
): Promise<{ plan: BackfillPlan; facts: PlanFacts }> {
  // Also for single days: a mistyped year among them spans every year between
  daysOfWindow(startOn, endOn);
  const facts = await gatherFacts(request.employee_id, startOn, endOn, new Date(), { fresh: true });
  return { plan: buildBackfillPlan(request, facts), facts };
}

/** Workdays where the contract expects more than was tracked */
export async function findGaps(
  employeeId: Id,
  startOn: string,
  endOn: string,
  toleranceMinutes?: number
): Promise<{ gaps: Gap[]; coverage: FactsCoverage; judged: JudgedDays }> {
  const dates = daysOfWindow(startOn, endOn);
  const facts = await gatherFacts(employeeId, startOn, endOn);
  return {
    gaps: computeGaps(facts, toleranceMinutes),
    coverage: coverageOf(facts),
    judged: countJudgedDays(dates, facts),
  };
}

/**
 * The ledger without the days before the person joined. Such a day stays when Factorial
 * holds or expects something on it, because the date of joining is then not the whole story.
 */
function auditOf(
  dates: string[],
  facts: PlanFacts,
  joined: string | undefined,
  toleranceMinutes?: number
): { ledger: LedgerDay[]; coverage: FactsCoverage } {
  const all = computeLedger(dates, facts, toleranceMinutes);
  const coverage = coverageOf(facts);
  const isBefore = (day: LedgerDay) =>
    joined !== undefined &&
    day.date < joined &&
    day.expected_minutes === 0 &&
    !facts.days.get(day.date)?.hours_not_counted &&
    day.tracked_minutes === 0 &&
    day.shifts.length === 0 &&
    day.leave === null &&
    !facts.askedLeave?.has(day.date) &&
    !day.signed_off &&
    !facts.unplaced?.some(shift => shift.date === day.date);
  const ledger = all.filter(day => !isBefore(day));
  const left = all.length - ledger.length;
  if (left === 0) return { ledger: all, coverage };
  const { leave_records, shift_records, review_records, reviews_error } = coverage;
  const without =
    `${left} ${left === 1 ? 'day' : 'days'} before ${joined}, on which Factorial neither expects nor holds hours, ` +
    `${left === 1 ? 'is' : 'are'} left out here.`;
  return {
    ledger,
    coverage: {
      ...coverage,
      ...measureCoverage(
        ledger.map(({ date }) => date),
        facts.days,
        leave_records,
        shift_records,
        review_records,
        reviews_error,
        facts.today
      ),
      employment: [coverage.employment, without].filter(Boolean).join(' '),
    },
  };
}

/**
 * Day-by-day ledger for an audit of what was clocked against what should have been.
 * `everyDay` keeps the days before the person joined, for days that were asked for by date.
 */
export async function buildLedger(
  employeeId: Id,
  startOn: string,
  endOn: string,
  toleranceMinutes?: number,
  { everyDay = false } = {}
): Promise<{ ledger: LedgerDay[]; coverage: FactsCoverage }> {
  const dates = daysOfWindow(startOn, endOn);
  const [facts, joined] = await Promise.all([
    gatherFacts(employeeId, startOn, endOn),
    everyDay ? undefined : firstDayOf(employeeId),
  ]);
  return auditOf(dates, facts, joined, toleranceMinutes);
}

/** How many people are looked up at the same time */
const PEOPLE_AT_ONCE = 5;

/** Each of `items` looked up, a group at a time, in their order */
async function inGroups<T, R>(items: T[], look: (item: T) => Promise<R>): Promise<R[]> {
  const all: R[] = [];
  for (let first = 0; first < items.length; first += PEOPLE_AT_ONCE) {
    all.push(...(await Promise.all(items.slice(first, first + PEOPLE_AT_ONCE).map(look))));
  }
  return all;
}

export interface PersonLedger {
  id: Id;
  name: string;
  ledger: LedgerDay[];
  coverage: FactsCoverage;
  /** The day it is where this person works */
  today: string;
}

/**
 * The ledgers of several people, in the order asked for, from one read of the
 * window, and the IDs that nobody has. Those are left out of the read, and it is
 * an error when nobody is left.
 */
export async function buildLedgers(
  employeeIds: Id[],
  startOn: string,
  endOn: string,
  toleranceMinutes?: number
): Promise<{ ledgers: PersonLedger[]; unknown: Id[] }> {
  const dates = daysOfWindow(startOn, endOn);
  const now = new Date();
  await getEmployeesTogether(employeeIds);
  const named = await inGroups(employeeIds, async id => {
    try {
      return [{ id, name: await resolveEmployeeName(id) }];
    } catch (error) {
      const nobody = error instanceof Error && error.cause instanceof UnknownEmployeeError;
      if (!nobody || employeeIds.length === 1) throw error;
      return [];
    }
  });
  const people = named.flat();
  if (people.length === 0) {
    throw new Error(`Factorial gives no employee for any of these IDs: ${employeeIds.join(', ')}.`);
  }
  const reads = await readWindow(
    people.map(({ id }) => id),
    startOn,
    endOn
  );
  const ledgerOf = async ({ id, name }: { id: Id; name: string }): Promise<PersonLedger> => {
    const theirs = <T extends { employee_id: string | number }>(records: T[]) =>
      records.filter(record => String(record.employee_id) === String(id));
    const [clock, employment, joined] = await Promise.all([
      clockOf(id, now),
      employmentNote(id, startOn, endOn),
      firstDayOf(id),
    ]);
    const facts = factsFrom(
      {
        worked: theirs(reads.worked),
        estimated: theirs(reads.estimated),
        shifts: theirs(reads.shifts),
        leaves: theirs(reads.leaves),
        workableTypes: reads.workableTypes,
        reviewsResult: {
          reviews: theirs(reads.reviewsResult.reviews),
          error: reads.reviewsResult.error,
        },
      },
      startOn,
      endOn,
      clock,
      employment
    );
    return {
      id,
      name,
      ...auditOf(dates, facts, joined, toleranceMinutes),
      today: clock.today,
    };
  };
  return {
    ledgers: await inGroups(people, ledgerOf),
    unknown: employeeIds.filter(id => !people.some(one => one.id === id)),
  };
}

/**
 * How many failures in a row mean the problem is the request rather than the
 * record. A bad key or a revoked scope fails every write; grinding through
 * hundreds of certain rejections helps nobody.
 */
export const CONSECUTIVE_FAILURE_ABORT = 10;

export interface BackfillResult {
  written: PlannedWrite[];
  /** What Factorial answered for each of `written`, in the same order */
  saved: Shift[];
  /** Refused, or without a usable answer: such a record may be in Factorial all the same */
  failed: Array<PlannedWrite & { error: string; unknown: boolean; forbidden: boolean }>;
  /** Records left unattempted because the run aborted */
  notAttempted: PlannedWrite[];
  abortedEarly: boolean;
  /** The run stopped because the last record was saved on another day than the one sent */
  otherDay: boolean;
  /** The run stopped because its call was ended, or this server was told to stop */
  callEnded: boolean;
}

/**
 * Write the planned records sequentially, attempting every one.
 *
 * An earlier version stopped at the first failure, which turned a fill that
 * touched one bad month into one pass per surviving stretch. A single refused
 * record says nothing about the next one, so the run continues; only a run of
 * consecutive failures is evidence of something systemic, and that aborts.
 *
 * Re-running the identical call stays safe: the planner re-reads shifts and
 * skips whatever overlaps.
 */
export async function executeBackfill(
  employeeId: Id,
  writes: PlannedWrite[],
  observations?: string
): Promise<BackfillResult> {
  const result: BackfillResult = {
    written: [],
    saved: [],
    failed: [],
    notAttempted: [],
    abortedEarly: false,
    otherDay: false,
    callEnded: false,
  };
  let consecutiveFailures = 0;
  try {
    for (const [index, write] of writes.entries()) {
      if (consecutiveFailures >= CONSECUTIVE_FAILURE_ABORT) {
        result.notAttempted = writes.slice(index);
        result.abortedEarly = true;
        break;
      }
      try {
        const saved = await createShift({
          employee_id: employeeId,
          date: write.date,
          clock_in: write.clock_in,
          clock_out: write.clock_out,
          observations,
        });
        result.written.push(write);
        result.saved.push(saved);
        consecutiveFailures = 0;
        // The next ones would land on days that nobody confirmed
        if (saved.date.slice(0, 10) !== write.date) {
          result.notAttempted = writes.slice(index + 1);
          result.otherDay = true;
          break;
        }
      } catch (error) {
        if (error instanceof CallEndedError) {
          result.notAttempted = writes.slice(index);
          result.callEnded = true;
          break;
        }
        const unknown = error instanceof WriteOutcomeUnknownError;
        // The reason alone: what an unknown result means is said once for all of them
        result.failed.push({
          ...write,
          error: unknown ? error.reason : error instanceof Error ? error.message : String(error),
          unknown,
          // A 403, which is also how a day that is signed off is refused
          forbidden: error instanceof AuthorizationError,
        });
        consecutiveFailures += 1;
      }
    }
  } finally {
    cache.invalidatePrefix('shifts');
  }
  return result;
}

/** The dates a request spans, for the preview header */
export function requestWindow(request: PlanRequest): { start: string; end: string } {
  const dates = request.mode === 'range' ? request.dates : request.days.map(d => d.date);
  const sorted = [...dates].sort();
  return { start: sorted[0], end: sorted[sorted.length - 1] };
}
