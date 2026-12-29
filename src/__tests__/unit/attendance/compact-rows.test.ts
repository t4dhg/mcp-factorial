/** Whose a shift is in the short rows of a list */
import { beforeEach, expect, it, vi } from 'vitest';

import { clearCache } from '../../../api.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { callText, connect, standInFetch } from '../../helpers/stand-in.js';

const DAY = '2026-03-02';
const shift = (id: string, employee_id: string) => ({
  ...{ id, employee_id, date: DAY, reference_date: DAY, clock_in: '09:00', clock_out: '10:00' },
  ...{ in_source: null, out_source: null, observations: null, location_type: null, minutes: 60 },
  ...{ half_day: null, workable: true, workplace_id: null },
  time_settings_break_configuration_id: null,
});

beforeEach(() => {
  clearCache();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubGlobal(
    'fetch',
    standInFetch({ '/attendance/shifts': [shift('1', '2'), shift('2', '3'), shift('3', '2')] })
  );
});

it.each([
  [{ employee_ids: [] }, ['2', '3', '2']],
  [{}, ['2', '3', '2']],
  [{ employee_ids: [2, 3] }, ['2', '3', '2']],
  [{ ids: [1, 2, 3] }, ['2', '3', '2']],
  [{ employee_id: 2 }, [undefined, undefined]],
  [{ me: '2' }, [undefined, undefined]],
])('is said unless the list is of one person: %j', async ({ me = '', ...whose }, expected) => {
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', me);
  const text = await callText(await connect(registerAttendanceTool), 'factorial_attendance', {
    ...{ action: 'list', start_on: DAY, end_on: DAY, fields: 'compact' },
    ...whose,
  });
  const rows = JSON.parse(/^\[[^]*?\n\]/m.exec(text)?.[0] ?? '') as Array<{ employee_id?: string }>;
  expect(rows.map(row => row.employee_id)).toEqual(expected);
});
