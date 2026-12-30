/** What of an answer that refuses a request is told to the caller */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearCache, listTeams } from '../../api.js';
import { formatValidationErrors, quote, withoutNumbersOf } from '../../errors.js';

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
  [{ '@someone': ['is taken'] }, '(a name, not repeated here): is taken'],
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

const AT = 'person@example.com';
const PHONE = '600 112 233';
const said = `is taken by ${AT} or ${PHONE}, ask for the shift of 2026-03-04`;
const SHAPES: Array<[string, unknown]> = [
  ['a field beside it', { errors: [{ field: 'phone', message: said }] }],
  ['its errors one level down', { field: 'phone', errors: [{ message: said }] }],
  ['a field in another part', { errors: { field: 'phone', message: 'x' }, message: said }],
  ['nested errors', { errors: { errors: [{ field: 'phone', message: 'x' }] }, message: said }],
  ['a source', { errors: [{ source: { pointer: '/data/phone_number' }, detail: said }] }],
  ['a pointer', { errors: [{ pointer: '/data/phone_number', message: said }] }],
  ['a parameter', { param: 'phone', message: said }],
  ['a place', { errors: [{ loc: ['body', 'phone'], message: said }] }],
  ['a map', { errors: { phone: ['x'] }, message: said }],
  ['a name in one word', { errors: { base: [said], homePhone: ['x'] } }],
  ['the sentence', { message: `Phone ${said}` }],
  ['a short text', `Phone ${said}`],
];
it.each([400, 403, 404, 409, 422, 500])('%i leaves out who it is about', async status => {
  for (const [shape, body] of SHAPES) {
    answer = () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    const text = await message();
    expect(text, shape).not.toMatch(/person|example\.com|600|112|233/);
  }
});

const without = (text: string, body?: unknown) => withoutNumbersOf(body)(text);

it('keeps the rest of such a sentence, and what is about no person', () => {
  expect(quote(without(said, { param: 'phone' }))).toBe(
    'is taken by (an address, not repeated here) or (a number, not repeated here), ask for the shift of 2026-03-04'
  );
  for (const text of [
    'Shift 9876543 overlaps the shift 1234567 of 2026-03-04 09:00',
    'No record with identifier 1234567',
    'Shift 1234567 is locked, contact your administrator',
    'Your account cannot change shift 1234567',
  ])
    expect(without(text, { errors: [{ field: 'start_on', message: text }] })).toBe(text);
  expect(without('1234567 is locked', { account_id: 1, note: 'x', contactable: 1 })).toContain(
    '1234567'
  );
  expect(without('Shift 1234567 is on one', { day_type: 'bank_holiday' })).toContain('1234567');
  // Short numbers, a list of them and days are nobody's
  for (const text of [
    'at least 1000',
    'one of 10, 20, 30',
    'from 2026-03-04T09:00:00.000Z',
    'on 04/03/2026',
  ])
    expect(without(text, { phone: 'x' })).toBe(text);
  // An address is one also where the answer names no field, or the sentence is cut in it
  expect(quote(`${AT} is taken`)).toBe('(an address, not repeated here) is taken');
});

it.each([400, 404])(
  '%i leaves out an address and a number where the sentence is cut',
  async status => {
    for (let before = 440; before < 500; before += 4) {
      const errors = { base: [`${'x'.repeat(before)} ${AT} ${PHONE}`], phone: ['x'] };
      answer = () => Response.json({ errors }, { status });
      expect(await message()).not.toMatch(/person|600/);
    }
  }
);

it('leaves a number out of an error inside an answer of success', async () => {
  answer = () => Response.json({ error: { message: `${PHONE} is taken` }, field: 'phone' });
  const text = await message();
  expect(text).toContain('is taken');
  expect(text).not.toContain('600');
});

it.each([
  '600112233',
  '600/112/233',
  '600.11.22.33',
  '600  112  233',
  '600-112-233',
  '600–112–233',
  '600_112_233',
  '41,000',
  '12345',
])('knows %s as a number of a person', number => {
  expect(without(`${number} is taken`, { dni: 'x' })).toBe(
    '(a number, not repeated here) is taken'
  );
  expect(without(`${number} is taken`, { syntax: 'x' })).toContain(number);
});

it.each([
  ...['phone', 'mobile', 'birthday_on', 'born', 'salary', 'bank', 'iban', 'identifier'],
  ...[
    'account_number',
    'contactNumber',
    'social_security',
    'postal_code',
    'userDni',
    'employee_nif',
  ],
  ...[
    'nie',
    'nss',
    'ssn',
    'tax_id',
    'zip',
    'salario',
    'teléfono',
    'telefono',
    'movil',
    'fecha de nacimiento',
  ],
])('knows %s as a field of a person that is a number', field => {
  expect(without('+34 (600) 112 233 is taken', { [field]: 'x' })).toBe(
    '+34 (600) 112 233 is taken'.replace('34 (600) 112 233', '(a number, not repeated here)')
  );
});

