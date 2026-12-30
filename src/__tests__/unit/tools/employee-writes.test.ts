import { clearShown } from '../../../tools/questions.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cache } from '../../../cache.js';
import { callAnswered, callText, connect } from '../../helpers/stand-in.js';
import { registerEmployeesTool } from '../../../tools/employees.js';

/** What Factorial answers for the employee, with the fields a test changes */
const person = (changes = {}) => ({
  id: '5',
  first_name: 'Test',
  last_name: 'Person',
  full_name: 'Test Person',
  email: 'test.person@example.com',
  birthday_on: '1990-06-06',
  manager_id: '7',
  terminated_on: null,
  ...changes,
});

let requests: Array<{ path: string; method?: string; body: unknown }>;
let answer: unknown;

beforeEach(() => {
  clearShown();
  cache.clear();
  requests = [];
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    // What the employee was is read once more, and is not what is tested here
    if ((init.method ?? 'GET') === 'GET') return Promise.resolve(Response.json(person()));
    requests.push({
      path: new URL(url).pathname.replace(/^.*\/resources/, ''),
      method: init.method,
      body: JSON.parse(init.body as string),
    });
    return Promise.resolve(Response.json(answer));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const call = async (args: Record<string, unknown>, how = callAnswered) =>
  how(await connect(registerEmployeesTool), 'factorial_employees', { id: 5, ...args });

describe('factorial_employees terminate', () => {
  const terminate = (args = {}) =>
    call({ action: 'terminate', terminated_on: '2026-03-31', confirm: true, ...args });

  it('sends nothing before it is confirmed', async () => {
    answer = person({ terminated_on: '2026-03-31' });
    expect(await terminate({ confirm: undefined })).toContain('confirm');
    expect(requests).toEqual([]);
  });

  it('uses the documented request, with the reason', async () => {
    answer = person({ terminated_on: '2026-03-31', termination_reason: 'End of project' });
    expect(await terminate({ termination_reason: 'End of project' })).toMatch(
      /^Employee terminated\. It was: "Test Person", "test.person@example.com"\.\n\n/
    );
    expect(requests).toEqual([
      {
        path: '/employees/employees/terminate',
        method: 'POST',
        body: { id: '5', terminated_on: '2026-03-31', termination_reason: 'End of project' },
      },
    ]);
  });

  it.each([{ terminated_on: '2026-04-30' }, { termination_reason: 'Another reason' }])(
    'asks again when it is confirmed with other values than the question showed: %o',
    async other => {
      const ask = { action: 'terminate', terminated_on: '2026-03-31', termination_reason: 'End' };
      answer = person({ terminated_on: '2026-03-31', termination_reason: 'End' });
      await call(ask);
      const again = await call({ ...ask, confirm: true, ...other }, callText);
      expect(again).toContain(
        `Asked: end the employment on ${other.terminated_on ?? '2026-03-31'}, ` +
          `with the reason "${other.termination_reason ?? 'End'}".`
      );
      expect(again).toContain('but not as the answer to this question');
      expect(requests).toEqual([]);
      // The question about the first values is no longer the last one
      expect(await call({ ...ask, confirm: true }, callText)).toContain('but not as the answer');
      expect(requests).toEqual([]);
      expect(await call({ ...ask, confirm: true }, callText)).toMatch(/^Employee terminated/);
      expect(requests).toHaveLength(1);
    }
  );

  it('asks with the reason, and only when there is one', async () => {
    const asked = await terminate({ confirm: undefined, termination_reason: 'End\nof "project"' });
    expect(asked).toContain(
      'Asked: end the employment on 2026-03-31, with the reason "End\\nof \\"project\\"".\n'
    );
    expect(await terminate({ confirm: undefined })).toContain(
      'Asked: end the employment on 2026-03-31.\n'
    );
    expect(requests).toEqual([]);
  });

  it.each([null, undefined, 'Other'])('says so when the reason is saved as %s', async saved => {
    answer = person({ terminated_on: '2026-03-31', termination_reason: saved });
    const text = await terminate({ termination_reason: 'End of project' });
    expect(text).toMatch(/^Employee terminated\. Factorial's answer does not show the reason/);
    expect(text).toContain('do not send it again');
    expect(text).toContain('It was: "Test Person"');
  });

  it('sends no reason when none was given', async () => {
    answer = person({ terminated_on: '2026-03-31' });
    expect(await terminate()).not.toContain('does not show');
    expect(requests[0].body).toEqual({ id: '5', terminated_on: '2026-03-31' });
  });

  it.each([
    ['without the date', person()],
    ['with another date', person({ terminated_on: '2026-04-30' })],
    ['about somebody else', person({ id: '6', terminated_on: '2026-03-31' })],
    ['with nothing', null],
    ['with no record', { errors: null }],
  ])('does not say terminated when Factorial answers %s', async (_case, other) => {
    answer = other;
    const text = await terminate();
    expect(text).toMatch(/^Error/);
    expect(text).not.toContain('Employee terminated');
    expect(text).toContain('before trying again');
    expect(requests).toHaveLength(1);
  });

  it('takes a date with a time after it for that date', async () => {
    answer = person({ terminated_on: '2026-03-31T00:00:00Z' });
    expect(await terminate()).toMatch(
      /^Employee terminated\. It was: "Test Person", "test.person@example.com"\.\n\n/
    );
  });

  it.each([
    ['worked', '2026-03-31'],
    ['is in doubt', null],
  ])('forgets what it knew of the employees when it %s', async (_case, terminated_on) => {
    cache.set('employees:all', ['before'], 60_000);
    cache.set('employee:5', 'before', 60_000);
    answer = person({ terminated_on });
    await terminate();
    expect(cache.get('employees:all')).toBeUndefined();
    expect(cache.get('employee:5')).toBeUndefined();
  });

  it.each(['2026-02-30', '31/03/2026', 'tomorrow'])('sends nothing for the date %s', async date => {
    expect(await terminate({ terminated_on: date })).toMatch(/^Error/);
    expect(requests).toEqual([]);
  });
});

describe('factorial_employees update', () => {
  it.each([{ email: 'new.address@example.com' }, { manager_id: 8 }])(
    'asks before it changes %o, and sends other values at once',
    async change => {
      answer = person({ ...change, first_name: 'New' });
      const asked = await call({ action: 'update', first_name: 'New', ...change });
      expect(asked).toContain('`confirm: true`');
      expect(asked).toContain('Employee 5: "Test Person", "test.person@example.com"');
      expect(asked).toContain(`Asked: first_name "New", ${Object.keys(change)[0]} `);
      expect(requests).toEqual([]);
      const confirmed = { action: 'update', first_name: 'New', ...change, confirm: true };
      expect(await call(confirmed, callText)).toMatch(/^Employee updated\. /);
      expect(await call({ action: 'update', first_name: 'New' })).toMatch(/^Employee updated\. /);
      expect(requests).toHaveLength(2);
    }
  );

  it('says which values Factorial did not take', async () => {
    answer = person({ first_name: 'New' });
    const text = await call({
      action: 'update',
      first_name: 'New',
      email: 'new.address@example.com',
      manager_id: 8,
      confirm: true,
    });
    expect(text).toMatch(
      /^Employee updated in part\. .*not show the new value of: email, manager_id\./
    );
    expect(text).not.toMatch(/^Employee updated[.:]/);
  });

  it('says updated when the answer shows every value, ids as text included', async () => {
    answer = person({ first_name: 'New', manager_id: '8' });
    const text = await call({ action: 'update', first_name: 'New', manager_id: 8, confirm: true });
    expect(text).toMatch(/^Employee updated\. /);
  });

  it('says nothing was updated when no value was taken', async () => {
    answer = person();
    const text = await call({ action: 'update', email: 'new.address@example.com', confirm: true });
    expect(text).toMatch(/^Error: .*email/);
  });

  it.each([null, { errors: null }])('is an error when Factorial answers %j', async other => {
    answer = other;
    expect(await call({ action: 'update', first_name: 'New' })).toMatch(
      /^Error: Nothing shows that the employee was updated\. .*first_name/
    );
    // An empty value is not shown by the lack of a record
    expect(await call({ action: 'update', first_name: '' })).toMatch(/^Error: Nothing shows/);
  });

  it('sends nothing when there is nothing to change', async () => {
    answer = person();
    const text = await call({ action: 'update', terminated_on: '2026-03-31' });
    expect(text).toMatch(/^Error: nothing to update/);
    expect(requests).toEqual([]);
  });

  it('does not take another capitalisation for the new value, except in a code or an email', async () => {
    answer = person({ first_name: 'test', gender: 'Female', email: 'test.person@example.com' });
    const text = await call({
      action: 'update',
      first_name: 'Test',
      email: 'Test.Person@example.com',
      gender: 'female',
      confirm: true,
    });
    expect(text).toContain('not show the new value of: first_name.');
  });

  it('takes the same name with other spacing or accents stored another way', async () => {
    answer = person({ first_name: 'Jos\u00e9 Test' });
    const text = await call({ action: 'update', first_name: ' Jose\u0301  Test ' });
    expect(text).toMatch(/^Employee updated\. /);
  });

  it('shows the record next to what was not taken', async () => {
    answer = person({ first_name: 'New' });
    const text = await call({ action: 'update', first_name: 'New', manager_id: 8, confirm: true });
    expect(text).toContain('"manager_id": "7"');
  });
});
