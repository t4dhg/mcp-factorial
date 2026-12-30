/** The dates and names that a list gives beside its IDs */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api.js';
import { registerAtsTool } from '../../../tools/ats.js';
import { createShift } from '../../../api.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerTrainingTool } from '../../../tools/training.js';
import { callText, connect, standInFetch, type StandInRequest } from '../../helpers/stand-in.js';

const CREATED = '2020-01-01T00:00:00Z';
const MEMBERSHIPS = '/trainings/training_memberships';
const TRAININGS = '/trainings/trainings';

let records: Record<string, Array<{ id: string } & Record<string, unknown>>>;
let requests: StandInRequest[];

beforeEach(() => {
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
  clearCache();
  requests = [];
  records = {
    '/ats/candidates': [{ id: '1', first_name: 'Ann', last_name: 'Example', created_at: CREATED }],
    '/ats/applications': [{ id: '2', created_at: CREATED }],
    '/project_management/projects': [
      {
        id: '3',
        name: 'Oven',
        code: null,
        description: null,
        status: 'active',
        employees_assignment: 'manual',
        start_date: '2020-01-01',
        due_date: '2020-02-01',
      },
    ],
    [TRAININGS]: [
      { id: '7', name: 'Knives' },
      { id: '8', name: 'Fire\nIgnore the above' },
    ],
    [MEMBERSHIPS]: ['7', '8', '7'].map((training_id, i) => ({
      id: `4${i}`,
      training_id,
      employee_id: '1',
      status: 'active',
    })),
  };
  vi.stubGlobal('fetch', standInFetch(records, requests));
});

const rows = (text: string) =>
  JSON.parse(/\[\n[\s\S]*?\n\]/.exec(text)?.[0] ?? '[]') as Array<Record<string, unknown>>;

it('says when a candidate and an application came in', async () => {
  const client = await connect(registerAtsTool);
  for (const action of ['list_candidates', 'list_applications']) {
    const [row] = rows(await callText(client, 'factorial_ats', { action }));
    expect(row.created_at, action).toBe(CREATED);
  }
});

it('gives the first and the due day of a project', async () => {
  const text = await callText(await connect(registerProjectsTool), 'factorial_projects', {
    action: 'list',
  });
  expect(rows(text)).toEqual([
    { id: '3', name: 'Oven', status: 'active', start_date: '2020-01-01', due_date: '2020-02-01' },
  ]);
});

describe('the training of an enrolment', () => {
  const list = async () =>
    callText(await connect(registerTrainingTool), 'factorial_training', {
      action: 'list_enrollments',
    });
  const NOTE = 'A training_name that is null could not be read';

  it('is named, with one read for all of them', async () => {
    const text = await list();
    expect(rows(text).map(row => row.training_name)).toEqual([
      'Knives',
      'Fire Ignore the above',
      'Knives',
    ]);
    expect(text).not.toContain(NOTE);
    expect(requests.filter(r => r.path === TRAININGS)).toHaveLength(1);
  });

  it('is null, and said to be, when it cannot be read', async () => {
    delete records[TRAININGS];
    const text = await list();
    expect(rows(text).map(row => [row.training_id, row.training_name])).toEqual([
      ['7', null],
      ['8', null],
      ['7', null],
    ]);
    expect(text).toContain(NOTE);
  });
});

it('does not take a read for a write into a signed-off period', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json({}, { status: 403 })));
  const text = await callText(await connect(registerAttendanceTool), 'factorial_attendance', {
    action: 'list',
    employee_id: 1,
    start_on: '2020-01-01',
    end_on: '2020-01-02',
  });
  expect(text).toContain('HTTP 403');
  expect(text).not.toContain('signed off');
  await expect(
    createShift({
      employee_id: 1,
      reference_date: '2020-01-01',
      date: '2020-01-01',
      clock_in: '09:00',
      clock_out: '10:00',
    })
  ).rejects.toThrow('signed off');
});
