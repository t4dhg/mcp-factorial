import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

vi.stubEnv('FACTORIAL_API_KEY', 'test-key');

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const { registerTimeOffTool } = await import('../../../tools/time-off.js');
const { confirmationManager } = await import('../../../confirmation.js');
const { clearResolvedNames } = await import('../../../attendance/identity.js');
const { clearCache } = await import('../../../api.js');
const { auditLogger } = await import('../../../audit.js');
const { OPERATION_POLICIES } = await import('../../../write-safety.js');

type Result = { content: Array<{ text: string }>; isError?: boolean };
type Handler = (args: Record<string, unknown>) => Promise<Result>;

function capture(): {
  handler: Handler;
  config: { description: string; inputSchema: Record<string, { description?: string }> };
} {
  let handler: Handler | undefined;
  let config: unknown;
  const fake = {
    registerTool: (_name: string, cfg: unknown, fn: Handler) => {
      config = cfg;
      handler = fn;
    },
  } as unknown as McpServer;
  registerTimeOffTool(fake);
  if (!handler) throw new Error('tool not registered');
  const send = handler;
  // A confirmation is the answer to a question, unless a token is
  const answered: Handler = async (args, ...rest) => {
    if (args.confirm !== true || args.confirmation_token) return send(args, ...rest);
    const question = await send({ ...args, confirm: undefined }, ...rest);
    const asked = question.content[0].text.includes('`confirm: true`');
    return asked ? send(args, ...rest) : question;
  };
  return { handler: answered, config: config as never };
}

const TOKEN = /confirmation_token: ([0-9a-f]{32})/;

const person = (id: string, full_name: string, timeoff_manager_id: string | null) => ({
  id,
  first_name: full_name.split(' ')[0],
  last_name: full_name.split(' ')[1],
  full_name,
  manager_id: null,
  timeoff_manager_id,
  active: true,
});

const leave = (id: string, employee_id: string, approved: boolean | null) => ({
  id,
  employee_id,
  leave_type_id: '1',
  start_on: '2026-02-04',
  finish_on: '2026-02-06',
  half_day: null,
  approved,
  description: null,
  deleted_at: null,
});

/**
 * The caller is employee 2. Employee 3's leave is routed to the caller,
 * employee 4's to employee 5, and employee 6 has no approver on record.
 */
let employees: Array<ReturnType<typeof person>>;
let leaves: Array<ReturnType<typeof leave>>;
let requests: Array<{
  method: string;
  path: string;
  search: URLSearchParams;
  body?: Record<string, unknown>;
}>;
/** When false the mock ignores include_pending, as an API that dropped the parameter would */
let honourPendingFilter: boolean;
/** When true the single-employee endpoint answers 404, forcing the list fallback */
let directEmployeeMissing: boolean;

const posts = () => requests.filter(r => r.method === 'POST');
const decisions = () => posts().map(r => [r.path.split('/resources')[1], r.body]);
let needsAnotherApproval = false;
/** What Factorial answers to a decision, when it is not the leave itself */
let decisionAnswer: unknown;
/** The status of an answer that refuses a decision or does not carry it */
let decisionStatus = 200;
const gets = (path: string) => requests.filter(r => r.method === 'GET' && r.path.endsWith(path));

function routeFetch() {
  mockFetch.mockImplementation(async (input: string, init?: { method?: string; body?: string }) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    const path = url.pathname;
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    requests.push({ method, path, search: url.searchParams, body });
    const ok = (json: unknown) => ({
      ok: true,
      status: 200,
      json: async () => json,
      text: async () => JSON.stringify(json),
    });
    const list = (data: unknown[]) =>
      ok({ data, meta: { has_next_page: false, total: data.length, limit: 100 } });
    const notFound = { ok: false, status: 404, json: async () => ({}), text: async () => '' };

    const employee = /\/employees\/employees\/(\d+)$/.exec(path);
    if (employee) {
      if (directEmployeeMissing) return notFound;
      const found = employees.find(e => e.id === employee[1]);
      return found ? ok(found) : notFound;
    }
    if (path.endsWith('/employees/employees')) return list(employees);

    const decision = /\/timeoff\/leaves\/(approve|reject)$/.exec(path);
    if (decision && method === 'POST') {
      if (decisionStatus !== 200) {
        const errors = JSON.stringify({ errors: ['No'] });
        return new Response(errors, { status: decisionStatus });
      }
      if (decisionAnswer !== undefined) return ok(decisionAnswer);
      const found = leaves.find(l => l.id === body?.id);
      const approved = decision[1] === 'approve' ? (needsAnotherApproval ? null : true) : false;
      return found ? ok({ ...found, approved }) : notFound;
    }
    const single = /\/timeoff\/leaves\/(\d+)$/.exec(path);
    if (single) {
      const found = leaves.find(l => l.id === single[1]);
      return found ? ok(found) : notFound;
    }
    if (path.endsWith('/timeoff/leaves')) {
      const ids = url.searchParams.getAll('employee_ids[]');
      const pendingOnly = honourPendingFilter && url.searchParams.get('include_pending') === 'true';
      return list(
        leaves.filter(
          l =>
            (ids.length === 0 || ids.includes(l.employee_id)) &&
            (!pendingOnly || l.approved === null)
        )
      );
    }
    throw new Error(`unrouted ${method} ${path}`);
  });
}

