/**
 * What a write says when nobody knows whether it was made. A model that is told
 * to try again creates the record twice.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearCache,
  clockIn,
  clockOut,
  createEditTimesheetRequest,
  createShift,
  createTeam,
  listTeams,
  updateShift,
} from '../../api.js';
import { CALLS } from '../helpers/api-calls.js';
import { factorialRequest } from '../../http-client.js';

const UNKNOWN = /Factorial may have made this change all the same\. Do not repeat it before/;
const shift = { employee_id: 7, date: '2026-03-02', clock_in: '09:00', clock_out: '10:00' };

describe('a write with no usable answer', () => {
  let server: Server;
  let requests: string[];
  let respond: Parameters<typeof createServer>[1];

  beforeEach(async () => {
    clearCache();
    requests = [];
    server = createServer((request, response) => {
      requests.push(request.method ?? '');
      request.resume();
      request.on('end', () => respond?.(request, response));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubEnv('FACTORIAL_BASE_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    // Long, so that a busy computer does not turn another failure into this one
    vi.stubEnv('FACTORIAL_TIMEOUT_MS', '20000');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });

  const failure = (promise: Promise<unknown>): Promise<string> =>
    promise.then(
      () => 'no error',
      (error: Error) => error.message
    );

  const cases: Array<[string, NonNullable<typeof respond>, RegExp]> = [
    ['never comes', () => undefined, /^Request timed out after 0\.5 seconds\. Factorial may/],
    [
      'stops halfway',
      (_, response) => void response.writeHead(200).write('{"id":'),
      /^Request timed out after 0\.5 seconds\. Factorial may/,
    ],
    [
      'is cut off',
      request => void request.socket.destroy(),
      /^Could not reach Factorial \(\w+\)\. /,
    ],
    [
      'says that the request timed out',
      (_, response) => void response.writeHead(408).end('{}'),
      /408.* Factorial may have made this change/,
    ],
    [
      'is an error of the server',
      (_, response) => void response.writeHead(502).end('Bad'),
      /^Server error \(502\)\. Factorial said: Bad\. Factorial may/,
    ],
    ['cannot be read', (_, response) => void response.writeHead(200).end('<html>'), /JSON/],
    ['is empty', (_, response) => void response.writeHead(200).end(), /JSON/],
  ];

  it.each(cases)('says so when the answer %s', async (_, answer, reason) => {
    if (reason.source.includes('timed out after')) vi.stubEnv('FACTORIAL_TIMEOUT_MS', '500');
    respond = answer;
    const message = await failure(createTeam({ name: 'A' }));
    expect(message).toMatch(UNKNOWN);
    expect(message).toMatch(reason);
    expect(message).not.toMatch(/try again/i);
    expect(requests).toEqual(['POST']);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['a new shift', () => createShift(shift)],
    ['a changed shift', () => updateShift(7, { clock_out: '11:00' })],
    ['a clock in', () => clockIn({ employee_id: 7 })],
    ['a clock out', () => clockOut({ employee_id: 7 })],
    [
      'an edit request',
      () =>
        createEditTimesheetRequest({
          employee_id: 7,
          request_type: 'create_shift',
          date: '2026-03-02',
          reason: 'Forgot',
        }),
    ],
  ])('says so when %s was accepted and answered in another shape', async (_, write) => {
    respond = (_, response) => void response.writeHead(200).end('{"id":{}}');
    expect(await failure(write())).toMatch(UNKNOWN);
  });

  const aboutOnePerson: Array<[string, () => Promise<unknown>]> = [
    ['a new shift', () => createShift(shift)],
    ['a clock in', () => clockIn({ employee_id: 7 })],
    ['a clock out', () => clockOut({ employee_id: 7 })],
    [
      'an edit request',
      () =>
        createEditTimesheetRequest({
          employee_id: 7,
          request_type: 'create_shift',
          date: '2026-03-02',
          reason: 'Forgot',
        }),
    ],
  ];

  it.each(aboutOnePerson)('says so when %s is answered with another person', async (_, write) => {
    respond = (_, response) => void response.writeHead(200).end('{"id":"1","employee_id":"8"}');
    const message = await failure(write());
    expect(message).toContain('its answer is about another person than employee 7.');
    expect(message).toMatch(UNKNOWN);
    expect(requests).toEqual(['POST']);
  });

  it('tells two people apart whose IDs are too large for a number', async () => {
    respond = (_, response) =>
      void response.writeHead(200).end('{"id":"1","employee_id":"9007199254740992"}');
    expect(await failure(clockIn({ employee_id: '9007199254740993' }))).toContain('another person');
  });

  it.each(aboutOnePerson)('does not doubt %s of the person asked for', async (_, write) => {
    for (const employee of ['"7"', '7']) {
      respond = (_, response) =>
        void response.writeHead(200).end(`{"id":"1","employee_id":${employee}}`);
      expect(await failure(write())).not.toContain('another person');
    }
  });

  const updates = Object.keys(CALLS).filter(name => name.startsWith('update'));

  it('knows the updates', () => {
    expect(updates.length).toBeGreaterThanOrEqual(12);
  });

  it.each(updates)('says so when %s of record 7 is answered with record 8', async name => {
    respond = (_, response) => void response.writeHead(200).end('{"id":"8"}');
    const message = await failure(CALLS[name]());
    expect(message).toContain('its answer is about another record than record 7.');
    expect(message).toMatch(UNKNOWN);
    expect(requests).toEqual(['PATCH']);
  });

  it.each<[string, NonNullable<typeof respond>, () => Promise<unknown>]>([
    [
      'an error of the server',
      (_, response) => void response.writeHead(502).end(),
      () => createTeam({ name: 'A' }),
    ],
    [
      'an answer in another shape',
      (_, response) => void response.writeHead(200).end('{"id":{}}'),
      () => createShift(shift),
    ],
  ])('reads the list from Factorial and not from the cache after %s', async (_, answer, write) => {
    const list: typeof respond = (_, response) => void response.writeHead(200).end('{"data":[]}');
    respond = list;
    await listTeams();
    await listTeams();
    expect(requests).toEqual(['GET']);
    respond = answer;
    expect(await failure(write())).toMatch(UNKNOWN);
    respond = list;
    await listTeams();
    expect(requests).toEqual(['GET', 'POST', 'GET']);
  });

  it.each(['placeholder\nsecond', 'placeholder\u2028'])(
    'sends nothing with a key that cannot be sent, and does not repeat it',
    async key => {
      vi.stubEnv('FACTORIAL_API_KEY', key);
      for (const call of [() => createTeam({ name: 'A' }), listTeams]) {
        expect(await failure(call())).toBe(
          'FACTORIAL_API_KEY holds a character that cannot be sent, such as a line break. ' +
            'Nothing was sent.'
        );
      }
      expect(requests).toEqual([]);
    }
  );

  it('takes the status of a refusal whose text stops halfway', async () => {
    vi.stubEnv('FACTORIAL_TIMEOUT_MS', '500');
    respond = (_, response) => void response.writeHead(422).write('{"err');
    expect(await failure(createTeam({ name: 'A' }))).not.toMatch(UNKNOWN);
  });

  it.each([400, 401, 403, 404, 409, 418, 422, 429])(
    'does not say so when Factorial refuses it with %i',
    async status => {
      respond = (_, response) => void response.writeHead(status).end('{}');
      const message = await failure(createTeam({ name: 'A' }));
      expect(message).not.toBe('no error');
      expect(message).not.toMatch(UNKNOWN);
    }
  );

  it.each([
    [{ code: 'ECONNREFUSED' }, true],
    [{ code: 'ENOTFOUND' }, true],
    [{ code: 'EAI_AGAIN' }, true],
    [{ code: 'UND_ERR_CONNECT_TIMEOUT' }, true],
    [{ code: 'EHOSTUNREACH', syscall: 'connect' }, true],
    [{ code: 'EHOSTUNREACH', syscall: 'write' }, false],
    [{ code: 'ECONNRESET', syscall: 'read' }, false],
  ])('knows whether there was a connection: %o', async (cause, neverMade) => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed', { cause })));
    const message = await failure(createTeam({ name: 'A' }));
    vi.unstubAllGlobals();
    if (neverMade) {
      expect(message).toBe(`Could not reach Factorial (${cause.code}). Please try again.`);
    } else {
      expect(message).toMatch(UNKNOWN);
    }
  });

  it('leaves a read to be tried again, also when its answer stops halfway', async () => {
    vi.stubEnv('FACTORIAL_TIMEOUT_MS', '500');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '2');
    respond = (_, response) => void response.writeHead(200).write('{"data":');
    const message = await failure(listTeams());
    expect(message).toBe('Request timed out after 0.5 seconds. Please try again.');
    expect(requests).toEqual(['GET', 'GET']);
  });

  it('a removal answered with 204 has no answer to read', async () => {
    respond = (_, response) => void response.writeHead(204).end();
    expect(await factorialRequest('/teams/teams/7', { method: 'DELETE' })).toBeUndefined();
  });
});
