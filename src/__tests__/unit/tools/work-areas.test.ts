import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api.js';
import { registerWorkAreasTool } from '../../../tools/work-areas.js';
import { callText, connect, listedIds, standInFetch } from '../../helpers/stand-in.js';

beforeEach(() => {
  clearCache();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  // 150 work areas, the last 30 of them at location 2
  const areas = Array.from({ length: 150 }, (_, i) => ({
    id: String(i + 1),
    name: `Area ${i + 1}`,
    location_id: i < 120 ? '1' : '2',
    archived_at: null,
  }));
  vi.stubGlobal('fetch', standInFetch({ '/locations/work_areas': areas }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const list = async (args: Record<string, unknown>) =>
  callText(await connect(registerWorkAreasTool), 'factorial_work_areas', {
    action: 'list',
    ...args,
  });

it.each([
  [{ location_id: 2 }, '121', '150', 30],
  [{ location_id: 2, page: 2, limit: 20 }, '141', '150', 10],
  [{ location_id: 1, page: 2 }, '101', '120', 20],
  [{ page: 2 }, '101', '150', 50],
])('lists the work areas asked for by %j', async (args, first, last, count) => {
  const text = await list(args);
  const ids = listedIds(text);
  expect([ids[0], ids.at(-1), ids.length]).toEqual([first, last, count]);
  const where = 'location_id' in args ? ` with location_id ${args.location_id}` : '';
  expect(text).toContain(`Found ${count} work areas${where} (`);
});

it('says how many work areas a location has', async () => {
  expect(await list({ location_id: 2, limit: 20 })).toMatch(/\(.*30.*\)/);
  expect(listedIds(await list({ location_id: 9 }))).toEqual([]);
});

it('says which work areas are archived', async () => {
  const area = { name: 'Area', location_id: '1' };
  vi.stubGlobal(
    'fetch',
    standInFetch({
      '/locations/work_areas': [
        { ...area, id: '1', archived_at: null },
        { ...area, id: '2', archived_at: '2020-01-01T00:00:00Z' },
        { ...area, id: '3' },
      ],
    })
  );
  const text = await list({});
  const rows = JSON.parse(text.slice(text.indexOf('['))) as Array<{ archived: boolean }>;
  expect(rows.map(row => row.archived)).toEqual([false, true, false]);
});
