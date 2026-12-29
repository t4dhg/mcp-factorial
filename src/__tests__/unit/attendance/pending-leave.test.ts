import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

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

    expect(text).toContain('\n\n1 pending: 2026-02-04');
    expect(text).not.toContain('rejected');
    expect(text).not.toContain('On this page only');
    expect(text).toContain('2026-02-04');
    expect(text).toContain('do not block attendance writes');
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

    expect(text).not.toMatch(/\d+ (pending|rejected)|do not block/);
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
    expect(text).toMatch(/On this page only, 1 pending: [\d-]+\. 1 rejected: [\d-]+\. These/);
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

  it('gives the days of each kind, and leaves a cancelled leave out', async () => {
    const text = await pageOf([
      { ...leave('1', null), finish_on: '2026-02-06' },
      { ...leave('2', false), start_on: '2026-03-01', finish_on: '2026-03-01' },
      { ...leave('3', null), deleted_at: '2026-01-01' },
    ]);
    expect(text).toContain(
      '\n\n1 pending: 2026-02-04 to 2026-02-06. 1 rejected: 2026-03-01. These'
    );
  });

  it('counts rejected leaves also when none is pending', async () => {
    expect(await pageOf([leave('1', false)])).toContain('\n\n1 rejected: 2026-02-04. These');
  });

  it('says that the last page is only one of them', async () => {
    expect(await pageOf([leave('1', null)], 2)).toContain('On this page only, 1 pending');
  });
});