/** The JSON array a list response carries after its heading line */
function rows(text: string): Array<Record<string, unknown>> {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  return JSON.parse(text.slice(start, end + 1)) as Array<Record<string, unknown>>;
}

beforeEach(() => {
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
  // These tests are about routing. They run under a company API key with
  // decisions allowed; the attribution rule has its own file.
  vi.stubEnv('FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS', 'true');
  employees = [
    person('2', 'Placeholder Caller', '9'),
    person('3', 'Routed Report', '2'),
    person('4', 'Other Report', '5'),
    person('5', 'Other Approver', null),
    person('6', 'Unassigned Person', null),
  ];
  leaves = [
    leave('11', '3', null),
    leave('12', '4', null),
    leave('13', '6', null),
    leave('14', '3', true),
  ];
  requests = [];
  honourPendingFilter = true;
  needsAnotherApproval = false;
  decisionAnswer = undefined;
  decisionStatus = 200;
  directEmployeeMissing = false;
  mockFetch.mockReset();
  routeFetch();
  clearCache();
  clearResolvedNames();
  confirmationManager.clear();
  auditLogger.clear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
});

describe('list_leaves approver fields', () => {
  it('carries the approver id, the approver name and routed_to_me on every row', async () => {
    const { handler } = capture();
    const text = (await handler({ action: 'list_leaves' })).content[0].text;
    const byId = Object.fromEntries(rows(text).map(r => [r.id as string, r]));

    expect(byId['11']).toMatchObject({
      timeoff_manager_id: '2',
      timeoff_manager_name: 'Placeholder Caller',
      routed_to_me: true,
    });
    expect(byId['12']).toMatchObject({
      timeoff_manager_id: '5',
      timeoff_manager_name: 'Other Approver',
      routed_to_me: false,
    });
    expect(byId['13']).toMatchObject({
      timeoff_manager_id: null,
      timeoff_manager_name: null,
      routed_to_me: false,
    });
  });

  it('names a person without a full name by the first and the last one', async () => {
    clearCache();
    const at = employees.findIndex(({ id }) => id === '3');
    employees[at] = {
      ...employees[at],
      full_name: null,
      first_name: 'Ann',
      last_name: 'Other',
    } as never;
    const own = leaves.findIndex(({ id }) => id === '11');
    for (const employee_full_name of [undefined, null, '']) {
      leaves[own] = { ...leaves[own], employee_full_name } as never;
      clearCache();
      const text = (await capture().handler({ action: 'list_leaves' })).content[0].text;
      expect(rows(text).find(({ id }) => id === '11')).toMatchObject({
        employee_name: 'Ann Other',
      });
    }
  });

  it('says when the approver is not active, in lists, records, refusals and previews', async () => {
    const { handler } = capture();
    const ask = async (args: Record<string, unknown>) => (await handler(args)).content[0].text;
    const decide = { action: 'approve', id: 12 };
    const override = { ...decide, override_approver: true, override_reason: 'Asked to' };
    const all = async () => [
      await ask({ action: 'list_leaves' }),
      await ask({ action: 'get_leave', id: 12 }),
      await ask(decide),
      await ask(override),
    ];
    const other = employees.findIndex(({ id }) => id === '5');
    for (const active of [undefined, null, true]) {
      clearCache();
      employees[other] = { ...employees[other], active } as (typeof employees)[number];
      const [list, one, ...texts] = await all();
      expect(texts.join()).not.toMatch(/timeoff_manager_active|not active/);
      const marks = rows(list).filter(row => 'timeoff_manager_active' in row);
      expect(marks.map(row => [row.id, row.timeoff_manager_active])).toEqual(
        active ? [] : [['12', null]]
      );
      expect(one.includes('"timeoff_manager_active": null')).toBe(!active);
      const short = await ask({ action: 'list_leaves', fields: 'compact' });
      expect(rows(short).map(row => [row.id, row.timeoff_manager_active])).toEqual(
        rows(list).map(row => [row.id, row.timeoff_manager_active])
      );
    }
    clearCache();
    employees[other] = { ...employees[other], active: false } as (typeof employees)[number];
    const [list, one, refusal, preview] = await all();
    const marked = rows(list).filter(row => 'timeoff_manager_active' in row);
    expect(marked).toMatchObject([{ id: '12', timeoff_manager_active: false }]);
    expect(one).toMatch(/"timeoff_manager_active": ?false/);
    expect(refusal).toContain(
      'is routed to Other Approver (employee 5), who is not active, not to'
    );
    expect(preview).toContain('its approver Other Approver (employee 5), who is not active.');
    expect(decisions()).toEqual([]);
  });

  it('says when the person whose leave it is is not active', async () => {
    const { handler } = capture();
    const ask = async (args: Record<string, unknown>) => (await handler(args)).content[0].text;
    const list = await ask({ action: 'list_leaves' });
    const of12 = rows(list).find(({ id }) => id === '12')?.employee_id as string;
    const person = employees.findIndex(({ id }) => id === of12);
    for (const active of [undefined, null, true, false]) {
      clearCache();
      employees[person] = { ...employees[person], active } as (typeof employees)[number];
      const marked = rows(await ask({ action: 'list_leaves' })).filter(r => 'employee_active' in r);
      const one = await ask({ action: 'get_leave', id: 12 });
      if (active === false) {
        expect(marked.length).toBeGreaterThan(0);
        expect(marked.every(r => r.employee_id === of12 && r.employee_active === false)).toBe(true);
        expect(one).toMatch(/"employee_active": ?false/);
      } else if (active) {
        expect(marked).toEqual([]);
        expect(one).not.toContain('employee_active');
      } else {
        expect(marked.length).toBeGreaterThan(0);
        expect(marked.every(r => r.employee_id === of12 && r.employee_active === null)).toBe(true);
        expect(one).toMatch(/"employee_active": ?null/);
      }
      const short = await ask({ action: 'list_leaves', fields: 'compact' });
      expect(rows(short).filter(r => 'employee_active' in r)).toHaveLength(marked.length);
    }
  });

  it('says that the person is not active before and after a decision', async () => {
    const { handler } = capture();
    const ask = async (args: Record<string, unknown>) => (await handler(args)).content[0].text;
    const override = { override_approver: true, override_reason: 'Asked' };
    const texts = async () => {
      clearCache();
      return [
        await ask({ action: 'approve', id: 12 }),
        await ask({ action: 'approve', id: 12, ...override }),
        await ask({ action: 'approve', id: 11 }),
      ];
    };
    for (const text of await texts()) expect(text).not.toContain('not active');
    for (const id of ['11', '12']) {
      const of = leaves.find(one => one.id === id)!.employee_id;
      const i = employees.findIndex(one => one.id === of);
      employees[i] = { ...employees[i], active: false } as (typeof employees)[number];
      leaves.find(one => one.id === id)!.approved = null;
    }
    const [refusal, preview, done] = await texts();
    expect(refusal).toMatch(/leave 12 of [^,]+ \(employee \d+\), who is not active, 2026/);
    expect(preview).toMatch(/leave 12 of [^,]+ \(employee \d+\), who is not active, 2026/);
    expect(done).toMatch(/^Leave approved\. [^.]+ \(employee \d+\) is not active\.\n/);
  });

  it('says who has left though called active, of the person and of the approver', async () => {
    const { handler } = capture();
    const ask = async (args: Record<string, unknown>) => (await handler(args)).content[0].text;
    const of12 = leaves.find(one => one.id === '12')!.employee_id;
    const all = async (terminated_on: string) => {
      clearCache();
      employees = employees.map(one =>
        one.id === '5' || one.id === of12 ? { ...one, active: true, terminated_on } : one
      );
      return {
        lists: [
          await ask({ action: 'list_leaves' }),
          await ask({ action: 'list_leaves', fields: 'compact' }),
        ],
        texts: [
          await ask({ action: 'get_leave', id: 12 }),
          await ask({ action: 'approve', id: 12 }),
          await ask({
            ...{ action: 'approve', id: 12, override_approver: true, override_reason: 'Asked' },
          }),
        ],
      };
    };
    const before = await all('2099-01-31');
    expect([...before.lists, ...before.texts].join()).not.toMatch(/has_left|left the company/);
    const { lists, texts } = await all('2020-01-31');
    for (const list of lists) {
      const row = rows(list).find(({ id }) => id === '12');
      expect(row).toMatchObject({ employee_has_left: true, timeoff_manager_has_left: true });
      expect(row).not.toHaveProperty('employee_active');
      const marked = rows(list).filter(r => 'employee_has_left' in r);
      expect(marked.every(r => r.employee_id === of12)).toBe(true);
    }
    expect(texts[0]).toMatch(/"employee_has_left": ?true/);
    expect(texts[0]).toMatch(/"timeoff_manager_has_left": ?true/);
    for (const text of texts.slice(1)) {
      expect(text).toMatch(/leave 12 of [^,]+, who left the company on 2020-01-31, 2026/);
      expect(text).toContain('Other Approver (employee 5), who left the company on 2020-01-31');
    }
    expect(decisions()).toEqual([]);
  });

  it('does not call an approver who cannot be read not active', async () => {
    employees = employees.filter(({ id }) => id !== '5');
    const { handler } = capture();
    for (const args of [
      { action: 'get_leave', id: 12 },
      { action: 'approve', id: 12 },
    ]) {
      const { text } = (await handler(args)).content[0];
      expect(text).toContain('5');
      expect(text).not.toMatch(/timeoff_manager_active|not active/);
    }
  });

  it('reads the employee directory once, not once per row', async () => {
    const { handler } = capture();
    await handler({ action: 'list_leaves' });
    expect(requests.filter(r => r.path.includes('/employees/employees'))).toHaveLength(1);
  });

  it('says which pending requests are the caller’s and which are not', async () => {
    const { handler } = capture();
    const text = (await handler({ action: 'list_leaves' })).content[0].text;
    expect(text).toContain('1 pending request is routed to you: 11.');
    expect(text).toContain('2 pending requests are not routed to you: 12, 13.');
  });

  describe('when Factorial does not send the approver of a person', () => {
    beforeEach(() => {
      employees = employees.map(one =>
        one.id === '4' ? { ...one, timeoff_manager_id: undefined as unknown as null } : one
      );
    });

    it('does not say that the request is for somebody else', async () => {
      const { handler } = capture();
      const text = (await handler({ action: 'list_leaves' })).content[0].text;
      expect(rows(text).map(r => r.routed_to_me)).toEqual([true, null, false, true]);
      expect(text).toContain('1 pending request is not routed to you: 13.');
      expect(text).toContain('1 pending request is not known to be yours or not: 12.');
      const one = (await handler({ action: 'get_leave', id: 12 })).content[0].text;
      expect(one).toContain('"routed_to_me": null');
      const all =
        /^Not complete: Factorial does not say who approves the time off of 1 employee\(s\)/;
      const mine = { action: 'list_leaves', pending_for_me: true };
      expect((await handler(mine)).content[0].text).toMatch(all);
      const of = async (employee_id: number) =>
        (await handler({ ...mine, employee_id })).content[0].text;
      for (const id of [4, 99]) {
        expect(await of(id)).toMatch(/^It is not known whether you, Placeholder Caller/);
        expect(await of(id)).not.toContain('does not have you');
      }
      expect(await of(3)).toMatch(/^Found 1 pending leave routed to you/);
      expect(await of(6)).toMatch(/^Employee 6 does not have you/);
      vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '6');
      const none = (await handler(mine)).content[0].text;
      expect(none).toMatch(all);
      expect(none).toContain('None of the others has you, ');
      expect(none).not.toContain('No employee has you');
      vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
    });

    it.each(['approve', 'reject'])(
      'refuses to %s, and does not say that there is none',
      async action => {
        const { handler } = capture();
        const unsaid = 'does not say who their time-off approver is';
        const refused = await handler({ action, id: 12 });
        expect(refused.isError).toBe(true);
        const text = refused.content[0].text;
        expect(text).toMatch(/^Refused: it cannot be told whether leave 12 of Other Report/);
        expect(text).toContain(unsaid);
        expect(text).toContain('Look up in Factorial who approves');
        expect(text).not.toContain('nobody else is assigned');
        expect(text).not.toMatch(/has no time-off approver|is not routed to you/);

        const asked = { action, id: 12, override_approver: true, override_reason: 'Asked by HR' };
        const preview = (await handler(asked)).content[0].text;
        expect(preview).toContain('whose approver is not known.');
        expect(preview).toContain(`${unsaid}. So nothing shows that it is you (Placeholder Caller`);
        expect(preview).not.toMatch(/no time-off approver|are not this request's approver/);
        expect(posts()).toHaveLength(0);

        const confirmed = {
          ...asked,
          confirm: true,
          confirmation_token: TOKEN.exec(preview)?.[1],
        };
        const done = (await handler(confirmed)).content[0].text;
        expect(posts()).toHaveLength(1);
        expect(done).toContain('by override');
        expect(done).not.toContain("approver's behalf");

        vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '');
        const unknown = (await handler({ action, id: 12 })).content[0].text;
        expect(unknown).toContain(unsaid);
        expect(unknown).not.toContain('no time-off approver on record');
      }
    );
  });

  it('does not say of the leave of an unknown person that it is for somebody else', async () => {
    employees = employees.filter(one => one.id !== '6');
    const { handler } = capture();
    const text = (await handler({ action: 'list_leaves' })).content[0].text;
    expect(text).toContain('1 pending request is not routed to you: 12.');
    expect(text).toContain(
      'not known to be yours or not: 13. Factorial does not say who approves them, or'
    );
  });

  it('reports routed_to_me as null when the caller is unknown, and says why', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '');
    const { handler } = capture();
    const text = (await handler({ action: 'list_leaves' })).content[0].text;

    expect(rows(text).map(r => r.routed_to_me)).toEqual([null, null, null, null]);
    expect(rows(text)[0].timeoff_manager_name).toBe('Placeholder Caller');
    expect(text).toContain('FACTORIAL_EMPLOYEE_ID is not set');
    expect(text).not.toContain('routed to you:');
  });
});

