/** A creation that repeats a record says so, also when nobody knows whether it was made */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

import { clearCache } from '../../../api.js';
import { listSameRecords } from '../../../api/same-records.js';
import { registerAtsTool } from '../../../tools/ats.js';
import { registerLocationsTool } from '../../../tools/locations.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerTeamsTool } from '../../../tools/teams.js';
import { registerTrainingTool } from '../../../tools/training.js';
import { registerWorkAreasTool } from '../../../tools/work-areas.js';
import { callText, connect, standInFetch, type StandInRequest } from '../../helpers/stand-in.js';

type Stored = { id: string } & Record<string, unknown>;

/** Each creation, the record it repeats, others that only look like it, and what is said */
const CREATIONS: Array<{
  tool: string;
  args: Record<string, unknown>;
  path: string;
  same: Record<string, unknown>;
  others: Array<Record<string, unknown>>;
  said: string;
  /** What narrows the list, as Factorial documents it */
  sent?: Record<string, string>;
}> = [
  ...[
    ['factorial_teams', 'create', '/teams/teams', 'team'],
    ['factorial_locations', 'create', '/locations/locations', 'location'],
    ['factorial_projects', 'create', '/project_management/projects', 'project'],
    ['factorial_training', 'create', '/trainings/trainings', 'training'],
  ].map(([tool, action, path, kind]) => ({
    tool,
    args: { action, name: 'North  one' },
    path,
    same: { name: ' north One' },
    others: [{ name: 'North one 2' }, { name: 'North' }],
    said: `There was already one with this name: ${kind} 700, " north One".`,
  })),
  {
    tool: 'factorial_work_areas',
    args: { action: 'create', name: 'North', location_id: 4 },
    path: '/locations/work_areas',
    same: { name: 'North', location_id: '4', archived_at: '2026-01-01' },
    others: [
      { name: 'North', location_id: '5' },
      { name: 'South', location_id: '4' },
    ],
    said: 'There was already one with this name at this location: work area 700, "North", archived.',
    sent: { 'location_ids[]': '4' },
  },
  {
    tool: 'factorial_training',
    args: { action: 'create_session', training_id: 4, name: 'Day one', starts_on: '2026-03-02' },
    path: '/trainings/sessions',
    same: { training_id: '4', name: 'day one', starts_at: '2026-03-02T09:00:00.000Z' },
    others: [
      { training_id: '4', name: 'Day one', starts_at: '2026-03-09' },
      { training_id: '4', name: 'Day one', starts_at: null },
      { training_id: '5', name: 'Day one', starts_at: '2026-03-02' },
      { training_id: '4', name: 'Day two', starts_at: '2026-03-02' },
    ],
    said: 'There was already one with this name in this training on this day: session 700, "day one".',
    sent: { 'training_ids[]': '4' },
  },
  {
    tool: 'factorial_ats',
    args: { action: 'create_posting', title: 'Baker' },
    path: '/ats/job_postings',
    same: { title: 'Baker', status: 'draft' },
    others: [{ title: 'Head baker', status: 'draft' }],
    said: 'There was already one with this title: job posting 700, "Baker", draft.',
  },
  {
    tool: 'factorial_ats',
    args: {
      ...{ action: 'create_candidate', first_name: 'Ann', last_name: 'Example' },
      email: 'Ann@example.com',
    },
    path: '/ats/candidates',
    same: { email: 'ann@example.com', full_name: 'Ann Example' },
    others: [
      { email: 'joann@example.com', full_name: 'Ann Example' },
      { email: null, full_name: 'Ann Example' },
    ],
    said: 'There was already one with this email: candidate 700, "Ann Example".',
  },
  {
    tool: 'factorial_ats',
    args: { action: 'create_application', job_posting_id: 4, candidate_id: 5 },
    path: '/ats/applications',
    same: { ats_job_posting_id: '4', ats_candidate_id: '5' },
    others: [
      { ats_job_posting_id: '4', ats_candidate_id: '6' },
      { ats_job_posting_id: '6', ats_candidate_id: '5' },
    ],
    said: 'There was already one of this candidate for this job posting: application 700.',
    sent: { ats_job_posting_id: '4', 'ats_candidate_ids[]': '5' },
  },
  {
    tool: 'factorial_projects',
    args: { action: 'assign_worker', project_id: 4, employee_id: 5 },
    path: '/project_management/project_workers',
    same: { project_id: '4', employee_id: '5', assigned: false },
    others: [
      { project_id: '4', employee_id: '6' },
      { project_id: '6', employee_id: '5' },
    ],
    said: 'There was already one for this person on this project: project worker 700, not assigned now.',
    sent: { 'project_ids[]': '4', 'employee_ids[]': '5' },
  },
  {
    tool: 'factorial_projects',
    args: { action: 'create_time', project_worker_id: 4, attendance_shift_id: 5 },
    path: '/project_management/time_records',
    same: { project_worker_id: '4', attendance_shift_id: '5' },
    others: [
      { project_worker_id: '4', attendance_shift_id: '6' },
      { project_worker_id: '6', attendance_shift_id: '5' },
    ],
    said: 'There was already one of this project worker for this shift: time record 700.',
    sent: { 'project_worker_ids[]': '4', 'attendance_shift_ids[]': '5' },
  },
  {
    // The day of the shift can be another one
    tool: 'factorial_projects',
    args: {
      ...{ action: 'create_time', project_worker_id: 4, attendance_shift_id: 5 },
      ...{ date: '2026-03-02', minutes: 60 },
    },
    path: '/project_management/time_records',
    same: { project_worker_id: '4', attendance_shift_id: '5', date: '2026-03-01' },
    others: [{ project_worker_id: '4', attendance_shift_id: '6', date: '2026-03-02' }],
    said: 'There was already one of this project worker for this shift: time record 700.',
    sent: { 'project_worker_ids[]': '4', 'attendance_shift_ids[]': '5' },
  },
  {
    tool: 'factorial_projects',
    args: { action: 'create_time', project_worker_id: 4, date: '2026-03-02', minutes: 60 },
    path: '/project_management/time_records',
    same: { project_worker_id: '4', date: '2026-03-02', attendance_shift_id: '5' },
    others: [
      { project_worker_id: '4', date: '2026-03-03' },
      { project_worker_id: '6', date: '2026-03-02' },
    ],
    said: 'There was already one of this project worker on this day: time record 700.',
    sent: { 'project_worker_ids[]': '4' },
  },
];

