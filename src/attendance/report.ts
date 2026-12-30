/**
 * Text rendering of an attendance audit. Shared by the `audit` action of the
 * factorial_attendance tool and by the attendance prompts, so that a model
 * reads the same report whichever way it arrives at it.
 */

import { plainLine, type Id } from '../utils.js';
import type { PersonLedger } from './backfill.js';
import {
  DEFAULT_TOLERANCE_MINUTES,
  formatCoverage,
  hours,
  NOTHING_OWED,
  owedWithLeave,
  type FactsCoverage,
  type Gap,
  type JudgedDays,
  type LedgerDay,
  shiftTimes,
} from './planner.js';

export type AuditFormat = 'summary' | 'table' | 'json';

// ENTRY_TIME_NOTE lives in planner.ts (the lower layer, which report.ts already
// depends on) and is re-exported here so existing importers, including
// src/tools/attendance.ts, keep working unchanged.
export { ENTRY_TIME_NOTE, entryTimeNote } from './planner.js';

export interface AuditReportInput {
  employee: { id: Id; name: string };
  startOn: string;
  endOn: string;
  ledger: LedgerDay[];
  coverage: FactsCoverage;
  toleranceMinutes: number;
  format: AuditFormat;
  /** Restrict the summary to these statuses; absent means the default quiet set applies */
  statuses?: LedgerDay['status'][];
}

/**
 * Statuses the summary counts rather than lists. These are the days that need
 * no attention: a bank holiday and a full-day leave are as settled as a
 * complete day, and listing 14 of them buried the 9 that mattered.
 */
const QUIET_STATUSES = new Set<LedgerDay['status']>([
  'complete',
  'weekend',
  'future',
  'bank_holiday',
  'on_leave',
  'not_workable',
]);

/** `+20 min`, `-17 min`, or blank when the day matches its expectation */
function delta({ expected_known, delta_minutes: minutes }: LedgerDay): string {
  if (minutes === 0 || !expected_known) return '';
  return `  (${minutes > 0 ? '+' : ''}${minutes} min)`;
}

/**
 * Minutes actually owed for a day, as distinct from `expected_minutes`, which
 * comes straight from the contract pattern and does not know about leave or
 * holidays. A bank holiday, full-day leave, not-workable day, or future date
 * owes nothing. A half-day leave owes half; the planner does not prorate
 * `expected_minutes` itself, so a half-day-leave day still reports a full
 * day's expected minutes and would otherwise overstate what was owed by half
 * a contract day; leave for some hours owes the rest. Every other day owes its full expected minutes.
 */
function minutesOwed(d: LedgerDay): number {
  if (NOTHING_OWED.has(d.status)) return 0;
  return owedWithLeave(d.expected_minutes, d.leave);
}

export function ledgerRow(d: LedgerDay): string {
  const shifts = d.shifts.length ? d.shifts.map(sh => plainLine(shiftTimes(sh))).join(' ') : '-';
  const leave = d.leave ? `  leave:${d.leave}` : '';
  const locked = d.signed_off ? '  signed off' : '';
  return `  ${d.date}  ${plainLine(d.day_type ?? '-').padEnd(12)} ${d.status.padEnd(16)} expected ${(d.expected_known ? hours(d.expected_minutes) : '?').padEnd(6)} tracked ${hours(d.tracked_minutes).padEnd(6)} ${shifts}${delta(d)}${leave}${locked}`;
}

/** Count ledger days per status, in first-seen order */
export function countStatuses(ledger: LedgerDay[]): Map<LedgerDay['status'], number> {
  const counts = new Map<LedgerDay['status'], number>();
  for (const day of ledger) counts.set(day.status, (counts.get(day.status) ?? 0) + 1);
  return counts;
}

