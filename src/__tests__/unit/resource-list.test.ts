/** The list of resources comes in time when Factorial does not answer */
import { afterEach, expect, it, vi } from 'vitest';
import { clearCache } from '../../api.js';
import { registerEmployeeResources } from '../../resources/employees.js';
import { connect, inventEmployees, standInFetch } from '../helpers/stand-in.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  clearCache();
});

it('leaves the employees out after 20 seconds, and has them in the next list', async () => {
  clearCache();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  const answer = standInFetch({ '/employees/employees': inventEmployees(2) }, []);
  let go = () => {};
  const held = new Promise<void>(resolve => (go = resolve));
  const asked = vi.fn();
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    asked();
    await held;
    return answer(...args);
  });
  const client = await connect(registerEmployeeResources);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const listed = client.listResources();
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  const ended = vi.fn();
  void listed.then(ended);
  await vi.advanceTimersByTimeAsync(19_000);
  expect(ended).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_000);
  expect((await listed).resources.map(({ name }) => name)).toEqual(['org_chart']);
  go();
  await vi.advanceTimersByTimeAsync(1_000);
  expect((await client.listResources()).resources).toHaveLength(3);
  expect(asked).toHaveBeenCalledTimes(1);
});