let client: Client;
let records: Record<string, Stored[]>;
let requests: StandInRequest[];
/** What a read of the list answers instead, if anything */
let reading: ((of: string) => Promise<Response>) | undefined;
/** Whether the answer to a write gets lost */
let lost: boolean;

beforeEach(async () => {
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
  clearCache();
  [requests, reading, lost] = [[], undefined, false];
  records = { '/api_public/credentials': [{ id: '1', company_id: '1' }] };
  const serve = standInFetch(records, requests);
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const answer = serve(input, init);
    const { method, path, body } = requests[requests.length - 1];
    if (method === 'GET')
      return reading && path !== '/api_public/credentials' ? reading(path) : answer;
    const made = { id: '900', ...(body as object) };
    (records[path] ??= []).push(made);
    return Promise.resolve(lost ? new Response('', { status: 502 }) : Response.json(made));
  });
  client = await connect(
    ...[registerAtsTool, registerLocationsTool, registerProjectsTool],
    ...[registerTeamsTool, registerTrainingTool, registerWorkAreasTool]
  );
});

const ALREADY = /There (was|were) already/;

describe.each(CREATIONS)(
  '$tool $args.action',
  ({ tool, args, path, same, others, said, sent = {} }) => {
    const fill = (...all: Array<Record<string, unknown>>) => {
      records[path] = all.map((record, i) => ({ id: String(700 + i), ...record }));
    };
    const writes = () => requests.filter(({ method }) => method !== 'GET').length;

    it('names the record that is there, also on the second page, and still writes', async () => {
      fill(same, ...others);
      expect(await callText(client, tool, args)).toContain(said);
      expect(writes()).toBe(1);
      const read = requests.find(r => r.path === path && r.method === 'GET');
      const filters = [...(read?.query ?? [])].filter(([name]) => !/^(page|limit)$/.test(name));
      expect(Object.fromEntries(filters)).toEqual(sent);

      fill(same, ...Array.from({ length: 130 }, () => others[0]));
      records[path].push(...records[path].splice(0, 1));
      expect(await callText(client, tool, args)).toContain(said);
    });

    it('names the first one to the second of two that are sent at the same moment', async () => {
      fill(...others);
      const answers = await Promise.all([1, 2].map(() => callText(client, tool, args)));
      expect(answers.map(text => ALREADY.test(text))).toEqual([false, true]);
      expect(answers[1]).toMatch(/There was already one [^:]*: [\w ]+ 900\b/);
      expect(writes()).toBe(2);
    });

    it('says nothing of records that only look like it', async () => {
      fill(...others);
      expect(await callText(client, tool, args)).not.toMatch(ALREADY);
      fill();
      expect(await callText(client, tool, args)).not.toMatch(/already|could not be read: look/);
    });

    it('names the first one when a write whose result is not known is sent again', async () => {
      fill(...others);
      lost = true;
      const first = await callText(client, tool, args);
      expect(first).toMatch(/not known|unknown|may have/i);
      expect(first).not.toMatch(ALREADY);
      lost = false;
      expect(await callText(client, tool, args)).toMatch(
        /There was already one [^:]*: [\w ]+ 900\b/
      );
    });

    it('says what was there in the error of a write whose result is not known', async () => {
      fill(same);
      lost = true;
      expect(await callText(client, tool, args)).toContain(said);
    });

    it('writes and says it when the list cannot be read or has not the fields', async () => {
      fill(same);
      reading = () => Promise.resolve(Response.json({ errors: ['No'] }, { status: 403 }));
      expect(await callText(client, tool, args)).toMatch(
        /Whether there was already .* could not be/
      );
      expect(writes()).toBe(1);
      // Once: trying again would only make the creation wait
      reading = of => Promise.resolve(Response.json({}, { status: of === path ? 503 : 403 }));
      vi.stubEnv('FACTORIAL_MAX_RETRIES', '3');
      requests.length = 0;
      await callText(client, tool, args);
      expect(requests.filter(r => r.path === path && r.method === 'GET')).toHaveLength(1);
      reading = undefined;
      records[path] = [{ id: '1', other: 'x' }];
      expect(await callText(client, tool, args)).toMatch(
        /Whether there was already .* could not be/
      );
    });
  }
);