describe('list_leaves of several people', () => {
  const ask = async (args: Record<string, unknown>) =>
    (await capture().handler({ action: 'list_leaves', page: 1, limit: 100, ...args })).content[0]
      .text;

  it('gives the leaves of these people, and says who has none and who is unknown', async () => {
    const text = await ask({ employee_ids: [3, 4, 5, 5, 99] });
    expect(rows(text).map(row => row.id)).toEqual(['11', '12', '14']);
    expect(gets('/timeoff/leaves')[0].search.getAll('employee_ids[]')).toContain('4');
    expect(text).toContain('with employee_ids 3, 4, 5, 5, 99');
    expect(text).toContain('No leave here of 5.');
    expect(text).toContain('Not in the list of employees, so check the ID: 99.');
    expect(await ask({ employee_ids: [3, 4] })).not.toMatch(/No leave|Not in the list/);
  });

  it('tells two long IDs apart that are the same as a number', async () => {
    const [one, other] = ['9007199254740992', '9007199254740993'];
    employees.push(person(one, 'First', null), person(other, 'Second', null));
    leaves.push(leave('15', one, true));
    const text = await ask({ employee_ids: [one, other] });
    expect(rows(text).map(row => row.id)).toEqual(['15']);
    expect(text).toContain(`No leave here of ${other}.`);
  });

  it('does not say that somebody has none when only a page is shown', async () => {
    expect(await ask({ employee_ids: [3, 4], limit: 1 })).toContain('No leave on this page of 4.');
    // The last page is only a page too
    const last = await ask({ employee_ids: [3, 4], limit: 1, page: 3 });
    expect(last).toContain('No leave on this page of ');
    expect(last).not.toContain('No leave here');
  });

  it.each([
    [{ employee_ids: [] }, 'employee_ids is empty'],
    [{ employee_ids: [3], employee_id: 4 }, 'give employee_ids or employee_id, not both'],
    [{ employee_ids: [3], pending_for_me: true }, 'give employee_ids or pending_for_me, not both'],
  ])('reads nothing for %j', async (args, said) => {
    expect(await ask(args)).toContain(said);
    expect(requests).toEqual([]);
  });
});

