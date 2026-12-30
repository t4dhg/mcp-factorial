import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { callAnswered, connect } from '../../helpers/stand-in.js';
import { registerTrainingTool } from '../../../tools/training.js';

describe('factorial_training unenroll', () => {
  let requests: Array<{ url: string; method?: string; body: unknown }>;
  let answer: unknown;

  beforeEach(() => {
    requests = [];
    answer = [
      { id: '31', access_id: '900', employee_id: '5', training_id: '1', status: 'started' },
    ];
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      requests.push({ url, method: init.method, body: JSON.parse(init.body as string) });
      return Promise.resolve(Response.json(answer));
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const unenroll = async (args = {}) =>
    callAnswered(await connect(registerTrainingTool), 'factorial_training', {
      action: 'unenroll',
      id: 31,
      ...args,
    });

  it('sends nothing before it is confirmed', async () => {
    expect(await unenroll()).toContain('confirm');
    expect(requests).toEqual([]);
  });

  it('names the one enrollment and never asks for all of them', async () => {
    expect(await unenroll({ confirm: true })).toMatch(/^Enrollment 31 removed\. /);
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe('POST');
    expect(requests[0].url).toMatch(/\/trainings\/training_memberships\/bulk_destroy$/);
    expect(requests[0].body).toEqual({ ids: ['31'] });
  });

  it.each([[[]], [null], [[null]], [{ errors: null }], [[{ id: '32', employee_id: '6' }]]])(
    'does not say it was removed when Factorial answers %j',
    async other => {
      answer = other;
      const text = await unenroll({ confirm: true });
      expect(text).toMatch(/^Error/);
      expect(text).not.toContain('Enrollment 31 removed.');
      expect(text).toContain('list_enrollments');
      expect(text).toContain('Factorial may have made this change all the same');
    }
  );

  it('knows the enrollment by its id, written as a number or as text', async () => {
    answer = [{ id: 31 }];
    expect(await unenroll({ confirm: true })).toMatch(/^Enrollment 31 removed\. /);
  });

  it.each([-1, 1.5])('sends nothing for the id %d', async id => {
    expect(await unenroll({ confirm: true, id })).toMatch(/^Error/);
    expect(requests).toEqual([]);
  });

  it('does not try to enroll somebody at a path that could take the id for another person', async () => {
    await callAnswered(await connect(registerTrainingTool), 'factorial_training', {
      action: 'enroll',
      training_id: 1,
      employee_id: 5,
    });
    expect(requests.map(r => new URL(r.url).pathname.replace(/^.*\/resources/, ''))).toEqual([
      '/trainings/memberships',
    ]);
  });
});

describe('factorial_training enroll', () => {
  const enroll = async (status: number) => {
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubGlobal('fetch', async () => Response.json({ errors: ['No'] }, { status }));
    return callAnswered(await connect(registerTrainingTool), 'factorial_training', {
      action: 'enroll',
      training_id: 1,
      employee_id: 5,
    });
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('says that it cannot work, not that a record may be missing', async () => {
    const text = await enroll(404);
    expect(text).toContain('Error: Nobody was enrolled.');
    expect(text).toContain('Enroll the person in Factorial itself.');
    expect(text).not.toContain('may not exist');
  });

  it('gives any other refusal as it is', async () => {
    const text = await enroll(403);
    expect(text).toContain('403');
    expect(text).not.toContain('Nobody was enrolled');
  });
});
