/** Where a key, a token or a body goes when an answer is a redirect */
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache, createTeam, listTeams } from '../../api.js';
import { credentialedFetch } from '../../credentialed-fetch.js';

interface Seen {
  method?: string;
  url?: string;
  key?: string | string[];
  body: string;
}

describe('a redirect', () => {
  const servers: Server[] = [];
  let answer: (response: ServerResponse, url: string) => void;
  let there: Seen[];
  let elsewhere: Seen[];
  let here: string;
  let other: string;

  const listen = async (seen: Seen[], respond: (r: ServerResponse, url: string) => void) => {
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', part => (body += part));
      request.on('end', () => {
        const { method, url = '', headers } = request;
        seen.push({ method, url, key: headers['x-api-key'], body });
        respond(response, url);
      });
    });
    servers.push(server);
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const list = (response: ServerResponse) =>
    response.end(JSON.stringify({ data: [{ id: '7', name: 'A' }], meta: { total: 1 } }));

  beforeEach(async () => {
    clearCache();
    there = [];
    elsewhere = [];
    here = await listen(there, (response, url) => answer(response, url));
    other = await listen(elsewhere, list);
    vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
    vi.stubEnv('FACTORIAL_BASE_URL', here);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(servers.splice(0).map(s => new Promise(done => s.close(done))));
  });
  const to = (status: number, location: string) => (response: ServerResponse) =>
    void response.writeHead(status, { location }).end();

  it.each([301, 302, 303, 307, 308])('%i to another host gets no key', async status => {
    answer = to(status, `${other}/teams`);
    const error = (await listTeams().catch((e: unknown) => e)) as Error;
    expect(error.message).toContain(`redirect (${status}) to ${other},`);
    expect(error.message).toContain('credentials were not sent there');
    expect(elsewhere).toEqual([]);
    // Another try would get the same answer
    expect(there).toHaveLength(1);
  });

  it.each([
    [302, true],
    [307, false],
  ])('%i after a write is not followed to another host', async (status, unknown) => {
    // A write that a 302 answers would be repeated as a read, on this host too
    for (const host of status === 302 ? [here, other] : [other]) {
      there.length = 0;
      answer = to(status, `${host}/elsewhere`);
      const error = (await createTeam({ name: 'A' }).catch((e: unknown) => e)) as Error;
      expect(error.message).toContain(`redirect (${status})`);
      const own = host === here;
      expect(error.message.includes('another address of its own, which a request that')).toBe(own);
      expect(error.message.includes('credentials were not sent there')).toBe(!own);
      // Only 307 says that nothing was done
      expect(/may have made this change/.test(error.message)).toBe(unknown);
      expect(there.map(r => r.method)).toEqual(['POST']);
    }
    expect(elsewhere).toEqual([]);
  });

  it('on the same host is followed by a read, with the key', async () => {
    answer = (response, url) =>
      url.startsWith('/moved') ? list(response) : to(301, '/moved')(response);
    const teams = await listTeams();
    expect(teams.data.map(t => t.name)).toEqual(['A']);
    expect(there.map(r => r.key)).toEqual(['test-key', 'test-key']);
  });

  it.each([307, 308])('%i on the same host is followed by a write, once', async status => {
    answer = (response, url) =>
      url.startsWith('/moved')
        ? void response.end(JSON.stringify({ id: '7', name: 'A' }))
        : to(status, `${here.replace('//', '//user:secret@')}/moved`)(response);
    expect((await createTeam({ name: 'A' })).name).toBe('A');
    expect(there.map(r => [r.method, r.url?.startsWith('/moved'), r.key])).toEqual([
      ['POST', false, 'test-key'],
      ['POST', true, 'test-key'],
    ]);
    expect(JSON.parse(there[1].body)).toEqual(JSON.parse(there[0].body));
  });

  it('without an end is given up', async () => {
    answer = to(302, '/again');
    await expect(listTeams()).rejects.toThrow(/redirect \(302\).*, after 5 others\./);
    expect(there).toHaveLength(6);
  });

  it('to an address that cannot be read is refused', async () => {
    answer = to(302, 'http://');
    await expect(listTeams()).rejects.toThrow('an address that cannot be read');
  });

  it('gets no token or secret of a form either', async () => {
    answer = to(307, `${other}/token`);
    const body = 'refresh_token=placeholder';
    await expect(credentialedFetch(here, { method: 'POST', body })).rejects.toThrow('not followed');
    expect(elsewhere).toEqual([]);
  });
});