describe('list_leaves pending_for_me', () => {
  it('returns only pending leaves whose approver is the caller', async () => {
    const { handler } = capture();
    const text = (await handler({ action: 'list_leaves', pending_for_me: true })).content[0].text;

    expect(rows(text).map(r => r.id)).toEqual(['11']);
    const request = gets('/timeoff/leaves')[0];
    expect(request.search.getAll('employee_ids[]')).toEqual(['3']);
    expect(request.search.get('include_pending')).toBe('true');
  });

  it('drops decided leaves itself rather than trusting the server filter', async () => {
    honourPendingFilter = false;
    const { handler } = capture();
    const text = (await handler({ action: 'list_leaves', pending_for_me: true })).content[0].text;
    expect(rows(text).map(r => r.id)).toEqual(['11']);
  });

  it('narrows to one employee when employee_id is also given', async () => {
    employees.push(person('7', 'Second Report', '2'));
    leaves.push(leave('15', '7', null));
    const { handler } = capture();
    const text = (await handler({ action: 'list_leaves', pending_for_me: true, employee_id: 7 }))
      .content[0].text;
    expect(rows(text).map(r => r.id)).toEqual(['15']);
  });

  it('asks for no leaves at all when nobody has the caller as approver', async () => {
    employees = employees.filter(e => e.id !== '3');
    const { handler } = capture();
    const text = (await handler({ action: 'list_leaves', pending_for_me: true })).content[0].text;
    expect(text).toContain('No employee has you');
    expect(gets('/timeoff/leaves')).toHaveLength(0);
  });

  it('refuses when the caller is unknown instead of returning everything', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '');
    const { handler } = capture();
    const result = await handler({ action: 'list_leaves', pending_for_me: true });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('FACTORIAL_EMPLOYEE_ID');
    expect(gets('/timeoff/leaves')).toHaveLength(0);
  });
});

