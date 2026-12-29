import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api/index.js';
import { clearResolvedNames, resolveEmployeeName } from '../../../attendance/identity.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { callText, connect } from '../../helpers/stand-in.js';

const BLAMES_THE_ID = /employee_id argument|FACTORIAL_EMPLOYEE_ID setting/;

describe('when the name of an employee cannot be read', () => {
  const answerWith = (status: number, body: unknown = {}) =>
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));

  beforeEach(() => {
    vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '5');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
    clearCache();
    clearResolvedNames();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('a rejected key is the only thing to check', async () => {
    answerWith(401);
    const text = await callText(await connect(registerAttendanceTool), 'factorial_attendance', {
      action: 'status',
    });
    expect(text).toContain('Invalid API key. Please check your FACTORIAL_API_KEY.');
    expect(text).not.toMatch(BLAMES_THE_ID);
  });

  it.each([403, 429, 500, 503])('HTTP %i does not blame the ID', async status => {
    answerWith(status);
    const error = await resolveEmployeeName(5).catch((thrown: Error) => thrown);
    expect(error).toMatchObject({ statusCode: status });
    expect((error as Error).message).not.toMatch(BLAMES_THE_ID);
  });

  it('no connection does not blame the ID', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    });
    const error = await resolveEmployeeName(5).catch((thrown: Error) => thrown);
    expect(error).toMatchObject({ name: 'NetworkError' });
    expect((error as Error).message).not.toMatch(BLAMES_THE_ID);
  });

  it('an answer that cannot be read does not blame the ID', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>', { status: 200 }));
    const error = await resolveEmployeeName(5).catch((thrown: Error) => thrown);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toMatch(BLAMES_THE_ID);
  });

  it.each([400, 422])('HTTP %i does', async status => {
    answerWith(status);
    await expect(resolveEmployeeName(5)).rejects.toThrow(BLAMES_THE_ID);
  });

  it('an ID that no employee has does', async () => {
    vi.stubGlobal('fetch', async (address: string) =>
      /employees\/5/.test(String(address))
        ? new Response('{}', { status: 404 })
        : new Response(JSON.stringify({ data: [], meta: {} }), { status: 200 })
    );
    await expect(resolveEmployeeName(5)).rejects.toThrow(BLAMES_THE_ID);
  });
});