export function formatAudit(input: AuditReportInput): string {
  const { employee, startOn, endOn, ledger, coverage, toleranceMinutes, format } = input;
  const counts = countStatuses(ledger);
  const expected = ledger.reduce((sum, d) => sum + d.expected_minutes, 0);
  const tracked = ledger.reduce((sum, d) => sum + d.tracked_minutes, 0);
  // expected counts bank holidays and leave at full contract minutes, because
  // that is what the contract pattern says about those days. It is not the
  // number tracked hours should be compared against, so give both.
  const workdayExpected = ledger.reduce((sum, d) => sum + minutesOwed(d), 0);
  const unknown = counts.get('no_contract_data') ?? 0;
  const signedOff = ledger.filter(d => d.signed_off).length;
  const summary = [...counts.entries()].map(([k, v]) => `${v} ${k}`).join(', ');
  const header =
    `Attendance audit for ${employee.name} (${employee.id}), ${startOn} to ${endOn}\n` +
    `Expected ${hours(expected)} across the range (workday expected ${hours(workdayExpected)}, ` +
    `the target tracked hours should meet), tracked ${hours(tracked)}; days: ${summary}` +
    `${unknown > 0 ? `; the expected hours leave out the no_contract_data ${unknown === 1 ? 'day' : 'days'}, for which Factorial gives none` : ''}` +
    `${signedOff > 0 ? `; ${signedOff} signed off and closed for writing` : ''}.\n` +
    `${formatCoverage(coverage)}\n` +
    'Expected comes from the contract pattern; day type and bank holidays from the company ' +
    "calendar in Factorial; leave from approved timeoff records. Times are HH:MM at the person's location. " +
    `A day within ${toleranceMinutes} minute${toleranceMinutes === 1 ? '' : 's'} of its expected total counts as complete.`;
  if (format === 'json') {
    return `${header}\n\nMachine-readable ledger:\n${JSON.stringify(ledger)}`;
  }
  const statusFilter = input.statuses && input.statuses.length > 0 ? input.statuses : undefined;
  const listed =
    format === 'table'
      ? ledger
      : statusFilter
        ? ledger.filter(d => statusFilter.includes(d.status))
        : ledger.filter(d => !QUIET_STATUSES.has(d.status));
  const rows = listed.map(ledgerRow);
  // Their status says why less is expected, not that hours are missing too
  const lacking = ledger.filter(
    d => d.status === 'half_day_leave' && d.delta_minutes < -toleranceMinutes
  );
  const lacksHours = (status: LedgerDay['status']) => status === 'missing' || status === 'short';
  const alsoLacking =
    lacking.length > 0 && statusFilter?.some(lacksHours) && !statusFilter.includes('half_day_leave')
      ? ` Hours are ${listed.some(d => lacksHours(d.status)) ? 'also ' : ''}missing on ${lacking.map(d => d.date).join(', ')}, with half a day of leave: add "half_day_leave" to see ${lacking.length === 1 ? 'it' : 'them'}.`
      : '';
  const ledgerDay = ledger.length === 1 ? 'day' : 'days';
  const footer =
    format === 'table'
      ? ''
      : statusFilter
        ? `\n\n${listed.length} of ${ledger.length} ${ledgerDay} listed; filtered to status ` +
          `${statusFilter.map(s => `"${s}"`).join(', ')}. Every other day in the window was omitted by ` +
          'that filter, not because it is settled. Drop statuses to see the default summary, ' +
          'format: "table" for every day, or format: "json" for the ledger.' +
          alsoLacking
        : `\n\n${listed.length} of ${ledger.length} ${ledgerDay} listed; complete days, weekends, bank holidays, ` +
          'approved leave, days the contract does not expect work, and future dates are only counted above. ' +
          'Pass statuses: ["missing"] to narrow further, format: "table" for every day, or format: "json" for the ledger.';
  // An empty choice of days says nothing about the days that were left out
  const none = statusFilter && format !== 'table' ? 'no day listed' : 'nothing needs attention';
  return `${header}\n\n${rows.length > 0 ? rows.join('\n') : `  (${none})`}${footer}`;
}

/** The statuses that say on which days somebody should look */
const DATED_STATUSES: LedgerDay['status'][] = ['missing', 'short'];

