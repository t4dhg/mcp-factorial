/** What of an answer that refuses a request is told to the caller */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearCache, listTeams } from '../../api.js';

let answer: () => Response;
beforeEach(() => {
  clearCache();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
  vi.stubGlobal('fetch', () => Promise.resolve(answer()));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const message = async () => ((await listTeams().catch((e: unknown) => e)) as Error).message;

it.each([401, 403, 404, 409, 418, 429, 500])(
  '%i repeats the reason Factorial gave',
  async status => {
    for (const body of [{ errors: ['Record 7 is archived'] }, { error: 'Record 7 is archived' }]) {
      answer = () => Response.json(body, { status });
      expect(await message()).toContain('Record 7 is archived');
    }
  }
);

it.each([401, 403, 404, 409, 418, 429, 500])('%i repeats no page and no record', async status => {
  for (const body of [`<html>${'x'.repeat(5000)}</html>`, '{"email":"person@example.com"}']) {
    answer = () => new Response(body, { status });
    const text = await message();
    expect(text).not.toMatch(/xxx|person@example/);
    expect(text.length).toBeLessThan(450);
  }
});

it.each([400, 401, 403, 404, 409, 422, 429, 500])('%i keeps a long reason short', async status => {
  answer = () => Response.json({ errors: ['x'.repeat(5000)] }, { status });
  const text = await message();
  expect(text).toContain('xxx');
  expect(text.length).toBeLessThan(1000);
});

it('quotes nothing of an answer that is not JSON', async () => {
  answer = () => new Response('person@example.com {');
  expect(await message()).toBe("Factorial's answer could not be read: it is not JSON.");
});

it.each([400, 422])('%i names every refused field', async status => {
  const fields = Array.from({ length: 30 }, (_, i) => [`field${i}`, ['is not what was expected']]);
  const errors = Object.fromEntries([...fields, ['base', ['requires approval (edit_timesheet)']]]);
  answer = () => Response.json({ errors }, { status });
  expect(await message()).toContain('field29: is not what was expected; base: requires approval');
});

it.each([400, 422])('%i ends a list of fields that has no end', async status => {
  const errors = Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`field${i}`, ['no']]));
  answer = () => Response.json({ errors }, { status });
  expect((await message()).length).toBeLessThan(5100);
  answer = () => Response.json({ message: 'x'.repeat(5000) }, { status });
  expect((await message()).length).toBeLessThan(600);
});