it('leaves out the day of a birth in both forms', () => {
  for (const day of ['1990-02-03', '03/02/1990'])
    for (const field of ['birthday_on', 'born', 'nacimiento'])
      expect(without(`${day} is not allowed`, { field })).not.toContain('1990');
});

it('tells thousands of refused records soon', () => {
  const errors = Array.from({ length: 9000 }, (_, i) => `Shift ${1_000_000 + i} overlaps`);
  const start = performance.now();
  expect(formatValidationErrors({ errors })).toContain('Shift 1008999 overlaps');
  expect(performance.now() - start).toBeLessThan(1000);
});

it('leaves a number out of an answer too large to look through, and does so soon', () => {
  const wide = { list: Array.from({ length: 200_000 }, () => 'x y'), phone: 'x' };
  const start = performance.now();
  expect(without('1234567 is taken', wide)).not.toContain('1234567');
  quote(without(`${'x'.repeat(1_000_000)} ${'1 '.repeat(200_000)}`, wide));
  expect(performance.now() - start).toBeLessThan(1000);
  let deep: unknown = 'phone';
  for (let i = 0; i < 100_000; i++) deep = [deep];
  expect(without('1234567 is taken', deep)).not.toContain('1234567');
});

describe('a number whose form says that it is about a person', () => {
  const GONE = '(a number, not repeated here)';

  it.each([
    '+34 600 112 233',
    '+34600112233',
    '+34 (600) 11-22-33',
    '+1 555.010.0199',
    '0034 600 112 233',
    '12345678Z',
    '12345678z',
    '12345678-Z',
    '12345678 Z',
    '12.345.678-Z',
    'X1234567L',
    'X-1234567-L',
    'ES00 0000 0000 0000 0000 0000',
    'ES0000000000000000000000',
    'GB00 TEST 0000 0000 0000 00',
    'GB00-TEST-0000-0000-0000-00',
    '+34\u00a0600\u00a0112\u00a0233',
    '+34\u202f600\u202f112\u202f233',
    '+ 34 600 112 233',
    '+34/600112233',
    '0034600112233',
    '+34 600112233445566',
    '12345678\u00a0Z',
    '12345678-z',
    '12345678 z',
    '12345678–Z',
    'X-1234567-l',
    'ES00\u00a00000\u00a00000\u00a00000\u00a00000\u00a00000',
    'ES00 0000 0000 00 0000000000',
    'ES00-0000-0000-0000-0000-0000',
    'ES00.0000.0000.0000.0000.0000',
    'es00 0000 0000 0000 0000 0000',
  ])('is left out of any reason: %s', async number => {
    for (const status of [400, 403, 404, 409, 422, 500]) {
      answer = () => Response.json({ message: `Someone (${number}) already exists` }, { status });
      expect(await message(), String(status)).toContain(`Someone (${GONE}) already exists`);
    }
    expect(quote(`taken by ${number}, ask them`)).toBe(`taken by ${GONE}, ask them`);
    expect(quote(`${number} 2026-03-04 is taken`)).toBe(`${GONE} 2026-03-04 is taken`);
  });

  it('is left out also with its name before it', () => {
    expect(quote('DNI12345678Z is taken')).toBe(`DNI${GONE} is taken`);
  });

  it('is not what a record, a day or a time looks like', () => {
    for (const text of [
      'Shift 12345678 a las 9',
      'Shift 123456789 overlaps the shift 1234567 of 2026-03-04',
      'from 2026-03-04T09:00:00+01:00 to 2026-03-04T17:00:00+0100',
      'record 12345678-a1b2-4c3d-8e9f-0123456789ab',
      'at least 1000 and at most +20000',
      'API version 2026-07-01, code AB12',
      'in 0012345678',
      'Shift 12345678 AB',
      'Shift 12345678 I cannot change',
      'Shift 12345678 y 12345679 e 12345670',
      '2026-03-04T09:00:00+1000 2026-03-05',
      'from +10 to +20',
      'the ID9007199254740993',
      'IT12 of 2026',
      'AB12 OVER LAPS THE SHIFT 123456',
    ])
      expect(quote(text)).toBe(text);
  });
});

it.each([400, 422])('%i repeats the reasons of an answer that is a list', async status => {
  const refused = async (body: unknown) => {
    answer = () => Response.json(body, { status });
    return (await message()).split('Validation failed')[1];
  };
  expect(await refused([{ message: 'Signed period', field: 'date' }])).toBe(
    ': date: Signed period'
  );
  expect(await refused(['Signed period', 'Not open'])).toBe(': Signed period, Not open');
  // What it says about a person stays out, as in any other answer
  const person = [{ id: '7', email: 'person@example.com', message: 'Private note' }];
  expect(await refused(person)).not.toMatch(/person@example|Private note/);
  expect(await refused([])).toBe('');
});
