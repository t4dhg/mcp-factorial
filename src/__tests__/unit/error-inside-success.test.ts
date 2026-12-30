/**
 * An answer with status 200 that holds an error, or another record than the
 * one asked for. Read as a success, it would be a false answer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../../api/index.js';
import { clearCache } from '../../api/index.js';
import { WriteOutcomeUnknownError } from '../../errors.js';
import { installAttribution } from '../../auth/attribution.js';
import { registerTeamsTool } from '../../tools/teams.js';
import { callAnswered, callText, connect } from '../helpers/stand-in.js';
import { deleteOne, fetchList, fetchOne, fetchPage, patchOne, postOne } from '../../http-client.js';

let answer: unknown;
const requests: string[] = [];

beforeEach(() => {
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  requests.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: unknown, init?: RequestInit) => {
      requests.push(init?.method ?? 'GET');
      return Promise.resolve(Response.json(answer));
    })
  );
  clearCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const ERRORS: [unknown, string | undefined][] = [
  [{ errors: ['Not ready'] }, 'Not ready'],
  [{ errors: { errors: ['Not ready'] } }, 'Not ready'],
  [{ errors: { name: ['is too long'] } }, undefined],
  [{ errors: 'Not ready' }, undefined],
  [{ data: null, errors: ['Not ready'] }, 'Not ready'],
  [{ data: { id: '7' }, errors: ['Not ready'] }, 'Not ready'],
  [{ id: '7', errors: ['Not ready'] }, 'Not ready'],
  [{ message: 'Not ready' }, 'Not ready'],
  [{ error: 'Not ready' }, 'Not ready'],
  [{ error: { message: 'Not ready' } }, 'Not ready'],
  [{ error: true }, undefined],
  [{ message: ['Not ready'] }, undefined],
  [{ data: { id: '7', errors: ['Not ready'] } }, 'Not ready'],
  [{ data: { errors: ['Not ready'] } }, 'Not ready'],
  [{ data: { id: '7' }, error: 'Not ready' }, 'Not ready'],
  [[{ id: '7', errors: ['Not ready'] }], 'Not ready'],
  [{ data: [{ id: '7' }, { id: '7', errors: ['Not ready'] }] }, 'Not ready'],
  // The text of the entry that went well is not the reason
  [[{ message: 'Saved' }, { errors: ['Not ready'] }], 'Not ready'],
];

describe('an error inside a successful answer', () => {
  it.each(ERRORS)('is no record: %j', async (body, said) => {
    answer = body;
    const failure = await fetchOne('/teams/teams/7').catch((error: Error) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('does not hold record 7');
    if (said) expect((failure as Error).message).toContain(`Factorial said: ${said}.`);
  });

  it.each(ERRORS)('leaves the outcome of a write unknown: %j', async (body, said) => {
    answer = body;
    for (const write of [
      () => postOne('/teams/teams', { name: 'A' }),
      () => patchOne('/teams/teams/7', { name: 'A' }),
      () => deleteOne('/teams/teams/7'),
    ]) {
      const failure = await write().then(
        () => undefined,
        (error: Error) => error
      );
      expect(failure).toBeInstanceOf(WriteOutcomeUnknownError);
      expect(failure?.message).toContain('its answer holds an error');
      if (said) expect(failure?.message).toContain(`Factorial said: ${said}.`);
    }
    // Never sent a second time
    expect(requests).toEqual(['POST', 'PATCH', 'DELETE']);
  });

  it('makes a list doubtful, also when there are records beside it', async () => {
    answer = { data: [{ id: '1' }], errors: ['Shard 2 is down'] };
    for (const read of [fetchList, fetchPage]) {
      await expect(read('/teams/teams')).rejects.toThrow(
        'the list may not be complete. Factorial said: Shard 2 is down.'
      );
    }
  });
});

describe('a list with an error', () => {
  it.each([
    { data: [], error: 'Not ready' },
    { data: [], message: 'Not ready' },
    { data: null, errors: null, error: 'Not ready' },
    { errors: null, message: 'Not ready' },
    { data: [{ id: '1' }], error: 'Not ready' },
    { data: [{ id: '1', errors: ['Not ready'] }] },
    [{ id: '1', errors: ['Not ready'] }],
  ])('is never read as the records there are: %j', async body => {
    answer = body;
    for (const read of [fetchList, fetchPage]) {
      await expect(read('/teams/teams')).rejects.toThrow('Factorial said: Not ready.');
    }
  });

  it('is none when it only lacks records, and good with a message beside them', async () => {
    answer = { errors: null };
    expect(await fetchList('/teams/teams')).toEqual([]);
    answer = { data: [{ id: '1', message: 'A field' }], message: '1 record' };
    expect(await fetchList('/teams/teams')).toHaveLength(1);
  });
});

describe('a write', () => {
  it('keeps what Factorial said when that is only an invitation to try again', async () => {
    for (const said of ['Please try again.', 'Please try again later.']) {
      answer = { errors: [said] };
      await expect(patchOne('/teams/teams/7', {})).rejects.toThrow(
        `Factorial said: ${said} Factorial may have made this change all the same.`
      );
    }
  });

  it('is not called recorded when its answer does not show that', async () => {
    const remove = async () => {
      const client = await connect(server => {
        installAttribution(server);
        registerTeamsTool(server);
      });
      return callAnswered(client, 'factorial_teams', { action: 'delete', id: 7, confirm: true });
    };
    for (const body of [{ id: '8' }, { errors: ['Not now'] }]) {
      answer = body;
      const text = await remove();
      expect(text).toContain('Factorial may have made this change all the same');
      expect(text).not.toContain('Factorial recorded');
      expect(text).toContain('Factorial records whatever this call changed');
    }
    answer = { id: '7' };
    expect(await remove()).toContain('Attribution:');
  });

  it('is not a done deletion when the answer names another record', async () => {
    for (const body of [{ id: '70' }, { data: { id: 8 } }]) {
      answer = body;
      await expect(deleteOne('/teams/teams/7')).rejects.toThrow(WriteOutcomeUnknownError);
    }
    for (const body of [null, {}, { id: 7 }]) {
      answer = body;
      await deleteOne('/teams/teams/7');
    }
  });
});

describe('an answer without an error', () => {
  it.each([
    [{ id: '7', errors: null }],
    [{ id: '7', errors: [] }],
    [{ id: 7, errors: {} }],
    [{ id: '7', message: 'A field of the record' }],
    [{ data: { id: '7', error: 'A field of the record' } }],
  ])('is the record: %j', async body => {
    answer = body;
    expect(String((await fetchOne<{ id: unknown }>('/teams/teams/7')).id)).toBe('7');
    expect(String((await patchOne<{ id: unknown }>('/teams/teams/7', {})).id)).toBe('7');
    await deleteOne('/teams/teams/7');
  });

  it('is a list when its errors are empty', async () => {
    answer = { data: [{ id: '1' }], errors: null };
    expect(await fetchList('/teams/teams')).toEqual([{ id: '1' }]);
  });
});

describe('a read by ID', () => {
  it.each([[{ id: '70' }], [{}], [null], [[{ id: '7' }]], ['7'], [{ data: [{ id: '7' }] }]])(
    'does not take %j for record 7',
    async body => {
      answer = body;
      await expect(fetchOne('/teams/teams/7')).rejects.toThrow('does not hold record 7');
    }
  );

  // The reads that check a record a second way must not hide it either
  it.each(['getEmployee', 'getDocument', 'getShift', 'getLeave', 'getTeam', 'getProject'] as const)(
    '%s gives no record from an error, and keeps none',
    async name => {
      answer = { errors: ['Not ready'] };
      await expect(api[name](7)).rejects.toThrow('Factorial said: Not ready.');
      await expect(api[name](7)).rejects.toThrow('Factorial said: Not ready.');
      expect(requests).toHaveLength(2);
    }
  );
});
