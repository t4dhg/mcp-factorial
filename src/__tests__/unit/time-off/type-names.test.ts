import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api/index.js';
import { clearResolvedNames } from '../../../attendance/identity.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import leavesFixture from '../../fixtures/leaves.json' with { type: 'json' };
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';

const TYPES = '/timeoff/leave-types';
// Factorial leaves the name in the leave itself empty
const leave = (id: string, leave_type_id: string, more = {}) => ({
  ...leavesFixture.data[0],
  id,
  leave_type_id,
  leave_type_name: null,
  employee_id: '2',
  approved: null,
  deleted_at: null,
  ...more,
});

describe('the name of the type of a leave', () => {
  let company: Parameters<typeof standInFetch>[0];
  let requests: StandInRequest[];

  beforeEach(() => {
    vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '3');
    vi.stubEnv('FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS', 'true');
    clearCache();
    clearResolvedNames();
    requests = [];
    company = {
      '/employees/employees': inventEmployees(3).map(e => ({ ...e, timeoff_manager_id: '1' })),
      '/timeoff/leaves': [
        leave('7', '2'),
        leave('8', '3'),
        leave('9', '99'),
        leave('10', '2', { leave_type_name: 'Its own' }),
      ],
      [TYPES]: [
        { id: '2', name: 'Holidays' },
        { id: '3', name: 'Moving house' },
      ],
    };
    vi.stubGlobal('fetch', standInFetch(company, requests));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const timeOff = async (args: Record<string, unknown>) =>
    callText(await connect(registerTimeOffTool), 'factorial_time_off', args);
  const rows = (text: string) =>
    (JSON.parse(/\[\n[\s\S]*?\n\]/.exec(text)?.[0] ?? '[]') as Array<Record<string, unknown>>).map(
      row => [row.id, row.leave_type_name]
    );
  const expected = [
    ['7', 'Holidays'],
    ['8', 'Moving house'],
    ['9', null],
    ['10', 'Its own'],
  ];

  it('is on each row of a list, from one read of the types', async () => {
    expect(rows(await timeOff({ action: 'list_leaves' }))).toEqual(expected);
    expect(requests.filter(({ path }) => path.endsWith(TYPES))).toHaveLength(1);
  });

  it('is on each row of those pending for the caller', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
    expect(rows(await timeOff({ action: 'list_leaves', pending_for_me: true }))).toEqual(expected);
  });

  it('is on one leave, in the question before a cancellation and in an approval for somebody else', async () => {
    expect(await timeOff({ action: 'get_leave', id: 8 })).toContain(
      '"leave_type_name": "Moving house"'
    );
    expect(await timeOff({ action: 'cancel', id: 8 })).toContain('"Moving house", ');
    const approve = { action: 'approve', override_approver: true, override_reason: 'Asked to' };
    expect(await timeOff({ ...approve, id: 8 })).toContain('("Moving house"');
    expect(await timeOff({ ...approve, id: 9 })).toContain('(leave type 99');
  });

  it('is left out, and nothing else is, when the types cannot be read', async () => {
    delete company[TYPES];
    expect(rows(await timeOff({ action: 'list_leaves' }))).toEqual(
      expected.map(([id, name]) => [id, name === 'Its own' ? name : null])
    );
    expect(await timeOff({ action: 'cancel', id: 8 })).toContain('leave type 3, ');
  });

  it('stays with its leave when the pending ones are narrowed to a type', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
    const text = await timeOff({ action: 'list_leaves', pending_for_me: true, leave_type_id: 3 });
    expect(rows(text)).toEqual([['8', 'Moving house']]);
  });

  it('is found on every page of the types', async () => {
    const many = Array.from({ length: 249 }, (_, i) => ({ id: String(500 + i), name: 'Other' }));
    company[TYPES] = [...many.slice(0, 120), { id: '3', name: 'Moving house' }, ...many.slice(120)];
    expect(await timeOff({ action: 'get_leave', id: 8 })).toContain('"Moving house"');
  });

  it('is left out when a type comes in another shape, and the answer is not', async () => {
    company[TYPES] = [null, { id: '2', name: { en: 'Holidays' } }, { id: '3', name: 5 }] as never;
    // The list reader needs an ID in each record, so give it the list as it is
    const standIn = globalThis.fetch;
    vi.stubGlobal('fetch', async (address: string, init?: RequestInit) =>
      String(address).includes(TYPES)
        ? Response.json({ data: company[TYPES], meta: { has_next_page: false } })
        : standIn(address, init)
    );
    expect(rows(await timeOff({ action: 'list_leaves' }))).toEqual(
      expected.map(([id, name]) => [id, name === 'Its own' ? name : null])
    );
    expect(await timeOff({ action: 'cancel', id: 8 })).toContain('leave type 3, ');
  });

  it.each([true, false])('does not decide whether a token fits (read first: %s)', async first => {
    const types = company[TYPES];
    const approve = {
      action: 'approve',
      id: 8,
      override_approver: true,
      override_reason: 'Asked to',
    };
    if (!first) delete company[TYPES];
    const preview = await timeOff(approve);
    expect(preview).toContain(first ? '("Moving house"' : '(leave type 3');
    clearCache();
    if (first) delete company[TYPES];
    else company[TYPES] = types;
    const confirmation_token = /confirmation_token: "?([^"\s]+)/.exec(preview)?.[1];
    await timeOff({ ...approve, confirmation_token });
    expect(requests.filter(({ method }) => method !== 'GET')).toHaveLength(1);
  });

  it('is cut when it is very long', async () => {
    company[TYPES] = [{ id: '3', name: 'x'.repeat(300) }];
    const approve = { action: 'approve', override_approver: true, override_reason: 'Asked to' };
    expect(await timeOff({ ...approve, id: 8 })).toContain(`("${'x'.repeat(200)}"`);
  });

  it.each([
    ['first day', { start_on: '2025-01-02' }, {}],
    ['last day', { finish_on: '2031-01-02' }, {}],
    ['type', { leave_type_id: '2' }, {}],
    ['approver', {}, { timeoff_manager_id: '2' }],
    ['nothing', {}, {}],
  ])('a token fits only what was shown: %s changed', async (what, ofLeave, ofPerson) => {
    const approve = {
      action: 'approve',
      id: 8,
      override_approver: true,
      override_reason: 'Asked to',
    };
    const preview = await timeOff(approve);
    company['/timeoff/leaves'] = [leave('8', '3', ofLeave)];
    company['/employees/employees'] = company['/employees/employees'].map(person => ({
      ...person,
      ...ofPerson,
    }));
    clearCache();
    const confirmation_token = /confirmation_token: "?([^"\s]+)/.exec(preview)?.[1];
    await timeOff({ ...approve, confirmation_token });
    expect(requests.filter(({ method }) => method !== 'GET')).toHaveLength(
      what === 'nothing' ? 1 : 0
    );
  });

  it('is waited for while the leave is read, for five seconds at most', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const standIn = globalThis.fetch;
    vi.stubGlobal('fetch', async (address: string, init?: RequestInit) => {
      if (String(address).includes(TYPES)) return new Promise<Response>(() => undefined);
      if (/leaves\/8/.test(address)) await new Promise(resolve => setTimeout(resolve, 11_000));
      return standIn(address, init);
    });
    let text = '';
    const call = timeOff({ action: 'cancel', id: 8 }).then(answer => (text = answer));
    await vi.advanceTimersByTimeAsync(10_900);
    expect(text).toBe('');
    await vi.advanceTimersByTimeAsync(200);
    await call;
    vi.useRealTimers();
    expect(text).toContain('leave type 3, ');
  });
});
