/** Arguments whose loss on the way to Factorial no other test would notice */
import { beforeEach, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { registerContractsTool } from '../../../tools/contracts.js';
import { registerTrainingTool } from '../../../tools/training.js';
import { callText, connect, listedIds, standInFetch } from '../../helpers/stand-in.js';

beforeEach(() => {
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
  clearCache();
});

it('gives the page of the contracts of one person that was asked for', async () => {
  const contract = (id: string, effective_on: string) => ({ id, employee_id: '1', effective_on });
  vi.stubGlobal(
    'fetch',
    standInFetch({
      '/contracts/contract-versions': [contract('1', '2020-01-01'), contract('2', '2021-01-01')],
    })
  );
  const client = await connect(registerContractsTool);
  const page = async (number: number) =>
    listedIds(
      await callText(client, 'factorial_contracts', {
        action: 'list',
        employee_id: 1,
        page: number,
        limit: 1,
      })
    );
  expect([...(await page(1)), ...(await page(2))].sort()).toEqual(['1', '2']);
});

it('lists the breaks alone when only they are asked for', async () => {
  const shift = (id: string, workable: boolean) => ({
    id,
    employee_id: '1',
    date: '2020-01-01',
    clock_in: '09:00',
    clock_out: '10:00',
    minutes: 60,
    reference_date: '2020-01-01',
    in_source: null,
    out_source: null,
    observations: null,
    location_type: null,
    half_day: null,
    workplace_id: null,
    time_settings_break_configuration_id: null,
    workable,
  });
  vi.stubGlobal(
    'fetch',
    standInFetch({ '/attendance/shifts': [shift('1', true), shift('2', false)] })
  );
  const client = await connect(registerAttendanceTool);
  const text = await callText(client, 'factorial_attendance', {
    action: 'list',
    employee_id: 1,
    start_on: '2020-01-01',
    end_on: '2020-01-01',
    workable: false,
  });
  expect(listedIds(text)).toEqual(['2']);
});

it('sends the first and the last day of a new training session', async () => {
  const sent: unknown[] = [];
  vi.stubGlobal('fetch', (_input: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Promise.resolve(Response.json({ data: [] }));
    sent.push(JSON.parse(init.body as string));
    return Promise.resolve(Response.json({ id: '9', training_id: '4', name: 'One' }));
  });
  await callText(await connect(registerTrainingTool), 'factorial_training', {
    action: 'create_session',
    training_id: 4,
    name: 'One',
    starts_on: '2020-01-01',
    ends_on: '2020-01-02',
  });
  expect(sent).toEqual([
    expect.objectContaining({
      starts_at: expect.stringContaining('2020-01-01'),
      ends_at: expect.stringContaining('2020-01-02'),
    }),
  ]);
});