/** What the totals of one person do not say by themselves */
function remarksOn({ ledger, coverage, today }: PersonLedger, toleranceMinutes: number): string[] {
  const day = ({ date }: LedgerDay) => (date === today ? `${date} (today, not over)` : date);
  const dated = DATED_STATUSES.map(status => {
    const dates = ledger.filter(d => d.status === status).map(day);
    return dates.length > 0 && `Days ${status}: ${dates.join(', ')}.`;
  });
  const lacking = ledger.filter(
    d => d.status === 'half_day_leave' && d.delta_minutes < -toleranceMinutes
  );
  const unknown = ledger.filter(d => d.status === 'no_contract_data');
  return [
    ...dated,
    lacking.length > 0 &&
      `Fewer hours than the half that is left of a day with half a day of leave: ${lacking.map(day).join(', ')}.`,
    unknown.length > 0 &&
      `Factorial gives no expected hours for ${unknown.length} past ${unknown.length === 1 ? 'day' : 'days'}, which the target leaves out (tracked on them: ${hours(unknown.reduce((sum, d) => sum + d.tracked_minutes, 0))}).`,
    coverage.first_uncovered !== null &&
      `Days without contract data (${coverage.first_uncovered} to ${coverage.last_uncovered}) are usually before the start or after the end of employment. If that is not the case here, the read is incomplete and these totals must not be trusted.`,
    coverage.employment,
    coverage.not_known,
    coverage.workable_leave,
    coverage.still_open,
  ].filter((remark): remark is string => Boolean(remark));
}

/** Text rendering of an audit of several people: the totals of each, and what they do not say */
export function formatAudits(
  people: PersonLedger[],
  { startOn, endOn, toleranceMinutes }: { startOn: string; endOn: string; toleranceMinutes: number }
): string {
  // A line for each zone and not for each person, when today is in the window of everybody
  const notOver = people.map(({ coverage }) => coverage.not_over);
  const allInToday = notOver.every(Boolean);
  const general = people.map(({ coverage }) =>
    [
      coverage.reviews_error && `Signed-off days could not be read (${coverage.reviews_error}).`,
      coverage.clock_fallback,
      !allInToday && coverage.not_over,
    ].filter((remark): remark is string => Boolean(remark))
  );
  // Said once when it holds for everybody, else with the people it is about
  const shared = (general[0] ?? []).filter(remark => general.every(all => all.includes(remark)));
  const rows = people.map((person, i) => {
    const { ledger } = person;
    const sum = (minutes: (d: LedgerDay) => number) =>
      hours(ledger.reduce((all, d) => all + minutes(d), 0));
    const days = [...countStatuses(ledger)].map(([status, count]) => `${count} ${status}`);
    const signedOff = ledger.filter(d => d.signed_off).length;
    return [
      `- ${plainLine(person.name)} (${person.id}): target ${sum(minutesOwed)}, tracked ${sum(d => d.tracked_minutes)}; ` +
        `days: ${days.join(', ')}${signedOff > 0 ? `; ${signedOff} signed off` : ''}`,
      ...[
        ...remarksOn(person, toleranceMinutes),
        ...general[i].filter(remark => !shared.includes(remark)),
      ].map(remark => `  ${remark}`),
    ].join('\n');
  });
  return [
    `Attendance of ${people.length} ${people.length === 1 ? 'person' : 'people'}, ${startOn} to ${endOn}`,
    'The target is what the contract asks for on the days up to today, without bank holidays and approved leave. ' +
      'More hours on one day make up for fewer on another in these totals, so look at the days too. ' +
      `A day within ${toleranceMinutes} minute${toleranceMinutes === 1 ? '' : 's'} of its expected total counts as complete. ` +
      'For each day of one person, call audit with employee_id.',
    ...shared,
    ...(allInToday ? new Set(notOver) : []),
    '',
    ...rows,
  ].join('\n');
}

export interface GapsReportInput {
  employee: { id: Id; name: string };
  startOn: string;
  endOn: string;
  gaps: Gap[];
  coverage: FactsCoverage;
  judged: JudgedDays;
  toleranceMinutes?: number;
}

/** What leave takes of a day in the list of gaps, and what it leaves */
function partLeave(gap: Gap): string {
  if (!gap.leave_minutes) {
    return gap.half_day_leave
      ? `  (half-day leave: ${gap.half_day_leave}, so half is expected)`
      : '';
  }
  const half = gap.half_day_leave ? `half-day leave: ${gap.half_day_leave}, and ` : '';
  const left = hours(gap.missing_minutes + gap.tracked_minutes);
  return `  (${half}${hours(gap.leave_minutes)} on leave, so ${left} is expected)`;
}

