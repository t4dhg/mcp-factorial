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

it.each([401, 403, 404, 409, 418, 429, 500])('%i gives a title with its detail', async status => {
  answer = () =>
    Response.json({ title: 'Not allowed', detail: 'The period is closed' }, { status });
  expect(await message()).toContain('Not allowed: The period is closed');
  answer = () => Response.json({ errors: [{ detail: 'The period is closed' }] }, { status });
  expect(await message()).toContain('The period is closed');
  // This can be a record, such as a job posting
  answer = () => Response.json({ title: 'Builder', salary: 1 }, { status });
  expect(await message()).not.toContain('Builder');
  for (const id of ['id', 'uuid']) {
    answer = () =>
      Response.json({ [id]: 2, title: 'Person 2', detail: 'Something else' }, { status });
    expect(await message()).not.toMatch(/Person 2|Something/);
  }
  for (const detail of ['', 'See the list']) {
    answer = () => Response.json({ detail, errors: ['The period is closed'] }, { status });
    expect(await message()).toContain('The period is closed');
  }
});

it.each([400, 422])('%i reads each shape of a refusal', async status => {
  for (const [body, said] of [
    [{ title: 'Not valid', detail: 'The day is closed' }, 'Not valid: The day is closed'],
    [{ detail: 'The day is closed' }, 'The day is closed'],
    [
      { errors: [{ title: 'Not valid', detail: 'is closed', source: { pointer: '/data/day' } }] },
      '/data/day: Not valid: is closed',
    ],
    [
      {
        errors: [
          { field: 'day', message: 'is closed', code: 'closed' },
          { field: 'name', message: 'is empty' },
        ],
      },
      'field: day; message: is closed; code: closed, name: is empty',
    ],
    [{ errors: [{ status: '422', detail: 'is closed' }] }, 'is closed'],
    // Nothing that tells one refusal from another is left out
    [
      { errors: [{ source: { parameter: 'day' }, detail: 'is closed' }] },
      'source: parameter: day; detail: is closed',
    ],
    [{ errors: [{ field: ['day'], message: 'is closed' }] }, 'field: day; message: is closed'],
    [
      {
        errors: [
          { id: 5, message: 'overlaps' },
          { id: 9, message: 'overlaps' },
        ],
      },
      'id: 5; message: overlaps, id: 9; message: overlaps',
    ],
    [{ errors: [{ title: 'name', message: 'is empty' }] }, 'title: name; message: is empty'],
    [{ errors: [{ title: 7, detail: 'is closed' }] }, 'title: 7; detail: is closed'],
    [{ errors: [{ title: ['day'], detail: 'is closed' }] }, 'title: day; detail: is closed'],
    [
      { errors: [{ source: { pointer: 5 }, detail: 'is closed' }] },
      'source: pointer: 5; detail: is closed',
    ],
    [{ errors: [{ source: 12, message: 'is closed' }] }, 'source: 12; message: is closed'],
    [
      { errors: [{ field: 'day', source: { pointer: '/a' }, message: 'bad' }] },
      'field: day; source: pointer: /a; message: bad',
    ],
    [{ errors: [{ status: 100, message: 'bad' }] }, 'status: 100; message: bad'],
    [{ errors: [{ status: 'is invalid', message: 'bad' }] }, 'status: is invalid; message: bad'],
    [
      { errors: { shifts: [{ start: ['is late'] }, { end: ['is early'] }] } },
      'shifts: start: is late, end: is early',
    ],
    // The names of fields, which are never left out
    [{ errors: { title: 'is empty', detail: 'is long' } }, 'title: is empty; detail: is long'],
    [
      { errors: [{ message: 'is empty', salary: 'is too low' }] },
      'message: is empty; salary: is too low',
    ],
    [{ errors: [{ title: 'is empty' }] }, 'title: is empty'],
    [{ errors: { base: [7, null, true] } }, 'base: 7, null, true'],
  ] as const) {
    answer = () => Response.json(body, { status });
    expect(await message()).toBe(
      `Factorial refused this request (HTTP ${status}). Validation failed: ${said}`
    );
  }
});

it('follows a refusal without end only so far', async () => {
  let errors: unknown = 'is wrong';
  for (let i = 0; i < 3000; i++) errors = { again: errors };
  answer = () => Response.json({ errors }, { status: 422 });
  expect((await message()).length).toBeLessThan(700);
});

const person = {
  first_name: 'Invented',
  email: 'person@example.com',
  address: 'Elm Street West',
  gender: 'female',
  social_security_number: '28 1234567890',
  bank: { number: 'ES00 0000 0000 0000', holder: 'Invented Person' },
  salary: 41000,
  phone_numbers: ['+34 600 000 000'],
  observations: 'Often ill',
};
const PRIVATE = /Invented|person@|1234567890|ES00|Elm|female|41000|600|ill\b/;