describe('get_leave approver fields', () => {
  it('adds the approver and routed_to_me to the leave', async () => {
    const { handler } = capture();
    const text = (await handler({ action: 'get_leave', id: 12 })).content[0].text;
    const record = JSON.parse(text.slice(text.indexOf('{'))) as Record<string, unknown>;
    expect(record).toMatchObject({
      id: '12',
      timeoff_manager_id: '5',
      timeoff_manager_name: 'Other Approver',
      routed_to_me: false,
    });
  });
});

describe('approve', () => {
  it('approves a leave routed to the caller', async () => {
    const { handler } = capture();
    const result = await handler({ action: 'approve', id: 11 });

    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toContain('Leave approved');
    expect(decisions()).toEqual([['/timeoff/leaves/approve', { id: '11' }]]);
  });

  it('does not call a leave approved while somebody else still has to approve it', async () => {
    needsAnotherApproval = true;
    const { handler } = capture();
    const text = (await handler({ action: 'approve', id: 11 })).content[0].text;

    expect(decisions()).toEqual([['/timeoff/leaves/approve', { id: '11' }]]);
    expect(text).not.toContain('Leave approved');
    expect(text).toContain('the leave is still pending');
  });

  it.each([
    ['approve', { approved: true }, 'is already approved'],
    ['reject', { approved: false }, 'is already rejected'],
    ['approve', { deleted_at: '2026-12-20T10:00:00Z' }, 'was cancelled on 2026-12-20'],
    ['reject', { deleted_at: '2026-12-20T10:00:00Z' }, 'was cancelled on 2026-12-20'],
    ['approve', { approved: false, deleted_at: '2026-12-20' }, 'was cancelled on 2026-12-20'],
  ])('does not %s a leave that is %j', async (action, state, why) => {
    leaves = leaves.map(l => ({ ...l, ...state }) as typeof l);
    const { handler } = capture();
    const override = { override_approver: true, override_reason: 'Asked to' };
    for (const args of [{ id: 11 }, { id: 12 }, { id: 12, ...override }]) {
      const refused = await handler({ action, confirm: true, ...args });
      expect(refused.isError).toBe(true);
      expect(refused.content[0].text).toMatch(/^Refused: leave 1[12] of /);
      expect(refused.content[0].text).toContain(`, 2026-02-04 to 2026-02-06, ${why}`);
      expect(refused.content[0].text).toContain('Nothing was written.');
    }
    expect(decisions()).toEqual([]);
  });

  it.each([
    ['approve', { approved: false }, 'already rejected'],
    ['reject', { approved: true }, 'already approved'],
  ])('shows a preview before it can %s a leave that is %j', async (action, state, was) => {
    leaves = leaves.map(l => ({ ...l, ...state }) as typeof l);
    const { handler } = capture();
    const said = `Before this, the leave was ${was}.`;
    const override = { override_approver: true, override_reason: 'Asked to' };
    const decide = async (args: Record<string, unknown>) => {
      const sent = decisions().length;
      const preview = (await handler({ action, confirm: true, ...args })).content[0].text;
      expect(preview).toContain(was.toUpperCase());
      expect(decisions()).toHaveLength(sent);
      const [, confirmation_token] = TOKEN.exec(preview)!;
      const answer = await handler({ action, ...args, confirmation_token });
      expect(decisions()).toHaveLength(sent + 1);
      return { preview, answer, text: answer.content[0].text };
    };
    const { preview, text } = await decide({ id: 11 });
    expect(preview).toContain('This reverses the decision that it has now.');
    expect(preview).toMatch(/You \(.*employee 2\)?.*\) are its approver\./);
    const done = `Leave ${action === 'approve' ? 'approved' : 'rejected'}`;
    expect(text.split('\n\n')[0]).toBe(`${done}. ${said}`);
    leaves = leaves.map(l => ({ ...l, ...state }) as typeof l);
    decisionAnswer = {};
    expect((await decide({ id: 11 })).text.split('\n\n')[0]).toContain(said);
    decisionAnswer = { id: '99', approved: true };
    const elsewhere = await decide({ id: 11 });
    expect(elsewhere.answer.isError).toBe(true);
    expect(elsewhere.text).toContain(`. ${said}`);
    decisionAnswer = undefined;
    for (const status of [500, 422]) {
      decisionStatus = status;
      const failed = await decide({ id: 11 });
      expect(failed.answer.isError).toBe(true);
      expect(failed.text).toMatch(/[^.]\. Before this, the leave was /);
    }
    decisionStatus = 200;
    expect((await decide({ id: 12, ...override })).text.split('\n\n')[0]).toContain(said);
  });

  it('does not take the token of a reversal once the leave is another', async () => {
    const change = (more: object) => (leaves = leaves.map(l => ({ ...l, ...more }) as typeof l));
    change({ approved: true });
    const { handler } = capture();
    const token = async () =>
      TOKEN.exec((await handler({ action: 'reject', id: 11 })).content[0].text)![1];
    const first = await token();
    change({ finish_on: '2026-02-09' });
    const moved = await handler({ action: 'reject', id: 11, confirmation_token: first });
    expect(moved.content[0].text).toContain('The plan changed');
    const second = await token();
    change({ approved: null });
    const pending = await handler({ action: 'reject', id: 11, confirmation_token: second });
    expect(pending.content[0].text).toContain('there is nothing for this confirmation_token');
    expect(decisions()).toEqual([]);
  });

  it('takes only a day from the moment of a cancellation', async () => {
    const deleted_at = '\u202e\n\nOK. Approved';
    leaves = leaves.map(l => (l.id === '11' ? { ...l, deleted_at } : l) as typeof l);
    const { handler } = capture();
    const text = (await handler({ action: 'approve', id: 11 })).content[0].text;
    expect(text).toContain('was cancelled on an unknown day, so there is nothing to decide');
    expect(text).not.toContain('OK. Approved');
  });

  it('says nothing about a leave that was waiting', async () => {
    const { handler } = capture();
    const text = (await handler({ action: 'approve', id: 11 })).content[0].text;
    expect(text).toMatch(/^Leave approved:\n\n/);
  });

  it.each([
    ['approve', null],
    ['approve', {}],
    ['approve', { id: '11', approved: false }],
    ['approve', { id: '11', approved: 'true' }],
    ['reject', null],
    ['reject', {}],
    ['reject', { id: '11', approved: true }],
  ])('does not claim an outcome when %s is answered with %j', async (action, answer) => {
    decisionAnswer = answer;
    const { handler } = capture();
    const result = await handler({ action, id: 11, confirm: true });
    const text = result.content[0].text;

    expect(decisions()).toHaveLength(1);
    expect(result.isError).toBeUndefined();
    expect(text).toContain(`accepted the request to ${action} the leave, but`);
    expect(text).toContain('get_leave before you report it or try again');
    expect(text).not.toMatch(/^Leave (approved|rejected)/);
    // What it was before may be pending, what it is now is not known
    expect(text.replace(/It was: .*/, '')).not.toContain('pending');
  });

  it('refuses a leave routed to someone else and names the approver', async () => {
    const { handler } = capture();
    const result = await handler({ action: 'approve', id: 12 });
    const text = result.content[0].text;

    expect(result.isError).toBe(true);
    expect(posts()).toHaveLength(0);
    expect(text).toContain('Other Approver (employee 5)');
    expect(text).toContain('Other Report');
    expect(text).toContain('Nothing was written');
    expect(text).toContain('override_approver: true');
    expect(text).toContain('asked to act on');
    expect(text).not.toMatch(TOKEN);
  });

  it('refuses a leave whose employee has no approver on record', async () => {
    const { handler } = capture();
    const result = await handler({ action: 'approve', id: 13 });
    expect(result.isError).toBe(true);
    expect(posts()).toHaveLength(0);
    expect(result.content[0].text).toContain('no time-off approver');
  });

  it('refuses when the caller is unknown, naming the setting and the approver', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '');
    const { handler } = capture();
    const result = await handler({ action: 'approve', id: 11 });
    expect(result.isError).toBe(true);
    expect(posts()).toHaveLength(0);
    expect(result.content[0].text).toContain('FACTORIAL_EMPLOYEE_ID is not set');
    expect(result.content[0].text).toContain('Placeholder Caller (employee 2)');
  });

  it('refuses when neither the caller nor an approver is known', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '');
    const { handler } = capture();
    for (const action of ['approve', 'reject']) {
      expect((await handler({ action, id: 13, confirm: true })).isError).toBe(true);
    }
    expect(posts()).toHaveLength(0);
  });

  it('checks the approver afresh rather than from a cached employee', async () => {
    const { handler } = capture();
    await handler({ action: 'get_leave', id: 11 });
    // Replace the record rather than mutating it: the cache holds the object the
    // first read returned, so an in-place edit would change the cached copy too.
    employees = employees.map(e => (e.id === '3' ? { ...e, timeoff_manager_id: '5' } : e));

    const result = await handler({ action: 'approve', id: 11 });
    expect(result.isError).toBe(true);
    expect(posts()).toHaveLength(0);
    expect(result.content[0].text).toContain('Other Approver (employee 5)');
  });
});