/** Text rendering of the `gaps` action, shared with the attendance prompts */
export function formatGaps(input: GapsReportInput): string {
  const { employee, startOn, endOn, gaps, coverage } = input;
  if (gaps.length === 0) {
    const who = `${employee.name} (${employee.id}) between ${startOn} and ${endOn}`;
    const { workdays, known } = input.judged;
    // Days of a type that is not known here were not judged: `Data read` names them
    const someUnknown = Boolean(coverage.not_known);
    if (workdays === 0) {
      return (
        `Nothing to compare for ${who}: no past ${someUnknown ? 'day in it that is known to be a workday and' : 'workday in it that'} is not on full-day leave.\n` +
        formatCoverage(coverage)
      );
    }
    if (known === 0) {
      return (
        `Missing hours cannot be told for ${who}: Factorial gives no expected hours for any past workday.\n` +
        formatCoverage(coverage)
      );
    }
    const tolerance = input.toleranceMinutes ?? DEFAULT_TOLERANCE_MINUTES;
    const extent =
      known < workdays ? ` on the ${known} of ${workdays} past workdays with expected hours` : '';
    const within = tolerance > 0 ? `, or is at most ${tolerance} minutes short` : '';
    return (
      `No gaps for ${who}${extent}: ` +
      `${known < workdays ? 'each of them' : `every past ${someUnknown ? 'day that is known to be a workday and is' : 'workday'} not on leave`} has the expected hours tracked${within}.\n` +
      formatCoverage(coverage)
    );
  }
  const rows = gaps.map(
    g =>
      `  ${g.date}  expected ${hours(g.expected_minutes)}  tracked ${hours(g.tracked_minutes)}  ` +
      `missing ${hours(g.missing_minutes)}${partLeave(g)}` +
      `${g.signed_off ? '  signed off' : ''}`
  );
  const total = gaps.reduce((sum, g) => sum + g.missing_minutes, 0);
  const gapDay = gaps.length === 1 ? 'day' : 'days';
  const signedOffGaps = gaps.filter(g => g.signed_off);
  const openGaps = gaps.filter(g => !g.signed_off);
  // A signed-off date is closed for writing: log_range and log_days both skip
  // it, so telling the reader to fill every listed gap the same way sends
  // them at a call that will refuse the ones marked "signed off" above.
  const onPartLeave = (g: Gap) => Boolean(g.half_day_leave || g.leave_minutes);
  const partly = openGaps.filter(onPartLeave).length;
  const weekend = openGaps.filter(g => g.weekend && !onPartLeave(g)).map(g => g.date);
  const byHand = partly + weekend.length;
  const parts: string[] = [];
  if (partly > 0) {
    parts.push(
      'Write what was worked on a day with leave for a part of it with log_days: log_range leaves it out.'
    );
  }
  if (weekend.length > 0) {
    parts.push(
      `The contract expects hours on a weekend here (${weekend.join(', ')}). Write what was worked then with log_days: log_range leaves weekends out.`
    );
  }
  if (openGaps.length > byHand) {
    const which =
      signedOffGaps.length > 0
        ? 'to fill the days not marked "signed off"'
        : byHand > 0
          ? 'to fill the other days'
          : 'to fill them';
    parts.push(`Use log_range with the same dates and your daily segments ${which}.`);
  }
  if (openGaps.length === 0) {
    parts.push(
      'Every day listed is signed off and closed for writing; log_range and log_days will refuse ' +
        'all of them. Use create_edit_request instead, one per day, with a reason.'
    );
  } else if (signedOffGaps.length > 0) {
    const dates = signedOffGaps.map(g => g.date).join(', ');
    parts.push(
      signedOffGaps.length === 1
        ? `The 1 signed-off day (${dates}) is closed for writing; log_range and log_days will refuse it. ` +
            'Use create_edit_request instead for that one, with a reason.'
        : `The ${signedOffGaps.length} signed-off days (${dates}) are closed for writing; log_range and log_days will refuse them. ` +
            'Use create_edit_request instead for those, one per day, with a reason.'
    );
  }
  const instruction = parts.join(' ');
  return (
    `${gaps.length} ${gapDay} with missing hours for ${employee.name} (${employee.id}), ${hours(total)} in total.\n` +
    `${formatCoverage(coverage)}\n\n` +
    `${rows.join('\n')}\n\nWeekends without expected hours, bank holidays and full-day leave are excluded. ${instruction}`
  );
}
