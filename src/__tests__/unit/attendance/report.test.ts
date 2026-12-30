import { describe, it, expect } from 'vitest';
import { formatAudit, formatGaps, ledgerRow } from '../../../attendance/report.js';
import { computeLedger } from '../../../attendance/planner.js';
import type { FactsCoverage, Gap, LedgerDay } from '../../../attendance/planner.js';

const coverage: FactsCoverage = {
  days_in_window: 5,
  days_with_contract_data: 5,
  first_uncovered: null,
  last_uncovered: null,
  leave_records: 1,
  shift_records: 2,
  review_records: 1,
  reviews_error: null,
};
const judged = { workdays: 5, known: 5 };

const day = (over: Partial<LedgerDay>): LedgerDay => ({
  date: '2026-03-02',
  day_type: 'workday',
  expected_minutes: 480,
  expected_known: true,
  tracked_minutes: 480,
  leave: null,
  shifts: [],
  status: 'complete',
  signed_off: false,
  delta_minutes: 0,
  ...over,
});

const ledger: LedgerDay[] = [
  day({ date: '2026-03-02', status: 'short', tracked_minutes: 463, delta_minutes: -17 }),
  day({ date: '2026-03-03', status: 'over', tracked_minutes: 500, delta_minutes: 20 }),
  day({
    date: '2026-03-04',
    day_type: 'bank_holiday',
    status: 'bank_holiday',
    tracked_minutes: 0,
    delta_minutes: -480,
  }),
  day({
    date: '2026-03-05',
    status: 'missing',
    tracked_minutes: 0,
    delta_minutes: -480,
    signed_off: true,
  }),
  day({
    date: '2026-03-06',
    status: 'half_day_leave',
    leave: 'beggining_of_day',
    tracked_minutes: 240,
    delta_minutes: -240,
  }),
];

const input = {
  employee: { id: 7, name: 'Someone' },
  startOn: '2026-03-02',
  endOn: '2026-03-06',
  ledger,
  coverage,
  toleranceMinutes: 15,
  format: 'summary' as const,
};