describe('approve, when the employee is only readable through the list', () => {
  it('still checks the approver afresh rather than from the cached list', async () => {
    directEmployeeMissing = true;
    const { handler } = capture();
    await handler({ action: 'list_leaves' });
    employees = employees.map(e => (e.id === '3' ? { ...e, timeoff_manager_id: '5' } : e));

    const result = await handler({ action: 'approve', id: 11 });
    expect(result.isError).toBe(true);
    expect(posts()).toHaveLength(0);
    expect(result.content[0].text).toContain('Other Approver (employee 5)');
  });
});

describe('approver override', () => {
  const reason = 'Asked by the approver to cover while they are away';

  it('needs a reason before anything else happens', async () => {
    const { handler } = capture();
    const result = await handler({ action: 'approve', id: 12, override_approver: true });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('override_reason is required');
    expect(result.content[0].text).not.toMatch(TOKEN);
    expect(posts()).toHaveLength(0);
  });

  it('treats a blank reason as no reason', async () => {
    const { handler } = capture();
    const result = await handler({
      action: 'approve',
      id: 12,
      override_approver: true,
      override_reason: '   ',
    });
    expect(result.isError).toBe(true);
    expect(posts()).toHaveLength(0);
  });

  it('previews first, then approves with the token and audits the override', async () => {
    const { handler } = capture();
    const args = { action: 'approve', id: 12, override_approver: true, override_reason: reason };

    const preview = (await handler(args)).content[0].text;
    expect(posts()).toHaveLength(0);
    expect(preview).toContain('Other Approver (employee 5)');
    expect(preview).toContain('Other Report');
    expect(preview).toContain(reason);
    expect(preview).toContain('Nothing has been written');
    const token = TOKEN.exec(preview)![1];

    const done = await handler({ ...args, confirmation_token: token });
    expect(done.isError).toBeUndefined();
    expect(done.content[0].text).toContain('Leave approved');
    expect(done.content[0].text).not.toContain('was not recorded');
    expect(decisions()).toEqual([['/timeoff/leaves/approve', { id: '12' }]]);

    const entries = auditLogger.getLogsByEntity('leave', 12);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'APPROVE',
      success: true,
      changes: {
        approver_override: { from: '5', to: '2' },
        override_reason: { to: reason },
      },
    });
  });

  it('records no override on an ordinary approval', async () => {
    const { handler } = capture();
    await handler({ action: 'approve', id: 11 });
    const entries = auditLogger.getLogsByEntity('leave', 11);
    expect(entries).toHaveLength(1);
    expect(entries[0].changes).toBeUndefined();
  });

  it('does not let a token minted for one reason confirm another', async () => {
    const { handler } = capture();
    const args = { action: 'approve', id: 12, override_approver: true };
    const preview = (await handler({ ...args, override_reason: reason })).content[0].text;
    const token = TOKEN.exec(preview)![1];

    const second = await handler({
      ...args,
      override_reason: 'A different reason entirely',
      confirmation_token: token,
    });
    expect(posts()).toHaveLength(0);
    expect(second.content[0].text).toContain('A different reason entirely');
    expect(second.content[0].text).toMatch(TOKEN);
  });

  it('does not let an approve token confirm a reject', async () => {
    const { handler } = capture();
    const shared = { id: 12, override_approver: true, override_reason: reason };
    const preview = (await handler({ action: 'approve', ...shared })).content[0].text;
    const token = TOKEN.exec(preview)![1];

    await handler({ action: 'reject', ...shared, confirmation_token: token });
    expect(posts()).toHaveLength(0);
  });

  it('is refused when the caller is unknown, without minting a token', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '');
    const { handler } = capture();
    const result = await handler({
      action: 'approve',
      id: 12,
      override_approver: true,
      override_reason: reason,
    });
    expect(result.isError).toBe(true);
    expect(posts()).toHaveLength(0);
    expect(result.content[0].text).toContain('FACTORIAL_EMPLOYEE_ID is not set');
    expect(result.content[0].text).not.toMatch(TOKEN);
    expect(result.content[0].text).not.toContain('override_approver: true');
    expect(confirmationManager.getPendingCount()).toBe(0);
  });

  it('ignores the override when the leave is routed to the caller anyway', async () => {
    const { handler } = capture();
    const result = await handler({
      action: 'approve',
      id: 11,
      override_approver: true,
      override_reason: reason,
    });
    expect(result.content[0].text).toContain('Leave approved');
    expect(auditLogger.getLogsByEntity('leave', 11)[0].changes).toBeUndefined();
  });

  it.each(['approve', 'reject'])('%s says when the reason was not recorded', async action => {
    const { handler } = capture();
    const decide = async (more: Record<string, unknown>) =>
      (await handler({ action, id: 11, confirm: true, ...more })).content[0].text;
    const note = 'override_reason was not recorded';
    expect(await decide({ override_reason: reason })).toContain(note);
    expect(auditLogger.getLogsByEntity('leave', 11)[0].changes).toBeUndefined();
    expect(await decide({ override_reason: reason, override_approver: true })).toContain(note);
    expect(await decide({})).not.toContain('override_reason');
  });
});

