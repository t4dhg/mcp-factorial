/** The guide and the procedures are what a model follows: they have to know every case there is */
import { beforeEach, expect, it, vi } from 'vitest';

import { clearCache } from '../../../api.js';
import { notKnown, stillOpen } from '../../../attendance/planner.js';
import { REGISTRO_HORARIO_GUIDE, registerAttendancePrompts } from '../../../prompts/attendance.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { connect, inventEmployees, standInFetch } from '../../helpers/stand-in.js';

const connected = () =>
  connect(registerAttendanceTool, server => registerAttendancePrompts(server));

const procedure = async (name: string): Promise<string> => {
  const client = await connected();
  const { contents } = await client.readResource({ uri: `factorial://prompts/${name}` });
  return (contents[0] as { text: string }).text;
};

beforeEach(() => {
  clearCache();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
});

it('says what each status of a day means, and what to do today when it is found', async () => {
  const { tools } = await (await connected()).listTools();
  const { statuses } = tools[0].inputSchema.properties as Record<
    string,
    { items: { enum: string[] } }
  >;
  expect(statuses.items.enum).toContain('over');

  const today = await procedure('attendance_today');
  const legend = /Statuses: .*/.exec(REGISTRO_HORARIO_GUIDE)?.[0];
  for (const status of statuses.items.enum) {
    expect(legend, status).toMatch(new RegExp(`\\b${status}\\b`));
    expect(today, status).toMatch(
      new RegExp(`status is (?:[\\w, ]+, )?(?:\\w+ or )?${status}\\b[^.]*(?:write nothing|preview)`)
    );
  }
});

it.each(['audit', 'fill', 'today', 'reconcile', 'fill_days'])(
  'gives the same steps in the guide and in the prompt: %s',
  async name => {
    const steps = await procedure(`attendance_${name}`);
    expect(steps.split('\n').length).toBeGreaterThan(5);
    expect(REGISTRO_HORARIO_GUIDE).toContain(steps);
    // Every step has its number, in order
    const numbers = steps.split('\n').flatMap(line => /^(\d+)\. /.exec(line)?.[1] ?? []);
    expect(numbers).toEqual(numbers.map((_, i) => String(i + 1)));
  }
);

/** What the Data read line says of a day, and the words by which a procedure knows it */
const LEAVE = {
  ...{ id: 1, start_on: '2026-03-02', finish_on: '2026-03-02', deleted_at: null },
  ...{ half_day: null, start_time: null, leave_type_id: 1 },
};
const SHIFT = { date: '2026-03-02', clock_in: '09:00', clock_out: null };
it.each([
  [
    'leave that nobody decided',
    stillOpen([{ ...LEAVE, approved: null } as never], []),
    /^Leave asked for and not decided yet/,
    'leave asked for and not decided yet',
  ],
  [
    'a shift that is open',
    stillOpen([], [{ ...SHIFT, workable: true } as never]),
    /^Shifts without a clock-out/,
    'a shift or a break without an end',
  ],
  [
    'a break that is open',
    stillOpen([], [{ ...SHIFT, workable: false } as never]),
    /^Breaks without an end/,
    'a shift or a break without an end',
  ],
  [
    'a day without a type',
    notKnown([{ date: '2026-03-02', day_type: null }], []),
    /^Factorial does not say whether these are workdays or bank holidays/,
    'Factorial does not say what kind of day it is',
  ],
  [
    'a new type of day',
    notKnown([{ date: '2026-03-02', day_type: 'new' }], []),
    /^Days of a type that is not known here/,
    'a day type or a leave that is not known',
  ],
  [
    'a new part of a day of leave',
    notKnown([], [{ ...LEAVE, approved: true, half_day: 'new' } as never]),
    /^Leave for a part of the day that is not known here/,
    'a day type or a leave that is not known',
  ],
])('writes nothing by itself today with %s', async (_, read, says, words) => {
  expect(read).toMatch(says);
  const step = /^2\. .*$/m.exec(await procedure('attendance_today'))?.[0];
  expect(step).toMatch(/Write nothing, and report its sentence, if it names/);
  expect(step).toContain(words);
});