describe('formatAudit', () => {
  it('shows the delta so nobody has to subtract', () => {
    const text = formatAudit(input);
    expect(text).toContain('-17 min');
    expect(text).toContain('+20 min');
  });

  it('reports the workable target beside the raw expected total', () => {
    const text = formatAudit(input);
    // 5 days at 480 is 40h expected. The bank holiday owes nothing (excluded);
    // the half-day-leave day owes half a contract day (240 of its 480), not
    // the full day and not zero. So the workable target is:
    //   short (480) + over (480) + bank_holiday (0) + missing (480) + half_day_leave (240)
    //   = 1680 min = 28h.
    // Counting the half-day-leave day at its full expected minutes would give 32h
    // (silently overstating what was owed); excluding it entirely like the bank
    // holiday would give 24h (hiding the half day that genuinely was owed). Both
    // are different numbers from the correct 28h, which is what this pins.
    expect(text).toContain('Expected 40h');
    expect(text).toContain('workday expected 28h');
  });

  it('marks a signed-off day in its row', () => {
    expect(formatAudit(input)).toContain('signed off');
  });

  it('counts bank holidays rather than listing them, and says so accurately', () => {
    const text = formatAudit(input);
    expect(text).not.toContain('2026-03-04');
    expect(text).toContain('1 bank_holiday');
    expect(text).toContain('bank holidays');
  });

  it('filters to the statuses asked for', () => {
    // The header always repeats startOn (2026-03-02) and endOn (2026-03-05) verbatim,
    // so a plain toContain on those dates would fail regardless of filtering. Pin the
    // actual row format instead: a listed row starts the line with two spaces then
    // the date, which the header text never does.
    const text = formatAudit({ ...input, statuses: ['over'] });
    expect(text).toMatch(/^ {2}2026-03-03/m);
    expect(text).not.toMatch(/^ {2}2026-03-02/m);
    expect(text).not.toMatch(/^ {2}2026-03-05/m);
  });

  it('names a half day of leave with hours missing, which missing and short leave out', () => {
    const half = (date: string, delta_minutes: number) =>
      day({ date, status: 'half_day_leave', leave: 'end_of_day', delta_minutes });
    const audit = (statuses: LedgerDay['status'][], ...days: LedgerDay[]) =>
      formatAudit({ ...input, ledger: days, statuses });
    const [none, little, all] = [
      half('2026-03-09', 0),
      half('2026-03-10', -input.toleranceMinutes),
      half('2026-03-11', -240),
    ];
    expect(audit(['missing'], none, little, all)).toMatch(
      /\n\n {2}\(no day listed\)\n\n.*ledger\. Hours are missing on 2026-03-11, with half a day of leave: add "half_day_leave" to see it\.$/
    );
    const short = day({ date: '2026-03-13', status: 'short', delta_minutes: -90 });
    expect(audit(['short', 'over'], all, half('2026-03-12', -60), short)).toContain(
      'Hours are also missing on 2026-03-11, 2026-03-12, with half a day of leave: add "half_day_leave" to see them.'
    );
    const over = day({ date: '2026-03-16', status: 'over', delta_minutes: 90 });
    expect(audit(['short', 'over'], all, over)).toContain('Hours are missing on 2026-03-11,');
    // The other day that lacks hours is not in the list either
    const missing = day({ date: '2026-03-17', status: 'missing', delta_minutes: -480 });
    expect(audit(['short'], all, missing)).toContain('Hours are missing on 2026-03-11,');
    for (const text of [
      audit(['missing'], none, little),
      audit(['over'], all),
      audit(['missing', 'half_day_leave'], all),
      audit(['missing'], short),
      formatAudit({ ...input, ledger: [all] }),
      formatAudit({ ...input, ledger: [all], statuses: ['missing'], format: 'table' }),
    ]) {
      expect(text).not.toMatch(/Hours are (also )?missing/);
    }
  });

  it('says that nothing needs attention only when no status was chosen', () => {
    const complete = [day({ status: 'complete', delta_minutes: 0 })];
    expect(formatAudit({ ...input, ledger: complete })).toContain('(nothing needs attention)');
    const chosen = formatAudit({ ...input, ledger: complete, statuses: ['missing'] });
    expect(chosen).toContain('(no day listed)');
    expect(chosen).not.toContain('nothing needs attention');
  });

  it('lists every day in table format', () => {
    const text = formatAudit({ ...input, format: 'table' });
    expect(text).toContain('2026-03-04');
  });

  it('tells the truth in the footer when statuses filters the list', () => {
    // With statuses supplied, rows are missing because they didn't match the
    // filter, not because they are settled. The generic quiet-set sentence
    // ("complete days, weekends, bank holidays... are only counted above") is
    // false in this case, since e.g. the missing day was omitted by the
    // filter, not because it was counted as settled.
    const text = formatAudit({ ...input, statuses: ['over'] });
    expect(text).toContain('filtered to status "over"');
    expect(text).not.toContain('complete days, weekends, bank holidays');
  });
});

