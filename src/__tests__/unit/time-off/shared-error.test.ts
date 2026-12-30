import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api/index.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { callText, connect, inventEmployees, standInFetch } from '../../helpers/stand-in.js';

// Calls that wait for one refresh of the login get one error, and that of a
// timeout has a message that cannot be changed
const shared = new DOMException('The token request took too long', 'TimeoutError');
const login = { kind: 'user', login: { employee_id: '1' } };
vi.mock('../../../auth/mode.js', async original => ({
  ...(await original<typeof import('../../../auth/mode.js')>()),
  getUserLogin: () => login.login,
  writeActor: () => login,
}));
vi.mock('../../../auth/user-token.js', () => ({
  getUserAccessToken: () => Promise.reject(shared),
}));

beforeEach(() => {
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  clearCache();
  const people = inventEmployees(2).map(person => ({ ...person, timeoff_manager_id: '1' }));
  const leave = {
    employee_id: '1',
    leave_type_id: '1',
    start_on: '2026-06-15',
    finish_on: '2026-06-15',
    half_day: null,
    description: null,
    deleted_at: null,
  };
  const leaves = [
    { ...leave, id: '1', approved: true },
    { ...leave, id: '2', approved: false },
    { ...leave, id: '3', approved: null },
  ];
  vi.stubGlobal(
    'fetch',
    standInFetch({ '/employees/employees': people, '/timeoff/leaves': leaves })
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('an error that several calls share gets the state of no other leave', async () => {
  const client = await connect(registerTimeOffTool);
  const answers = await Promise.all(
    [1, 2, 3].map(id =>
      callText(client, 'factorial_time_off', { action: 'update', id, description: 'x' })
    )
  );
  const why = 'Error: The token request took too long';
  expect(answers).toEqual([
    `${why}. Before this, the leave was already approved.`,
    `${why}. Before this, the leave was already rejected.`,
    why,
  ]);
  await client.close();
});
