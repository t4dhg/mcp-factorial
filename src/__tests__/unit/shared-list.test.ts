/** Several who need the whole employee list at the same moment read it once */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearCache, getEmployee, getTeam, listAllEmployees, listTeams } from '../../api.js';
import { getEmployeesTogether } from '../../api/employees.js';
import { cache } from '../../cache.js';
import { inventEmployees, standInFetch, type StandInRequest } from '../helpers/stand-in.js';

let requests: StandInRequest[];
const lists = () => requests.filter(({ path }) => path === '/employees/employees').length;

beforeEach(() => {
  clearCache();
  requests = [];
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubGlobal('fetch', standInFetch({ '/employees/employees': inventEmployees(3) }, requests));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('reads the list once for several unknown employees', async () => {
  const found = await Promise.allSettled([91, 92, 93].map(id => getEmployee(id)));
  expect(found.map(one => one.status === 'rejected' && one.reason.message)).toEqual(
    [91, 92, 93].map(id => `Employee with ID ${id} not found.`)
  );
  expect(lists()).toBe(1);
});

it('does not give a read from before a change to who asks after it', async () => {
  const before = listAllEmployees();
  cache.invalidatePrefix('employees');
  const after = await listAllEmployees();
  expect(lists()).toBe(2);
  expect(after).not.toBe(await before);
  // The read from before has ended and took nothing of the later one away
  expect(await listAllEmployees()).toBe(after);
  expect(lists()).toBe(2);
});

it('is still shared after an older read has ended', async () => {
  const answer = vi.mocked(fetch);
  const waiting: Array<() => void> = [];
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    const response = await answer(...args);
    await new Promise<void>(resolve => waiting.push(resolve));
    return response;
  });
  const older = listAllEmployees();
  await vi.waitFor(() => expect(waiting).toHaveLength(1));
  cache.invalidatePrefix('employees');
  const newer = listAllEmployees();
  await vi.waitFor(() => expect(waiting).toHaveLength(2));
  waiting[0]();
  await older;
  const joined = listAllEmployees();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(waiting).toHaveLength(2);
  waiting[1]();
  expect(await joined).toBe(await newer);
});

it('is not shared by calls that began with another login', async () => {
  const login = vi.spyOn(await import('../../auth/attribution.js'), 'callLogin');
  login.mockReturnValueOnce('first').mockReturnValueOnce('second');
  await Promise.all([listAllEmployees(), listAllEmployees()]);
  expect(lists()).toBe(2);
});

it('reads again after a read that failed', async () => {
  const answer = vi.mocked(fetch);
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json({}, { status: 403 })));
  const failed = await Promise.allSettled([listAllEmployees(), listAllEmployees()]);
  expect(failed.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
  vi.stubGlobal('fetch', answer);
  expect(await listAllEmployees()).toHaveLength(3);
});

it('shares the read of any other list or record too', async () => {
  const teams = [{ id: 1, name: 'Team', employee_ids: [], lead_ids: [] }];
  vi.stubGlobal('fetch', standInFetch({ '/teams/teams': teams }, requests));
  await Promise.all([listTeams(), listTeams(), listTeams()]);
  expect(requests).toHaveLength(1);
  await Promise.allSettled([getTeam(1), getTeam(1)]);
  expect(requests).toHaveLength(2);
});

it('does not tell who asks for one employee that the read of many failed', async () => {
  const answer = vi.mocked(fetch);
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
    /ids/.test(url) ? Promise.resolve(Response.json({}, { status: 403 })) : answer(url, init)
  );
  const together = getEmployeesTogether(Array.from({ length: 40 }, (_, at) => at + 1));
  expect(await getEmployee(2)).toMatchObject({ id: '2' });
  await together;
});