describe('formatGaps', () => {
  const gap = (over: Partial<Gap>): Gap => ({
    date: '2026-03-02',
    expected_minutes: 480,
    tracked_minutes: 0,
    missing_minutes: 480,
    half_day_leave: null,
    signed_off: false,
    ...over,
  });

  it('tells the reader to use log_range when nothing is signed off', () => {
    const text = formatGaps({
      employee: { id: 2, name: 'Placeholder Person' },
      startOn: '2026-03-01',
      endOn: '2026-03-05',
      gaps: [gap({})],
      coverage,
      judged,
    });
    expect(text).toContain(
      'Use log_range with the same dates and your daily segments to fill them.'
    );
    expect(text).not.toContain('create_edit_request');
  });

  const none = (known: number, toleranceMinutes?: number, workdays = 5) =>
    formatGaps({
      employee: { id: 2, name: 'Placeholder Person' },
      startOn: '2026-03-01',
      endOn: '2026-03-05',
      gaps: [],
      coverage,
      judged: { workdays, known },
      toleranceMinutes,
    });

  it('says how short a day may be when it finds no gap', () => {
    expect(none(5)).toContain('has the expected hours tracked, or is at most 15 minutes short.');
    expect(none(5, 45)).toContain('or is at most 45 minutes short.');
    expect(none(5, 0)).toContain('has the expected hours tracked.');
    expect(none(5)).not.toContain('at least the expected minutes');
  });

  it('never says there are no gaps on days without expected hours', () => {
    expect(none(3)).toContain('on the 3 of 5 past workdays with expected hours: each of them');
    expect(none(0)).toContain('Missing hours cannot be told');
    expect(none(0)).not.toContain('No gaps');
    expect(none(0, 15, 0)).toContain('Nothing to compare');
    expect(none(0, 15, 0)).not.toContain('No gaps');
  });

  it('gives both parts of the leave, and what they leave of the day', () => {
    const text = formatGaps({
      employee: { id: 2, name: 'Placeholder Person' },
      startOn: '2026-03-01',
      endOn: '2026-03-05',
      gaps: [
        gap({
          expected_minutes: 480,
          tracked_minutes: 60,
          missing_minutes: 90,
          half_day_leave: 'end_of_day',
          leave_minutes: 90,
        }),
      ],
      coverage,
      judged,
    });
    expect(text).toContain('(half-day leave: end_of_day, and 1h30 on leave, so 2h30 is expected)');
  });

  it('sends a day with half a day of leave to log_days', () => {
    const text = formatGaps({
      employee: { id: 2, name: 'Placeholder Person' },
      startOn: '2026-03-01',
      endOn: '2026-03-05',
      gaps: [gap({ missing_minutes: 240, half_day_leave: 'end_of_day' })],
      coverage,
      judged,
    });
    expect(text).toContain('so half is expected');
    expect(text).toContain(
      'Write what was worked on a day with leave for a part of it with log_days'
    );
    expect(text).not.toContain('Use log_range');
  });

  it('marks a shift that does not count as work, in the row of its day', () => {
    const times = { clock_in: '13:00', clock_out: '14:00' };
    const facts = {
      ...{ today: '2026-12-29', leaves: new Map(), reviews: new Set<string>() },
      days: new Map([
        [
          '2026-12-28',
          { day_type: 'workday' as const, expected_minutes: 480, tracked_minutes: 480 },
        ],
      ]),
      shifts: [
        { date: '2026-12-28', ...times, workable: false },
        { date: '2026-12-28', clock_in: '09:00', clock_out: '13:00', workable: true },
        { date: '2026-12-28', clock_in: '14:00', clock_out: '18:00', workable: null },
      ],
    };
    const row = ledgerRow(computeLedger(['2026-12-28'], facts)[0]);
    expect(row).toContain('tracked 8h');
    expect(row).toMatch(/ 09:00-13:00 13:00-14:00 \(not counted as work\) 14:00-18:00$/);
  });

  it('leaves the difference out where the expected hours are not known', () => {
    const row = ledgerRow(
      day({ status: 'no_contract_data', expected_minutes: 0, expected_known: false })
    );
    expect(row).toContain('expected ?');
    expect(ledgerRow(day({ expected_known: false, delta_minutes: 480 }))).not.toContain('min)');
  });

  it('names log_days for a half day only when that day can be written', () => {
    const both = (half: Partial<Gap>) =>
      formatGaps({
        employee: { id: 2, name: 'Placeholder Person' },
        startOn: '2026-03-01',
        endOn: '2026-03-05',
        gaps: [gap({ date: '2026-03-02' }), gap({ half_day_leave: 'end_of_day', ...half })],
        coverage,
        judged,
      });
    expect(both({})).toContain('Write what was worked on a day with leave');
    expect(both({})).toContain('to fill the other days');
    expect(both({ signed_off: true })).not.toContain('worked half');
    const text = formatGaps({
      employee: { id: 2, name: 'Placeholder Person' },
      startOn: '2026-03-01',
      endOn: '2026-03-05',
      gaps: [gap({ signed_off: true }), gap({ half_day_leave: 'end_of_day' })],
      coverage,
      judged,
    });
    expect(text).not.toContain('Use log_range');
    expect(text).toContain('Use create_edit_request instead for that one');
  });

  it('marks a signed-off gap in its row and never tells the reader log_range will take it', () => {
    const text = formatGaps({
      employee: { id: 2, name: 'Placeholder Person' },
      startOn: '2026-03-01',
      endOn: '2026-03-05',
      gaps: [gap({ date: '2026-03-02', signed_off: true })],
      coverage,
      judged,
    });
    expect(text).toMatch(/2026-03-02.*signed off/);
    expect(text).toContain('Every day listed is signed off and closed for writing');
    expect(text).toContain('Use create_edit_request instead');
    expect(text).not.toMatch(
      /Use log_range with the same dates and your daily segments to fill them\./
    );
  });

  it('splits the instruction between open and signed-off days when both are present', () => {
    const text = formatGaps({
      employee: { id: 2, name: 'Placeholder Person' },
      startOn: '2026-03-01',
      endOn: '2026-03-05',
      gaps: [gap({ date: '2026-03-02' }), gap({ date: '2026-03-03', signed_off: true })],
      coverage,
      judged,
    });
    expect(text).toContain(
      'Use log_range with the same dates and your daily segments to fill the days not marked'
    );
    expect(text).toContain('The 1 signed-off day (2026-03-03) is closed for writing');
    expect(text).toContain('will refuse it. Use create_edit_request instead for that one');
  });
});