/** Sentences that keep a model from a wrong write or a wrong report; each was lost once without a failing test */
it.each([
  ['today', 'If today is marked signed off, write nothing'],
  ['today', 'A break that has no end is one too'],
  ['today', 'something could not be read or that Factorial does not say what kind of day it is'],
  ['today', 'the hours of the pattern are not the expected hours of today, within 15 minutes'],
  ['today', 'the preview gives no confirmation_token'],
  [
    'today',
    'it lists fewer records than the pattern has segments, or says that a segment is skipped',
  ],
  ['today', 'it names another shift, also one of yesterday, or leave'],
  ['today', 'This unattended confirmation is allowed only when the employee is the configured'],
  ['today', 'For anybody else, stop and ask.'],
  ['today', 'says not to run it again, or to wait, do not write again'],
  ['today', 'If the status is over, write nothing and report by how much'],
  ['audit', 'List every over day with the size of the excess'],
  ['audit', 'Say how many days are signed off. Those cannot be corrected by writing hours'],
  ['audit', 'A settled day that is signed off is only counted in the summary'],
  ['fill', 'log_range takes them as days that were worked'],
  ['fill', 'If it says not to run it again, do not. If it says to wait a minute, wait.'],
  ['fill', 'ask the person to confirm that new one'],
  ['fill_days', 'If it says not to run it again, do not. If it says to wait a minute, wait.'],
  ['fill_days', 'also writes on a weekend, a bank holiday, a day with half a day or some hours'],
  ['fill_days', 'a day with leave that is not decided yet and a day without contract data'],
  ['fill_days', 'leaves out a segment that overlaps an existing shift'],
  ['reconcile', 'Use an audit with format table, which also has the days that need nothing'],
  ['reconcile', 'known absences on a workday have no leave on their day'],
])('keeps the words of a step: %s, %s', async (name, words) => {
  expect(await procedure(`attendance_${name}`)).toContain(words);
});

it('reads every day for a comparison with known absences, also a complete one', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-10T09:00:00Z') });
  try {
    const row = { id: '1', employee_id: '2', date: '2026-03-02' };
    vi.stubGlobal(
      'fetch',
      standInFetch({
        '/employees/employees': inventEmployees(3),
        '/locations/locations': [],
        '/attendance/worked_times': [{ ...row, day_type: 'workday', tracked_minutes: 480 }],
        '/attendance/estimated_times': [{ ...row, expected_minutes: 480, time_unit: 'minute' }],
        '/attendance/reviews': [],
        '/timeoff/leaves': [],
        '/attendance/shifts': [],
      })
    );
    const { messages } = await (
      await connected()
    ).getPrompt({
      name: 'attendance_reconcile',
      arguments: {
        ...{ known_absences: '2 March', employee_id: '2' },
        ...{ start_on: '2026-03-02', end_on: '2026-03-02' },
      },
    });
    expect((messages[0].content as { text: string }).text).toMatch(/2026-03-02 +workday +complete/);
  } finally {
    vi.useRealTimers();
  }
});

it('is true about audits of several people, records and who the server acts for', () => {
  for (const old of [
    'covers **one employee**',
    'neither can be altered',
    'identity (`FACTORIAL_EMPLOYEE_ID`)',
    'Every workday should',
    'Re-running the identical call is safe',
    'never queues a write that cannot succeed',
  ]) {
    expect(REGISTRO_HORARIO_GUIDE).not.toContain(old);
  }
  expect(REGISTRO_HORARIO_GUIDE).toContain('With `employee_ids` it gives the totals of several');
  expect(REGISTRO_HORARIO_GUIDE).toContain('It only counts the `over` ones');
  expect(REGISTRO_HORARIO_GUIDE).toContain('with a whole or half day of leave are never `over`');
  expect(REGISTRO_HORARIO_GUIDE).toContain('An audit with `employee_ids` has no such line');
  expect(REGISTRO_HORARIO_GUIDE).toContain('those of the whole company when there is none');
});
