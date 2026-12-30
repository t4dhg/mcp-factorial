/** Two calls about one record at the same moment: the second one sees what the first one did */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

import { clearCache } from '../../../api/index.js';
import { registerAtsTool } from '../../../tools/ats.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerLocationsTool } from '../../../tools/locations.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerTeamsTool } from '../../../tools/teams.js';
import { registerTrainingTool } from '../../../tools/training.js';
import { registerWorkAreasTool } from '../../../tools/work-areas.js';
import { callText, connect } from '../../helpers/stand-in.js';

type Body = Record<string, unknown>;
let client: Client;
/** What each path holds; every record is there with the values it was given */
let held: Record<string, Body>;
let log: string[];
/** The answers of writes that a test holds back, by path */
let gates: Record<string, () => Promise<void>>;
let answered: Body;
let lists: Record<string, Body[]>;

beforeEach(async () => {
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
  clearCache();
  [held, log, gates, answered] = [{}, [], {}, {}];
  lists = { '/api_public/credentials': [{ id: '1', company_id: '1' }] };
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const path = new URL(input).pathname.replace(/^.*\/resources/, '');
    const id = /\/(\d+)$/.exec(path)?.[1];
    const method = init?.method ?? 'GET';
    log.push(`${method} ${path}`);
    if (method !== 'GET') {
      const body = JSON.parse(String(init?.body)) as Body;
      await gates[path]?.();
      // Under this name in the record
      if (/time_records/.test(path)) body.observations = body.description;
      const action = /^(.*)\/(archive|terminate)$/.exec(path);
      const at = id || !action ? path : `${action[1]}/${body.id}`;
      held[at] = { ...held[at], ...body };
      return Response.json({ id: id ?? '900', ...held[at], ...answered });
    }
    return Response.json(id ? { id, ...held[path] } : { data: lists[path] ?? [] });
  });
  client = await connect(
    ...[registerAtsTool, registerEmployeesTool, registerLocationsTool, registerProjectsTool],
    ...[registerTeamsTool, registerTrainingTool, registerWorkAreasTool]
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const at = '/project_management';
describe.each<[string, string, string, string, string?]>([
  ['factorial_employees', 'update', 'first_name', '/employees/employees/7'],
  ['factorial_teams', 'update', 'name', '/teams/teams/7'],
  ['factorial_locations', 'update', 'name', '/locations/locations/7'],
  ['factorial_work_areas', 'update', 'name', '/locations/work_areas/7'],
  ['factorial_training', 'update', 'name', '/trainings/trainings/7'],
  ['factorial_training', 'update_session', 'name', '/trainings/sessions/7'],
  ['factorial_ats', 'update_posting', 'title', '/ats/job_postings/7'],
  ['factorial_ats', 'update_candidate', 'first_name', '/ats/candidates/7'],
  ['factorial_projects', 'update', 'name', `${at}/projects/7`],
  ['factorial_projects', 'update_time', 'description', `${at}/time_records/7`, 'observations'],
])('%s %s', (tool, action, param, path, field = param) => {
  it('says to the second of two what the first one wrote', async () => {
    held[path] = { [field]: 'Old' };
    const [first, second] = await Promise.all(
      ['First', 'Second'].map(value => callText(client, tool, { action, id: 7, [param]: value }))
    );
    expect(first).toContain(`Before: ${param} "Old".`);
    expect(second).toContain(`Before: ${param} "First".`);
    expect(held[path][field]).toBe('Second');
  });
});

it('asks again for the second of two terminations, and says which day the first one gave', async () => {
  const path = '/employees/employees/7';
  held[path] = { full_name: 'Person 7', email: 'person7@example.com' };
  const end = (terminated_on: string, confirm?: boolean) =>
    callText(client, 'factorial_employees', { action: 'terminate', id: 7, terminated_on, confirm });
  await end('2026-01-31');
  const both = ['2026-01-31', '2026-02-28'].map(day => end(day, true));
  const [first, second] = await Promise.all(both);
  expect(first).toMatch(/^Employee terminated/);
  expect(second).toContain('already has the termination date 2026-01-31');
  expect(second).toContain('Nothing has been changed');
  expect(log.filter(line => line.startsWith('POST'))).toHaveLength(1);
});

describe('calls about different records', () => {
  const [seven, eight] = ['/teams/teams/7', '/teams/teams/8'];
  const update = (id: number) =>
    callText(client, 'factorial_teams', { action: 'update', id, name: 'New' });
  let release: () => void;
  const hold = (path: string) => {
    const held = new Promise<void>(resolve => (release = resolve));
    gates[path] = () => held;
  };

  it('do not wait for each other, and neither does a read', async () => {
    hold(seven);
    const waiting = update(7);
    await vi.waitFor(() => expect(log).toContain(`PATCH ${seven}`));
    expect(await update(8)).toContain('Team updated');
    expect(log).toContain(`PATCH ${eight}`);
    expect(await callText(client, 'factorial_teams', { action: 'get', id: 7 })).toContain('Team');
    release();
    expect(await waiting).toContain('Team updated');
  });

  it('are made at the same time when they have other names', async () => {
    hold('/teams/teams');
    const create = (name: string) =>
      callText(client, 'factorial_teams', { action: 'create', name });
    const all = [create('One'), create('Two'), create(' one ')];
    const posts = () => log.filter(line => line === 'POST /teams/teams').length;
    await vi.waitFor(() => expect(posts()).toBe(2));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(posts()).toBe(2);
    release();
    await Promise.all(all);
    expect(posts()).toBe(3);
  });

  /** How many of these creations were sent while none had an answer */
  const sentTogether = async (tool: string, path: string, all: Body[]) => {
    hold(path);
    const calls = all.map(args => callText(client, tool, args));
    const posts = () => log.filter(line => line === `POST ${path}`).length;
    await vi.waitFor(() => expect(posts()).toBeGreaterThan(0));
    await new Promise(resolve => setTimeout(resolve, 20));
    const together = posts();
    release();
    await Promise.all(calls);
    expect(posts()).toBe(all.length);
    return together;
  };

  const person = { action: 'create_candidate', first_name: 'Ana', last_name: 'One' };
  const application = { action: 'create_application', job_posting_id: 1, candidate_id: 2 };
  const area = { action: 'create', name: 'North', location_id: 1 };
  const session = { action: 'create_session', training_id: 1, name: 'First' };
  it.each<[string, number, string, string, Body, Body]>([
    [
      'one email under two names',
      1,
      'ats',
      '/ats/candidates',
      { ...person, email: 'a@example.com' },
      { ...person, first_name: 'Anna', email: 'A@example.com' },
    ],
    [
      'two emails',
      2,
      'ats',
      '/ats/candidates',
      { ...person, email: 'a@example.com' },
      { ...person, email: 'b@example.com' },
    ],
    [
      'another posting',
      2,
      'ats',
      '/ats/applications',
      application,
      { ...application, job_posting_id: 3 },
    ],
    [
      'another candidate',
      2,
      'ats',
      '/ats/applications',
      application,
      { ...application, candidate_id: 3 },
    ],
    ['one application twice', 1, 'ats', '/ats/applications', application, application],
    [
      'another location',
      2,
      'work_areas',
      '/locations/work_areas',
      area,
      { ...area, location_id: 2 },
    ],
    [
      'another training',
      2,
      'training',
      '/trainings/sessions',
      session,
      { ...session, training_id: 2 },
    ],
    [
      'an argument that is not used',
      1,
      'ats',
      '/ats/job_postings',
      { action: 'create_posting', title: 'One' },
      { action: 'create_posting', title: 'One', job_posting_id: 3, email: 'a@example.com' },
    ],
  ])('%s: %d sent together', async (_, together, tool, path, one, other) => {
    expect(await sentTogether(`factorial_${tool}`, path, [one, other])).toBe(together);
  });

  it('go on after one that failed', async () => {
    gates[seven] = () => Promise.reject(new Error('No connection'));
    const failed = update(7);
    const next = update(7);
    expect(await failed).toMatch(/^Error: /);
    delete gates[seven];
    expect(await next).toContain('Team updated');
  });
});

describe('an archived work area', () => {
  const act = (action: string) => callText(client, 'factorial_work_areas', { action, id: 7 });
  const path = '/locations/work_areas/7';

  it.each([
    ['archive', '2026-01-01', 'Work area archived. It was archived before as well.'],
    ['archive', null, 'Work area archived:'],
    ['unarchive', null, 'Work area unarchived. It was not archived before either.'],
    ['unarchive', undefined, 'Work area unarchived:'],
    ['unarchive', '2026-01-01', 'Work area unarchived:'],
  ])('%s of one with archived_at %s', async (action, archived_at, said) => {
    held[path] = { name: 'North', location_id: '4', archived_at };
    answered = { id: '7', archived_at: action === 'archive' ? '2026-01-01' : null };
    expect((await act(action)).startsWith(said)).toBe(true);
    expect(log.filter(line => !line.startsWith('GET'))).toHaveLength(1);
  });

  it.each([
    ['archive', '2026-01-01', 'It was archived before as well.'],
    ['unarchive', null, 'It was not archived before either.'],
  ])('%s says it, also when its answer cannot be used', async (action, archived_at, said) => {
    // An earlier read is not what it is now
    held[path] = { name: 'North', archived_at: archived_at ? null : '2026-01-01' };
    await callText(client, 'factorial_work_areas', { action: 'get', id: 7 });
    held[path] = { name: 'North', archived_at };
    gates[`/locations/work_areas/${action}`] = () => Promise.reject(new Error('No connection'));
    expect(await act(action)).toMatch(new RegExp(`^Error: .*${said}`, 's'));
  });
});

describe('assign_worker', () => {
  const assign = () =>
    callText(client, 'factorial_projects', {
      action: 'assign_worker',
      project_id: 4,
      employee_id: 5,
    });

  it('names what the answer does not show', async () => {
    answered = { employee_id: '6' };
    expect(await assign()).toMatch(
      /^Worker assigned, but Factorial's answer does not show the value given for: employee_id\. Do not assign it again; check with list_workers\.\n/
    );
    lists['/project_management/project_workers'] = [
      { id: '700', project_id: '4', employee_id: '5' },
    ];
    expect(await assign()).toMatch(
      /does not show .*There was already one[^:]*: project worker 700/
    );
    lists = {};
    answered = {};
    clearCache();
    expect(await assign()).toMatch(/^Worker assigned:\n/);
  });
});
