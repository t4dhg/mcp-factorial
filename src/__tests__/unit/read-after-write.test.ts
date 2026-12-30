/**
 * A read that comes after a write shows what the write changed: no read of the
 * same kind of record may come from the cache. Each pair of a write and a read
 * that is kept starts with an empty cache, because one read can fill it for
 * another.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, CALLS, page } from '../helpers/api-calls.js';

/** One invented record with the fields that every kind of record needs */
const RECORD = {
  company_id: '1',
  employee_id: '7',
  employee_ids: ['7'],
  first_name: 'Ann',
  last_name: 'Example',
  full_name: 'Ann Example',
  email: 'ann@example.com',
  name: 'A',
  title: 'A',
  description: null,
  active: true,
  approved: null,
  half_day: null,
  timeoff_manager_id: '3',
  location_id: '4',
  project_id: '3',
  training_id: '3',
  task_id: '8',
  project_worker_id: '3',
  attendance_shift_id: '4',
  ats_job_posting_id: '3',
  ats_candidate_id: '4',
  job_catalog_role_id: '3',
  job_catalog_level_id: '3',
  leave_type_id: '3',
  leave_type_name: null,
  start_on: '2026-03-02',
  finish_on: '2026-03-02',
  effective_on: '2026-01-01',
  date: '2026-03-02',
  reference_date: '2026-03-02',
  clock_in: '09:00',
  clock_out: '10:00',
  updated_at: '2026-01-01T00:00:00Z',
  created_at: '2026-01-01T00:00:00Z',
  deleted_at: null,
};

/** What was asked for, such as `/teams/teams` for all and `/teams/teams/7` for one */
let asked: { method: string; path: string }[];

beforeEach(() => {
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '3');
  vi.stubEnv('FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS', 'true');
  vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) => {
    const path = new URL(input).pathname.replace(/^.*\/resources/, '');
    const method = init?.method ?? 'GET';
    const id = path.split('/')[3];
    asked.push({ method, path: path.replaceAll('-', '_') });
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as object) : {};
    if (method !== 'GET') {
      // What a write has to show to be believed; one in doubt clears everything
      const archived_at = path.endsWith('/archive') ? '2026-03-02' : null;
      const record = { ...RECORD, archived_at, ...body, id: '7' };
      return Promise.resolve(Response.json(path.endsWith('_destroy') ? [record] : record));
    }
    return Promise.resolve(
      Response.json(
        id
          ? { ...RECORD, id }
          : { data: ['3', '7'].map(one => ({ ...RECORD, id: one })), meta: { total: 2 } }
      )
    );
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  api.clearCache();
});

const names = Object.keys(CALLS).filter(name => !/^download/.test(name));
const isRead = (name: string) => /^(list|get|search|count)/.test(name);

/** What a call asks for; an answer it cannot use is not the subject here */
async function requestsOf(name: string) {
  asked = [];
  await CALLS[name]().catch(() => undefined);
  return asked;
}

/** The same for a read, of the first two pages if it is a list: each page is kept by itself */
async function pagesOf(read: string) {
  const all: string[] = [];
  for (const one of [1, 2]) {
    page.page = one;
    all.push(...(await requestsOf(read)).map(({ path }) => path));
  }
  return all;
}

const times = (paths: string[], path: string) => paths.filter(one => one === path).length;

it('is not answered from the cache', async () => {
  /** The reads that are answered from the cache the second time, with their paths */
  const kept: Record<string, string[]> = {};
  for (const read of names.filter(isRead)) {
    api.clearCache();
    const first = await pagesOf(read);
    if ((await pagesOf(read)).length < first.length) kept[read] = first;
  }
  const pairs: string[] = [];
  const stale: string[] = [];
  const unsent = new Set<string>();
  for (const write of names.filter(name => !isRead(name))) {
    for (const [read, paths] of Object.entries(kept)) {
      api.clearCache();
      await pagesOf(read);
      // The list, and the record 7 that every call but a creation changes
      const written = (await requestsOf(write))
        .filter(({ method }) => method !== 'GET')
        .map(({ path }) => path.split('/').slice(0, 3).join('/'))
        .flatMap(list => (/^create/.test(write) ? [list] : [list, `${list}/7`]));
      if (written.length === 0) unsent.add(write);
      const changed = written.filter(path => paths.includes(path));
      if (changed.length === 0) continue;
      pairs.push(`${write}, then ${read}`);
      const again = await pagesOf(read);
      if (changed.some(path => times(again, path) < times(paths, path)))
        stale.push(pairs.at(-1) ?? '');
    }
  }
  expect(stale).toEqual([]);
  // A write that failed before it sent anything would look fine
  expect([...unsent]).toEqual([]);
  // Every list that is kept and can be written was looked at
  expect([...new Set(pairs.map(pair => pair.split(' ').at(-1)))].sort()).toEqual([
    'getEmployee',
    'getEmployeeWithContract',
    'getJobPosting',
    'getLocation',
    'getPeople',
    'getProject',
    'getTeam',
    'getTraining',
    'getUnknownIdNote',
    'getWorkArea',
    'listAllEmployees',
    'listEmployees',
    'listEmployeesByJobLevel',
    'listEmployeesByJobRole',
    'listJobPostings',
    'listLocations',
    'listProjects',
    'listTeams',
    'listTrainings',
    'listWorkAreas',
    'searchEmployees',
  ]);
});

/** Records that hold something about the one that was changed, on another path */
it.each([
  ['unenrollFromTraining', 'getTraining', '/trainings/trainings/7'],
  ['unenrollFromTraining', 'listTrainings', '/trainings/trainings'],
  ['deleteLocation', 'listWorkAreas', '/locations/work_areas'],
  ['deleteLocation', 'getWorkArea', '/locations/work_areas/7'],
])('after %s, %s reads again', async (write, read, path) => {
  api.clearCache();
  const ask = async (name: string) => (await requestsOf(name)).map(one => one.path);
  expect(await ask(read)).toContain(path);
  expect(await ask(read)).not.toContain(path);
  await ask(write);
  expect(await ask(read)).toContain(path);
});

it.each([404, 409, 422])('reads again after a write that was refused with %i', async status => {
  const answer = globalThis.fetch;
  let title = 'before';
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    if ((init?.method ?? 'GET') !== 'GET') {
      title = 'after';
      return Response.json({ errors: ['refused'] }, { status });
    }
    await answer(input, init);
    return Response.json({ ...RECORD, id: '7', name: title });
  });
  expect((await api.getTeam(7)).name).toBe('before');
  expect((await api.getTeam(7)).name).toBe('before');
  await expect(api.updateTeam(7, { name: 'x' })).rejects.toThrow();
  expect((await api.getTeam(7)).name).toBe('after');
});