it.each([400, 422])('%i does not repeat a record', async status => {
  const record = { ...person, id: 5, employee_id: 3, reason: 'Has the flu, is ill' };
  for (const errors of [
    record,
    [record],
    { ...record, id: '5' },
    { ...record, id: '0b6f8c1e-0000-4000-8000-000000000000' },
    { employee: record },
    { base: ['is refused', record] },
    { a: { b: { c: { d: { e: record } } } } },
    // Without an ID, or as a part of an error, by field
    person,
    [person],
    { id: 5, message: 'is refused', ...person },
    { id: 5, title: 'Refused', detail: 'is refused', ...person },
    [{ code: 'refused', message: 'is refused', ...person }],
    { email: ['is taken', 'person@example.com', 'is taken by person@example.com'] },
    { email: [{ error: 'taken', value: 'person@example.com' }] },
    { dni: ['ill'], nss: 'ill', sex: 'ill', employee_nif: ['ill'], medical_note: 'ill' },
    { salary: [{ error: 'too_big', value: 41000, count: 41000 }] },
    [{ field: 'salary', message: 'is too big', value: 41000 }],
    {
      first_name: ['Invented is taken'],
      observations: ['Has diabetes, is ill', 'Is not well, ill'],
    },
    { note: 'Already on sick leave, ill', description: 'Is pregnant and ill' },
    // By its ID and the one of the employee, though no field is about a person
    { id: 5, employee_id: 3, hours: 8, kind: 'ill' },
    { 'person@example.com': ['is taken'], '28 1234567890': ['is taken'] },
  ]) {
    answer = () => Response.json({ errors }, { status });
    expect(await message()).not.toMatch(PRIVATE);
  }
  answer = () => Response.json({ errors: { base: ['is refused'], employee: record } }, { status });
  expect(await message()).toBe(
    `Factorial refused this request (HTTP ${status}). ` +
      'Validation failed: base: is refused; employee: (a record, not repeated here, with ' +
      `${Object.keys(record).join(', ')})`
  );
});

it.each([
  [{ id: 'is invalid', email: 'is taken' }, 'id: is invalid; email: is taken'],
  [{ name: null, day: ['is closed'] }, 'name: null; day: is closed'],
  [
    { email: ['Taken'], city: ['is too long (at most 50)'] },
    'email: Taken; city: is too long (at most 50)',
  ],
  [
    { email: ["can't be blank"], name: ['No es válido'] },
    "email: can't be blank; name: No es válido",
  ],
  [
    { email: ["doesn't match", 'doesn’t match', "isn't valid", 'is not a valid email'] },
    "email: doesn't match, doesn’t match, isn't valid, is not a valid email",
  ],
  [
    {
      name: [
        'has already been taken',
        'may not be blank',
        'must not have spaces',
        'tiene que ser único',
      ],
    },
    'name: has already been taken, may not be blank, must not have spaces, tiene que ser único',
  ],
  [
    {
      description: [
        'is required',
        "can't be empty",
        'cannot be empty',
        'is too short (minimum is 5)',
      ],
    },
    "description: is required, can't be empty, cannot be empty, is too short (minimum is 5)",
  ],
  [{ email: [{ message: 'Use another', code: 'E1' }] }, 'email: message: Use another; code: E1'],
  [
    { start: '2026-01-01 no', days: ['máximo 30', '日付が無効です'] },
    'start: 2026-01-01 no; days: máximo 30, 日付が無効です',
  ],
  [[{ id: 5, reason: 'overlaps', count: 2 }], 'id: 5; reason: overlaps; count: 2'],
  [[{ id: 5, errors: ['overlaps'] }], 'id: 5; errors: overlaps'],
])('repeats the reasons of %j', async (errors, said) => {
  answer = () => Response.json({ errors }, { status: 422 });
  expect(await message()).toBe(
    `Factorial refused this request (HTTP 422). Validation failed: ${said}`
  );
});

it('does not repeat why somebody left, and keeps why the value was refused', async () => {
  const refused = async (said: string, field = 'termination_reason') => {
    answer = () => Response.json({ errors: { [field]: [said] } }, { status: 422 });
    return message();
  };
  expect(await refused('Left after a long illness')).toContain('termination_reason');
  expect(await refused('Left after a long illness')).not.toContain('illness');
  expect(await refused('Left after a long illness', 'reason')).not.toContain('illness');
  answer = () =>
    Response.json({ errors: { reason: 'Left after a long illness' } }, { status: 422 });
  expect(await message()).not.toContain('illness');
  answer = () =>
    Response.json(
      { errors: { termination: { reason: ['Left after a long illness'] } } },
      { status: 422 }
    );
  expect(await message()).not.toContain('illness');
  expect(await refused('is too long')).toContain('is too long');
});

it('says of a list that is not there which path it was, and nothing of a record', async () => {
  answer = () => Response.json({}, { status: 404 });
  const text = await message();
  expect(text).toContain('/teams/teams');
  expect(text).toContain('FACTORIAL_API_VERSION');
  expect(text).not.toContain('may not exist');
});
