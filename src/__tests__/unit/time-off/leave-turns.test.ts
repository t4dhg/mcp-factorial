import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api.js';
import { inTurn } from '../../../attendance/turns.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { callText, connect, inventEmployees, standInFetch } from '../../helpers/stand-in.js';

const LEAVES = '/timeoff/leaves';
type Leave = { id: string } & Record<string, unknown>;

let leaves: Leave[];
/** What was sent, in its order: `create`, `approve 1`, and so on */
let sent: string[];
/** Leaves whose decision waits until this is called */
let release: () => void;
let held: Promise<void> | undefined;
/** The same for the creations of person 2 */
let heldNew: Promise<void> | undefined;

const leave = (id: string, more: Record<string, unknown> = {}): Leave => ({
  id,
  company_id: '1',
  employee_id: '2',
  employee_full_name: 'Person 2',
  leave_type_id: '1',
  leave_type_name: null,
  start_on: '2026-06-15',
  finish_on: '2026-06-15',
  half_day: null,
  description: null,
  reason: null,
  approved: null,
  start_time: null,
  hours_amount_in_cents: null,
  updated_at: '2026-01-01T00:00:00Z',
  created_at: '2026-01-01T00:00:00Z',
  deleted_at: null,
  duration_attributes: null,
  days_taken: 1,
  ...more,
});

beforeEach(() => {
  clearCache();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
  vi.stubEnv('FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS', 'true');
  sent = [];
  held = undefined;
  heldNew = undefined;
  leaves = [
    leave('1', { employee_id: '1', employee_full_name: 'Person 1' }),
    leave('2', { employee_id: '3', employee_full_name: 'Person 3' }),
  ];
  const people = inventEmployees(3).map(person => ({ ...person, timeoff_manager_id: '1' }));
  const read = standInFetch({
    '/employees/employees': people,
    '/timeoff/leave_types': [{ id: '1', name: 'Holidays' }],
    [LEAVES]: leaves,
  });
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    // Every answer takes a moment, so that calls sent together overlap
    await new Promise(resolve => setTimeout(resolve, 2));
    const method = init?.method ?? 'GET';
    if (method === 'GET') return read(input, init);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const path = new URL(input).pathname.replace(/^.*\/leaves\/?/, '');
    const action = /approve|reject/.exec(path)?.[0];
    if (path === '') {
      sent.push(`create for ${body.employee_id}`);
      if (String(body.employee_id) === '2') await heldNew;
      leaves.push(
        leave(String(leaves.length + 1), { ...body, employee_id: `${body.employee_id}` })
      );
      return Response.json(leaves.at(-1), { status: 201 });
    }
    const one = leaves.find(({ id }) => id === (/\d+/.exec(path)?.[0] ?? String(body.id)));
    sent.push(`${action ?? 'update'} ${one?.id}`);
    if (one?.id === '1') await held;
    Object.assign(one ?? {}, action ? { approved: action === 'approve' } : body);
    return Response.json(one);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const together = async (...calls: Array<Record<string, unknown>>) => {
  const client = await connect(registerTimeOffTool);
  // What has to be asked first is asked before any of them is sent
  for (const args of calls.filter(({ confirm }) => confirm)) {
    const question = await callText(client, 'factorial_time_off', { ...args, confirm: undefined });
    expect(question).toContain('`confirm: true`');
  }
  const ready: Array<Record<string, unknown>> = [];
  for (const args of calls) {
    if (args.action !== 'create') ready.push(args);
    else {
      const preview = await callText(client, 'factorial_time_off', args);
      const [, confirmation_token] = /confirmation_token: (\S+)/.exec(preview) ?? [];
      expect(confirmation_token).toBeDefined();
      ready.push({ ...args, confirmation_token });
    }
  }
  return Promise.all(ready.map(args => callText(client, 'factorial_time_off', args)));
};
const create = (employee_id: number) => ({
  action: 'create',
  employee_id,
  leave_type_id: 1,
  start_on: '2026-07-01',
  finish_on: '2026-07-01',
});

it('creates no second leave when the same call is confirmed twice at the same time', async () => {
  const [first, second] = await together(create(2), create(2));
  expect(first).not.toContain('already');
  expect(second).toContain('Something is there now that the preview did not show');
  expect(second).toContain('There is already a leave at that time: leave 3');
  expect(sent).toEqual(['create for 2']);
});

it('asks before it reverses a decision that was sent at the same time', async () => {
  const [approved, rejected] = await together(
    { action: 'approve', id: 1 },
    { action: 'reject', id: 1, confirm: true }
  );
  expect(approved).not.toContain('Before this');
  expect(rejected).toContain('ALREADY APPROVED');
  expect(rejected).toContain('This reverses the decision that it has now');
  expect(sent).toEqual(['approve 1']);
});

it('says so for a change too, and goes on after one that failed', async () => {
  const [failed, , updated] = await together(
    { action: 'update', id: 1 },
    { action: 'approve', id: 1 },
    { action: 'update', id: 1, description: 'x' }
  );
  expect(failed).toMatch(/^Error/);
  expect(updated).toContain('Before this, the leave was already approved.');
});

it('waits for no other leave, no other person and no attendance', async () => {
  held = new Promise(resolve => (release = resolve));
  const waiting = together(
    { action: 'approve', id: 1 },
    { action: 'update', id: 1, description: 'x' }
  );
  await vi.waitFor(() => expect(sent).toEqual(['approve 1']));
  const others = await together({ action: 'approve', id: 2 }, create(3), create(2), {
    action: 'get_leave',
    id: 1,
  });
  expect(others.filter(text => text.startsWith('Error'))).toEqual([]);
  // An attendance write of a person who is not known waits for attendance only
  await inTurn(undefined, () => Promise.resolve());
  await inTurn(2, () => Promise.resolve());
  expect(sent).not.toContain('update 1');
  release();
  await waiting;
  expect(sent.at(-1)).toBe('update 1');
});

it('lets a cancellation wait for a decision on the same leave', async () => {
  held = new Promise(resolve => (release = resolve));
  const waiting = together(
    { action: 'approve', id: 1 },
    { action: 'cancel', id: 1, confirm: true }
  );
  await vi.waitFor(() => expect(sent).toEqual(['approve 1']));
  await together(create(3));
  expect(sent).toEqual(['approve 1', 'create for 3']);
  release();
  await waiting;
  expect(sent).toHaveLength(3);
});

it('lets a creation wait for one of the same person only', async () => {
  heldNew = new Promise(resolve => (release = resolve));
  const later = { start_on: '2026-08-03', finish_on: '2026-08-03' };
  const waiting = together(create(2), { ...create(2), ...later });
  await vi.waitFor(() => expect(sent).toEqual(['create for 2']));
  await together(create(3));
  expect(sent).toEqual(['create for 2', 'create for 3']);
  release();
  await waiting;
  expect(sent.at(-1)).toBe('create for 2');
});