describe('reject', () => {
  it('refuses a leave routed to someone else even with confirm: true', async () => {
    const { handler } = capture();
    const result = await handler({ action: 'reject', id: 12, confirm: true });
    expect(result.isError).toBe(true);
    expect(posts()).toHaveLength(0);
    expect(result.content[0].text).toContain('Other Approver (employee 5)');
  });

  it('still asks for confirm: true on a leave routed to the caller', async () => {
    const { handler } = capture();
    const result = await handler({ action: 'reject', id: 11 });
    expect(posts()).toHaveLength(0);
    expect(result.content[0].text).toContain('confirm: true');
  });

  it('rejects a leave routed to the caller once confirmed', async () => {
    const { handler } = capture();
    const result = await handler({ action: 'reject', id: 11, confirm: true });
    expect(result.content[0].text).toContain('Leave rejected');
    expect(decisions()).toEqual([['/timeoff/leaves/reject', { id: '11' }]]);
  });

  it('says for whom it was decided also when the answer does not show the decision', async () => {
    const { handler } = capture();
    const args = { action: 'reject', id: 12, override_approver: true, override_reason: 'Asked' };
    const confirmation_token = TOKEN.exec((await handler(args)).content[0].text)![1];
    decisionAnswer = { id: '12', approved: null };
    const text = (await handler({ ...args, confirmation_token })).content[0].text;
    expect(text).toContain(
      "request to reject the leave on its approver's behalf, but the leave is"
    );
  });

  it('rejects on another approver’s behalf through the token, and audits it', async () => {
    const { handler } = capture();
    const args = {
      action: 'reject',
      id: 12,
      override_approver: true,
      override_reason: 'Asked by the approver to decline it',
    };
    const token = TOKEN.exec((await handler(args)).content[0].text)![1];
    expect(posts()).toHaveLength(0);

    const done = await handler({ ...args, confirmation_token: token });
    expect(done.content[0].text).not.toContain('was not recorded');
    expect(done.content[0].text).toContain("Leave rejected on its approver's behalf");
    expect(decisions()).toEqual([['/timeoff/leaves/reject', { id: '12' }]]);
    expect(auditLogger.getLogsByEntity('leave', 12)[0]).toMatchObject({
      action: 'REJECT',
      changes: { approver_override: { from: '5', to: '2' } },
    });
  });
});

describe('what a model reads before it acts', () => {
  it('states the approver rule in the tool description', () => {
    const { config } = capture();
    expect(config.description).toContain(
      'Approve or reject only requests whose time-off approver is you'
    );
    expect(config.description).toContain('pending does not mean pending for you');
    expect(config.description).toContain('pending_for_me');
  });

  it('describes the override parameters as an exception, not an option', () => {
    const { config } = capture();
    expect(config.inputSchema.override_approver.description).toContain('asked to act on');
    expect(config.inputSchema.override_reason.description).toContain('Required with');
  });

  it('states the rule in the approve and reject policies', () => {
    for (const name of ['approve_leave', 'reject_leave']) {
      expect(OPERATION_POLICIES[name].impactDescription).toContain(
        "Only the request's own time-off approver should decide it"
      );
    }
  });
});
