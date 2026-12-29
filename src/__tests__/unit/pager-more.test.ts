/** Whether another page exists, when Factorial gives no total */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache, listAllowances, listDocuments, listLeaves } from '../../api.js';

describe.each([
  ['documents', listDocuments],
  ['leaves', listLeaves],
  ['allowances', listAllowances],
])('a page of %s without a total', (_, list) => {
  let more: boolean | undefined;

  beforeEach(() => {
    clearCache();
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubGlobal('fetch', async () => Response.json({ data: [], meta: { has_next_page: more } }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([true, false])('says what Factorial says: %s', async says => {
    more = says;
    const { meta } = await list({ page: 1, limit: 5 });
    expect(meta.hasNextPage).toBe(says);
  });
});