describe('somebody who is on the project already', () => {
  const args = { action: 'assign_worker', project_id: 4, employee_id: 5 };
  const path = '/project_management/project_workers';
  const writes = () => requests.filter(({ method }) => method !== 'GET');

  it('is not assigned again', async () => {
    const one = { project_id: '4', employee_id: '5' };
    records[path] = [
      { id: '700', ...one, assigned: false },
      { id: '701', ...one, assigned: true },
    ];
    const text = await callText(client, 'factorial_projects', args);
    expect(text).toContain('Error: employee 5 is on project 4 already, as project worker 701.');
    expect(text).toContain('Nothing was sent.');
    expect(writes()).toEqual([]);
  });

  it('does not keep others from being assigned', async () => {
    records[path] = [
      { id: '700', project_id: '4', employee_id: '6', assigned: true },
      { id: '701', project_id: '6', employee_id: '5', assigned: true },
    ];
    expect(await callText(client, 'factorial_projects', args)).toMatch(/^Worker assigned/);
    expect(writes()).toHaveLength(1);
  });
});

it.each([undefined, '', '  '])('sends no training session with the name %j', async name => {
  const args = { action: 'create_session', training_id: 4, name };
  const text = await callText(client, 'factorial_training', args);
  expect(text).toMatch(/^Error: name is required/);
  expect(requests).toEqual([]);
});

it('does not wait long for the list', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  records['/teams/teams'] = [];
  reading = () => new Promise(() => {});
  const text = callText(client, 'factorial_teams', { action: 'create', name: 'A' });
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  await vi.advanceTimersByTimeAsync(5_000);
  vi.useRealTimers();
  expect(await text).toContain('could not be read: look at the list');
});

it('names five of many, and keeps a name on its line', async () => {
  records['/teams/teams'] = Array.from({ length: 7 }, (_, i) => ({ id: `${i}`, name: 'a\nb' }));
  const text = await callText(client, 'factorial_teams', { action: 'create', name: 'A b' });
  expect(text).toContain('There were already 7 with this name: team 0, "a b"; team 1, ');
  expect(text).toContain('; and 2 more. If this was meant');
});

it('knows a name however its accents are written', async () => {
  records['/teams/teams'] = [{ id: '1', name: 'Dirección'.normalize('NFD') }];
  const args = { action: 'create', name: 'DIRECCIÓN'.normalize('NFC') };
  expect(await callText(client, 'factorial_teams', args)).toContain('already one with this name');
});

it('reads nothing for a posting that still has to be confirmed', async () => {
  const args = { action: 'create_posting', title: 'Baker', status: 'published' };
  expect(await callText(client, 'factorial_ats', args)).toContain('confirm');
  expect(requests).toEqual([]);
});

describe('the day of a training session', () => {
  const sessions = (starts_at: string | null, wanted?: string) => {
    records = { '/trainings/sessions': [{ id: '1', training_id: '4', name: 'One', starts_at }] };
    vi.stubGlobal('fetch', standInFetch(records));
    return listSameRecords('session', { training_id: 4, name: 'One', starts_at: wanted });
  };
  beforeEach(() => vi.stubEnv('TZ', 'Europe/Madrid'));
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['2026-03-01T23:00:00.000Z', '2026-03-02', 1],
    ['2026-03-01T23:30:00Z', '2026-03-02T00:30:00+01:00', 1],
    ['2026-03-02T09:00:00Z', '2026-03-02', 1],
    ['2026-03-01T09:00:00Z', '2026-03-02', 0],
    ['2026-03-02', '2026-03-03', 0],
    [null, '2026-03-02', 0],
  ])('%s and %s', async (stored, wanted, count) => {
    expect(await sessions(stored, wanted)).toHaveLength(count);
  });

  it('does not matter when the new one has none', async () => {
    expect(await sessions('2026-03-02')).toHaveLength(1);
    const args = { action: 'create_session', training_id: 4, name: 'One' };
    const text = await callText(await connect(registerTrainingTool), 'factorial_training', args);
    expect(text).toContain('already one with this name in this training: session 1');
    expect(text).not.toContain('on this day');
  });

  it('is an error when no session has the field', async () => {
    records = { '/trainings/sessions': [{ id: '1', training_id: '4', name: 'One' }] };
    vi.stubGlobal('fetch', standInFetch(records));
    const wanted = { training_id: 4, name: 'One', starts_at: '2026-03-02' };
    await expect(listSameRecords('session', wanted)).rejects.toThrow('starts_at');
  });
});
