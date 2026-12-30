import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { inventEmployees, standInFetch } from '../../helpers/stand-in.js';

vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const { registerTimeOffTool } = await import('../../../tools/time-off.js');
const { clearCache } = await import('../../../api.js');

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;

function captureHandler(): Handler {
  let handler: Handler | undefined;
  const fake = {
    registerTool: (_n: string, _c: unknown, fn: Handler) => {
      handler = fn;
    },
  } as unknown as McpServer;
  registerTimeOffTool(fake);
  if (!handler) throw new Error('tool not registered');
  return handler;
}

const leave = (id: string, approved: boolean | null) => ({
  id,
  employee_id: '2',
  start_on: '2026-02-04',
  finish_on: '2026-02-04',
  approved,
  half_day: null,
  deleted_at: null,
  leave_type_id: '1',
  description: null,
});

describe('list_leaves', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    clearCache();
  });

  it('separates pending leave from approved leave', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [leave('1', true), leave('2', null)],
        meta: { has_next_page: false, total: 2, limit: 100 },
      }),
      text: async () => '',
    });

    const text = (
      await captureHandler()({
        action: 'list_leaves',
        start_on: '2026-02-01',
        finish_on: '2026-02-28',
      })
    ).content[0].text;

    expect(text).toContain('\n\n1 pending (approved: null). None of these');
    expect(text).not.toContain('rejected');
    expect(text).not.toContain('duplicate');
    expect(text).not.toContain('On this page only');
    expect(text).toContain('2026-02-04');
    expect(text).toContain(
      'do not count them, and their days_taken does not belong in a sum of leave taken.'
    );
  });

  it('says nothing about pending records when every leave is approved', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [leave('1', true)],
        meta: { has_next_page: false, total: 1, limit: 100 },
      }),
      text: async () => '',
    });

    const text = (
      await captureHandler()({
        action: 'list_leaves',
        start_on: '2026-02-01',
        finish_on: '2026-02-28',
      })
    ).content[0].text;

    expect(text).not.toMatch(/\d+ (pending|rejected)|leave that was granted/);
  });

  it('does not call a rejected leave pending, and says that it counts one page', async () => {
    mockFetch.mockImplementation((url: string | URL) =>
      Promise.resolve(
        Response.json(
          String(url).includes('/timeoff/leaves')
            ? {
                data: [leave('1', true), leave('2', false), leave('3', null)],
                meta: { has_next_page: true, total: 300, limit: 100 },
              }
            : { data: [] }
        )
      )
    );

    const { text } = (await captureHandler()({ action: 'list_leaves' })).content[0];
    expect(text).toMatch(
      /On this page only, 1 pending \(approved: null\), 1 rejected \(approved: false\)\. None/
    );
  });

  const pageOf = (data: unknown[], page = 1) => {
    mockFetch.mockImplementation((url: string | URL) =>
      Promise.resolve(
        Response.json(
          String(url).includes('/timeoff/leaves')
            ? { data, meta: { has_next_page: false, total: 100 * (page - 1) + data.length } }
            : { data: [] }
        )
      )
    );
    return captureHandler()({ action: 'list_leaves', page }).then(({ content }) => content[0].text);
  };

  it('counts each kind, a cancelled leave as cancelled only', async () => {
    const text = await pageOf([
      { ...leave('1', null), finish_on: '2026-02-06' },
      { ...leave('2', false), start_on: '2026-03-01', finish_on: '2026-03-01' },
      { ...leave('3', null), deleted_at: '2026-01-01' },
    ]);
    expect(text).toContain(
      '\n\n1 pending (approved: null), 1 rejected (approved: false), 1 cancelled (deleted_at). None of these'
    );
  });

  it('counts rejected leaves also when none is pending', async () => {
    expect(await pageOf([leave('1', false)])).toContain(
      '\n\n1 rejected (approved: false). None of these'
    );
  });

  it('says that the last page is only one of them', async () => {
    expect(await pageOf([leave('1', null)], 2)).toContain('On this page only, 1 pending');
  });

  it('says that a cancelled leave, still marked approved, was not taken', async () => {
    const text = await pageOf([{ ...leave('1', true), deleted_at: '2026-01-01', days_taken: 5 }]);
    expect(text).toContain('\n\n1 cancelled (deleted_at). None of these is leave that was granted');
  });

  it('names the leaves outside the days asked for also among those pending for the caller', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
    const people = inventEmployees(2).map((one, i) => ({
      ...one,
      id: String(i + 1),
      timeoff_manager_id: '1',
    }));
    mockFetch.mockImplementation(
      standInFetch({
        '/employees/employees': people,
        '/timeoff/leaves': [{ ...leave('5', null), start_on: '2026-01-30' }],
      })
    );
    const text = (
      await captureHandler()({
        action: 'list_leaves',
        pending_for_me: true,
        start_on: '2026-02-01',
      })
    ).content[0].text;
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', undefined);
    expect(text).toContain('part of it is outside the days asked for in: 5.');
  });

  it.each(['full', 'compact'])('gives the days that each leave takes, %s', async fields => {
    await pageOf([
      { ...leave('1', true), start_on: '2026-01-30', days_taken: 4 },
      { ...leave('2', true), days_taken: 0.5, half_day: 'end_of_day' },
      { ...leave('3', true), finish_on: '2026-03-02', days_taken: 19 },
      leave('4', true),
      { ...leave('5', true), finish_on: '2026-02-28T00:00:00', days_taken: 0 },
    ]);
    const list = async (args: Record<string, unknown>) =>
      (await captureHandler()({ action: 'list_leaves', fields, page: 1, ...args })).content[0].text;
    const text = await list({ start_on: '2026-02-01', finish_on: '2026-02-28' });
    const taken = [...text.matchAll(/"id":"(\d)".*"days_taken":([\d.]+|null)/g)];
    expect(taken.map(([, id, days]) => `${id}: ${days}`)).toEqual([
      '1: 4',
      '2: 0.5',
      '3: 19',
      ...(fields === 'full' ? ['4: null'] : []),
      '5: 0',
    ]);
    expect(text).toContain('part of it is outside the days asked for in: 1, 3.');
    expect(await list({ start_on: '2026-01-30' })).not.toContain('outside');
    expect(await list({ start_on: '2026-02-01' })).toContain('asked for in: 1.');
    expect(await list({})).not.toContain('outside');
    expect(await list({ start_on: '2026-2-1', finish_on: 'March' })).not.toContain(
      'part of it is outside'
    );
  });
});
