import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { clearCache, searchEmployees } from '../../../api.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerEmployeeResources } from '../../../resources/employees.js';
import {
  callText,
  connect,
  inventEmployees,
  listedIds,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => String(from + i));

describe('factorial_employees list, for a company of 300', () => {
  let requests: StandInRequest[];

  beforeEach(() => {
    clearCache();
    requests = [];
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubGlobal(
      'fetch',
      standInFetch(
        {
          '/employees/employees': inventEmployees(300),
          '/teams/teams': [
            { id: '7', name: 'Support', employee_ids: ['5', '150', '296'], lead_ids: [] },
            { id: '8', name: 'Empty', employee_ids: [], lead_ids: [] },
            { id: '10', name: 'Members not returned' },
            { id: '9', name: 'Partly hidden', employee_ids: ['5', '999'], lead_ids: [] },
          ],
        },
        requests
      )
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const list = async (args: Record<string, unknown>) =>
    callText(await connect(registerEmployeesTool), 'factorial_employees', {
      action: 'list',
      ...args,
    });

  it('returns only as many people as limit asks for, and says how many there are', async () => {
    const text = await list({ limit: 20 });
    expect(listedIds(text)).toEqual(range(1, 20));
    expect(text).toContain('Page 1 of 15 (300 total items) - More pages available');
  });

  it('returns the page that was asked for and nothing after it', async () => {
    expect(listedIds(await list({ limit: 20, page: 2 }))).toEqual(range(21, 40));
  });

  it('ends on the last page without promising more', async () => {
    const text = await list({ page: 3 });
    expect(listedIds(text)).toEqual(range(201, 300));
    expect(text).toContain('Page 3 of 3 (300 total items)');
    expect(text).not.toContain('More pages available');
  });

  it('returns the members of the team that was asked for, and nobody else', async () => {
    const text = await list({ team_id: 7 });
    expect(listedIds(text)).toEqual(['5', '150', '296']);
    expect(text).toContain('(3 total items)');
    expect(text).not.toContain('Note:');
  });

  it('applies the team and the location together', async () => {
    expect(listedIds(await list({ team_id: 7, location_id: 1 }))).toEqual(['5']);
  });

  it('returns nobody for a team without members', async () => {
    expect(listedIds(await list({ team_id: 8 }))).toEqual([]);
  });

  it('says so when a team has members the employee list does not contain', async () => {
    const text = await list({ team_id: 9 });
    expect(listedIds(text)).toEqual(['5']);
    expect(text).toContain('Note: 1 member of this team is not in the employee list');
  });

  it('is an error, not the whole company, when the team does not exist', async () => {
    const client = await connect(registerEmployeesTool);
    const result = await client.callTool({
      name: 'factorial_employees',
      arguments: { action: 'list', team_id: 12345 },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).not.toContain('Person');
  });

  it('does not call a team empty when Factorial did not return its members', async () => {
    expect(await list({ team_id: 10 })).toContain(
      'Factorial did not return the members of team 10'
    );
  });

  it('pages within a team, and never more than 100 at a time', async () => {
    expect(listedIds(await list({ team_id: 7, limit: 2, page: 2 }))).toEqual(['296']);
    expect(listedIds(await list({ limit: 500 }))).toEqual(range(1, 100));
  });

  it('rounds a fractional page or limit down instead of starting in the middle of one', async () => {
    expect(listedIds(await list({ page: 1.5, limit: 20 }))).toEqual(range(1, 20));
    expect(listedIds(await list({ page: 2, limit: 2.5 }))).toEqual(range(3, 4));
  });

  it('keeps the organization chart complete', async () => {
    const client = await connect(registerEmployeeResources);
    const { contents } = await client.readResource({ uri: 'factorial://org-chart' });
    const { text } = contents[0] as { text: string };
    expect(text.split('\n').filter(line => line.includes('"id"'))).toHaveLength(300);
    const [root, ...otherRoots] = JSON.parse(text);
    expect(otherRoots).toEqual([]);
    expect(root.id).toBe('1');
    expect(root.reports.map((r: { id: string }) => r.id)).toEqual(range(2, 300));
  });

  it('keeps the employee directory complete', async () => {
    const client = await connect(registerEmployeeResources);
    const { resources } = await client.listResources();
    const people = resources.filter(r => r.uri.startsWith('factorial://employees/'));
    expect(people).toHaveLength(300);
  });

  it('says when Factorial no longer sends the identifier, and not when it is empty', async () => {
    const told = async (identifier: string | null | undefined) => {
      clearCache();
      const people = inventEmployees(2).map(person => ({
        ...person,
        identifier,
        terminated_on: null,
      }));
      vi.stubGlobal('fetch', standInFetch({ '/employees/employees': people }));
      const client = await connect(registerEmployeesTool);
      return callText(client, 'factorial_employees', { action: 'list' });
    };
    expect(await told(undefined)).toContain('No record of this list has: identifier.');
    for (const empty of ['', null]) {
      const text = await told(empty);
      expect(text).toContain('"identifier":null');
      expect(text).not.toContain('No record of this list');
    }
  });

  it('says who in the directory is not active', async () => {
    clearCache();
    const [first, second, third, fourth] = inventEmployees(4);
    const left = { ...fourth, terminated_on: '2020-01-31' };
    const unsaid = { ...third, active: null };
    const people = { '/employees/employees': [{ ...first, active: false }, second, unsaid, left] };
    vi.stubGlobal('fetch', standInFetch(people));
    const { resources } = await (await connect(registerEmployeeResources)).listResources();
    expect(resources.slice(1).map(r => r.description)).toEqual([
      'Employee: Person 1 (person1@example.com, not active)',
      'Employee: Person 2 (person2@example.com)',
      'Employee: Person 3 (person3@example.com, not known whether active)',
      'Employee: Person 4 (person4@example.com, left the company on 2020-01-31)',
    ]);
  });

  it('still lists the other resources when the employees cannot be read', async () => {
    clearCache();
    vi.stubGlobal('fetch', () =>
      Promise.resolve(Response.json({ errors: ['Unauthorized'] }, { status: 401 }))
    );
    const client = await connect(registerEmployeeResources);
    const { resources } = await client.listResources();
    expect(resources.map(r => r.uri)).toEqual(['factorial://org-chart']);
    await expect(client.readResource({ uri: 'factorial://org-chart' })).rejects.toThrow(
      /Invalid API key/
    );
  });
});

describe('factorial_employees search', () => {
  let requests: StandInRequest[];

  beforeEach(() => {
    clearCache();
    requests = [];
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    const people = inventEmployees(300);
    Object.assign(people[0], {
      full_name: 'Ana  García López',
      preferred_name: 'Nita',
      active: false,
    });
    Object.assign(people[1], { full_name: 'José Núñez'.normalize('NFD') });
    Object.assign(people[2], { full_name: null, first_name: 'Ann', last_name: 'Three' });
    Object.assign(people[3], { full_name: 'Łukasz O’Brien-Sørensen' });
    Object.assign(people[4], { full_name: 'かく', email: 'person5@garcia-group.example' });
    Object.assign(people[5], { full_name: 'がく' });
    Object.assign(people[8], { full_name: 'Артём Семёнов' });
    Object.assign(people[9], { full_name: 'ΓΙΩΡΓΟΣ Παπαδόπουλος' });
    Object.assign(people[10], { full_name: 'Nguyễn Thị Hường' });
    Object.assign(people[6], { full_name: 'Андреи' });
    Object.assign(people[7], { full_name: 'Андрей', first_name: 'Joan', last_name: 'Nadal' });
    vi.stubGlobal(
      'fetch',
      standInFetch(
        {
          '/employees/employees': people,
          '/teams/teams': [
            { id: '7', name: 'Support', employee_ids: ['8', '150', '999'], lead_ids: [] },
          ],
        },
        requests
      )
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const search = async (query: string, more: Record<string, unknown> = {}) =>
    callText(await connect(registerEmployeesTool), 'factorial_employees', {
      action: 'search',
      query,
      ...more,
    });

  it('gives a page of the people that match, and how many there are', async () => {
    const text = await search('person');
    expect(listedIds(text)).toHaveLength(100);
    expect(text).toContain('Found 100 employees matching "person" (Page 1 of 3 (300 total items)');
    // The 11 people with another name are found by their address, and come last
    expect(listedIds(await search('person', { limit: 10, page: 2 }))).toEqual(range(22, 31));
    expect(listedIds(await search('person', { limit: 11, page: 28 }))).toEqual(['9', '10', '11']);
    const after = await search('person', { page: 5 });
    expect(after).toContain('(300 total items)');
    expect(after).not.toContain('No employees');
    expect(after).toContain('This page is past the last one, so it is empty although there are');
  });

  it('finds people by name when an email is not text, and does not search by address then', async () => {
    const people = inventEmployees(3);
    Object.assign(people[1], { email: { address: 'x@example.test' } });
    vi.stubGlobal('fetch', standInFetch({ '/employees/employees': people }, []));
    clearCache();
    expect(listedIds(await search('Person 2'))).toEqual(['2']);
    expect(await search('object')).toContain('No employees found');
    const refused = await search('person3@example.test');
    expect(refused).toContain('The email of 1 of 3 employees is not text');
    expect(refused).toContain('Search by name instead.');
    Object.assign(people[1], { email: null });
    clearCache();
    expect(await search('person3@example.test')).not.toContain('is not text');
  });

  it('names a person without a full name by the first and the last one', async () => {
    expect(await search('ann three')).toMatch(/"name": ?"Ann Three"/);
    const people = inventEmployees(2).map(person => ({
      ...person,
      full_name: undefined,
      first_name: null,
      last_name: null,
      preferred_name: 'Person',
    }));
    vi.stubGlobal('fetch', standInFetch({ '/employees/employees': people }, []));
    clearCache();
    expect(await search('person')).toMatch(/No record of this list has: name\b/);
  });

  it('says who may not work here yet, also with only_active', async () => {
    vi.useFakeTimers({ now: new Date('2026-03-04T09:00:00Z'), toFake: ['Date'] });
    try {
      const people = inventEmployees(30);
      people[0].seniority_calculation_date = '2026-03-04';
      people[1].seniority_calculation_date = '2026-03-05';
      vi.stubGlobal('fetch', standInFetch({ '/employees/employees': people }, []));
      const list = async (only_active = true) => {
        clearCache();
        return callText(await connect(registerEmployeesTool), 'factorial_employees', {
          action: 'list',
          only_active,
          limit: 1,
        });
      };
      expect(await list()).toContain(
        'seniority counts from a day that has not come: 1 of the 30 found in all, employee 2.\n'
      );
      // Nobody who has left is still to come, and a date in another form stops no list
      people[1].terminated_on = '2026-03-03';
      expect(await list(false)).not.toContain('Perhaps not working here yet');
      Object.assign(people[1], { terminated_on: '2026-05-01', active: false });
      expect(await list(false)).not.toContain('Perhaps not working here yet');
      Object.assign(people[1], { terminated_on: null, active: true });
      (people[2] as Record<string, unknown>).seniority_calculation_date = 20200101;
      expect(await list()).toContain('found in all, employee 2.\n');
      for (const person of people) person.seniority_calculation_date = '2026-04-01';
      expect(await list()).toMatch(
        /: 30 of the 30 found in all, employee 1, 2, .*, 20 and others\./
      );
      for (const person of people) person.seniority_calculation_date = '2026-03-04';
      expect(await list()).not.toContain('Perhaps not working here yet');
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts first the person with that very name, then those whose name begins so', async () => {
    const [base] = inventEmployees(1);
    const people = [
      ['1', 'Susana Mar', null],
      ['2', 'Joan Anaya', null],
      ['3', 'Diana Sol', null],
      ['4', 'Berta Vidal', 'Ana'],
      ['5', 'Ana Puig', null],
      ['6', 'Anabel Diana', null],
    ].map(([id, full_name, preferred_name]) => {
      const [first_name, last_name] = full_name!.split(' ');
      return { ...base, id: id!, full_name, first_name, last_name, preferred_name, email: null };
    });
    vi.stubGlobal('fetch', standInFetch({ '/employees/employees': people }, []));
    clearCache();
    const order = async (query: string) => (await searchEmployees(query)).map(({ id }) => id);
    expect(await order('ana')).toEqual(['4', '5', '2', '6', '1', '3']);
    // 'Ana Puig' has one word whole and the other at the beginning, like 'Anabel Pu'
    people.unshift({ ...people[5], id: '7', full_name: 'Anabel Pu', last_name: 'Pu' });
    clearCache();
    expect(await order('ana pu')).toEqual(['7', '5']);
    // Every word counts: 'Diana Sol' has only one of them at the beginning
    expect(await order('ana di')).toEqual(['6', '3']);
  });

  it('puts first the people who have a word that begins like the query', async () => {
    // 'Joan Nadal' has "an" inside, 'Ana' and 'Ann' begin with it
    expect(listedIds(await search('an'))).toEqual(['1', '3', '8']);
    expect(listedIds(await search('na', { limit: 1 }))).toEqual(['8']);
  });

  it.each([
    ['garcia ana', '1'],
    ['GARCÍA', '1'],
    ['nita garcia', '1'],
    ['jose nunez', '2'],
    ['Núñez', '2'],
    ['three ann', '3'],
    ['  García,   Ana ', '1'],
    ['person300@example', '300'],
    ['ann person3@example.com', '3'],
    ['lukasz', '4'],
    ["o'brien sorensen", '4'],
    ['obrien', '4'],
    ['brien-sorensen', '4'],
    ['かく', '5'],
    ['@garcia-group', '5'],
    ['Андреи', '7'],
    ['Андрей', '8'],
    ['Артем Семенов', '9'],
    ['Семёнов', '9'],
    ['Γιώργος παπαδοπουλος', '10'],
    ['nguyen thi huong', '11'],
    ['Ann Three <person3@example.com>', '3'],
    ['(mailto:person3@example.com),', '3'],
    ['person3@example.com.', '3'],
  ])('finds one person by %s', async (query, id) => {
    expect(listedIds(await search(query))).toEqual([id]);
  });

  it('does not join the end of one name to the start of the next', async () => {
    expect(listedIds(await search('joan nadal'))).toEqual(['8']);
    expect(await search('joannadal')).toContain('No employees found');
  });

  it('shows the preferred name that somebody was found by', async () => {
    expect(await search('nita')).toContain('"preferred_name":"Nita"');
    expect(await search('person300@example')).not.toContain('preferred_name');
    expect(await search('', { action: 'list', limit: 1 })).not.toContain('preferred_name');
  });

  it('needs every word', async () => {
    expect(await search('ana nunez')).toBe('No employees found matching "ana nunez"');
  });

  it('does not find a person by the domain of their company', async () => {
    expect(listedIds(await search('garcia'))).toEqual(['1']);
    expect(await search('person5 garcia')).toContain('No employees found');
    expect(await search('person300 example')).toContain('No employees found');
  });

  it('names the filters that narrowed the search', async () => {
    const narrowed = await search('ana', { manager_id: 99, location_id: 2 });
    expect(narrowed).toBe(
      'No employees found matching "ana" with location_id 2 and manager_id 99. ' +
        'Without location_id 2 and manager_id 99 there may be somebody.'
    );
    expect(await search('person', { manager_id: 1, limit: 1 })).toContain(
      'Found 1 employees matching "person" with manager_id 1 ('
    );
  });

  it('says how many of all who were found are not active, not only of the page', async () => {
    const list = (more: Record<string, unknown>) => search('', { action: 'list', ...more });
    const one = 'Not active, such as somebody who has left: 1 of the 300 found in all.';
    // Person 1 is on the first page only, and counts on each
    expect(await list({ limit: 1 })).toContain(one);
    expect(await list({ limit: 1, page: 2 })).toContain(one);
    // Person 1 has no manager, so nobody of these is inactive
    const narrowed = await list({ manager_id: 1, limit: 1 });
    expect(narrowed).toContain('(299 total items)');
    expect(narrowed).not.toMatch(/not active|whether they are active/i);
  });

  it('counts who is called active after the last day among them', async () => {
    const people = inventEmployees(3);
    Object.assign(people[0], { active: true, terminated_on: '2020-01-01' });
    Object.assign(people[1], { active: true, terminated_on: '2999-01-01' });
    Object.assign(people[2], { active: false, terminated_on: '2020-01-01' });
    vi.stubGlobal('fetch', standInFetch({ '/employees/employees': people }));
    clearCache();
    const text = await search('', { action: 'list' });
    expect(text).toContain('Not active, such as somebody who has left: 2 of the 3 found in all.');
    // One without a word about it, but with a last day that has passed, has left
    delete people[0].active;
    clearCache();
    const unsaid = await search('', { action: 'list' });
    expect(unsaid).toContain('has left: 2 of the 3 found in all.');
    expect(unsaid).not.toContain('whether they are active');
    clearCache();
    const active = await search('', { action: 'list', only_active: true });
    expect(listedIds(active)).toEqual(['2']);
    expect(active).not.toMatch(/whether they are active|Not active/);
  });

  it('says of how many it is not known whether they are active', async () => {
    const people = inventEmployees(5);
    Object.assign(people[0], { active: false });
    Object.assign(people[1], { active: false });
    Object.assign(people[2], { active: null });
    delete people[3].active;
    vi.stubGlobal('fetch', standInFetch({ '/employees/employees': people }));
    clearCache();
    const text = await search('', { action: 'list', limit: 1 });
    expect(text).toContain('Not active, such as somebody who has left: 2 of the 5 found in all.');
    expect(text).toContain(
      'Factorial does not say of 2 of the 5 found in all whether they are active.'
    );
  });

  it('list takes an empty query as none', async () => {
    expect(await search('', { action: 'list', limit: 1 })).toContain('(300 total items)');
    expect(await search('')).toContain('query is required');
  });

  it('applies the team as well, and list takes a query too', async () => {
    expect(listedIds(await search('person', { team_id: 7 }))).toEqual(['150', '8']);
    expect(listedIds(await search('person', { action: 'list', team_id: 7 }))).toEqual(['150', '8']);
    const nobody = await search('ana', { team_id: 7 });
    expect(nobody).toContain('No employees found matching "ana" with team_id 7');
    expect(nobody).toContain('Note: 1 member of this team is not in the employee list');
  });

  it('says who is no longer active', async () => {
    expect(await search('garcia')).toContain('"active":false');
  });

  it.each(['a', '  a ', '´', '- , .', 'é'])('refuses "%s" before reading anybody', async query => {
    expect(await search(query)).toContain('at least 2 characters');
    expect(requests).toEqual([]);
  });
});

describe('factorial_employees create', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('sends every field, and names what the answer does not show', async () => {
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    const given = {
      first_name: 'Ana',
      last_name: 'Example',
      email: 'ana@example.com',
      birthday_on: '1990-01-02',
      gender: 'female',
      nationality: 'es',
      manager_id: 3,
      location_id: 4,
    };
    const stored = { ...given, manager_id: '3', location_id: '4' };
    let sent: unknown;
    let answer: object = { id: '9', ...stored };
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => {
      if (init.method === 'GET') return Promise.resolve(Response.json({ data: [] }));
      sent = JSON.parse(init.body as string);
      return Promise.resolve(Response.json(answer));
    });
    const create = async () =>
      callText(await connect(registerEmployeesTool), 'factorial_employees', {
        action: 'create',
        ...given,
      });
    expect(await create()).toMatch(/^Employee created:/);
    expect(sent).toEqual(stored);
    answer = { ...answer, email: 'other@example.com', manager_id: null };
    expect(await create()).toContain('does not show the value given for: email, manager_id.');
  });
});

describe('who joined between two days', () => {
  let people: ReturnType<typeof inventEmployees>;
  beforeEach(() => {
    clearCache();
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    people = inventEmployees(5);
    ['2026-01-01', '2026-03-31T10:00:00Z', '2026-04-01', null, '2025-12-31'].forEach(
      (date, i) => (people[i].seniority_calculation_date = date)
    );
    people[1].active = false;
    vi.stubGlobal('fetch', standInFetch({ '/employees/employees': people }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const list = async (args: Record<string, unknown>) =>
    callText(await connect(registerEmployeesTool), 'factorial_employees', {
      action: 'list',
      ...args,
    });

  it('shows them with the date, both days counted, and says who has no date', async () => {
    const text = await list({ joined_from: '2026-01-01', joined_to: '2026-03-31' });
    expect(listedIds(text)).toEqual(['1', '2']);
    expect(text).toContain('"seniority_calculation_date":"2026-03-31T10:00:00Z"');
    expect(text).toContain('with joined_from 2026-01-01 and joined_to 2026-03-31');
    expect(text).toContain('(seniority_calculation_date) for 1 of the people looked at');
    expect(text).toContain('Not active, such as somebody who has left: 1 of the 2');
  });

  it('takes one of the two days, and a search with none found', async () => {
    expect(listedIds(await list({ joined_from: '2026-04-01' }))).toEqual(['3']);
    const until = await list({ joined_to: '2025-12-31' });
    expect(listedIds(until)).toEqual(['5']);
    expect(until).toContain('"seniority_calculation_date":"2025-12-31"');
    const day = '2026-01-01';
    expect(listedIds(await list({ joined_from: day, joined_to: day }))).toEqual(['1']);
    const none = await list({ action: 'search', query: 'Person 4', joined_from: '2026-01-01' });
    expect(none).toContain('No employees found');
    expect(none).toContain('(seniority_calculation_date) for 1');
  });

  it('leaves a list without the two as it was', async () => {
    const text = await list({});
    expect(text).not.toContain('seniority_calculation_date');
    expect(text).not.toContain('seniority counts from');
  });

  it('refuses days the wrong way round, and a field that is gone', async () => {
    const wrong = await list({ joined_from: '2026-04-01', joined_to: '2026-03-01' });
    expect(wrong).toContain('joined_from 2026-04-01 is after joined_to 2026-03-01');
    expect(await list({ joined_from: '2026-02-30' })).toContain('This day does not exist');
    people.forEach(person => delete person.seniority_calculation_date);
    expect(await list({ joined_from: '2026-04-01' })).toContain(
      'without seniority_calculation_date'
    );
  });
});

describe('who left between two days', () => {
  let people: ReturnType<typeof inventEmployees>;
  beforeEach(() => {
    clearCache();
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    people = inventEmployees(6);
    ['2026-01-01', '2026-03-31T10:00:00Z', '2026-04-01', null, '2025-12-31', null].forEach(
      (date, i) => (people[i].terminated_on = date)
    );
    [0, 1, 4, 5].forEach(i => (people[i].active = false));
    vi.stubGlobal('fetch', standInFetch({ '/employees/employees': people }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const list = async (args: Record<string, unknown>) =>
    callText(await connect(registerEmployeesTool), 'factorial_employees', {
      action: 'list',
      ...args,
    });

  it('shows them, both days counted, and says who is gone without a last day', async () => {
    const text = await list({ left_from: '2026-01-01', left_to: '2026-03-31' });
    expect(listedIds(text)).toEqual(['1', '2']);
    expect(text).toContain('with left_from 2026-01-01 and left_to 2026-03-31');
    expect(text).toContain(
      'no last day (terminated_on) that can be read for 1 of the people looked at'
    );
    expect(listedIds(await list({ left_from: '2026-04-01' }))).toEqual(['3']);
    expect(listedIds(await list({ left_to: '2025-12-31' }))).toEqual(['5']);
    expect(await list({})).not.toContain('no last day');
    const one = await list({ action: 'search', query: 'Person 3', left_from: '2026-01-01' });
    expect(listedIds(one)).toEqual(['3']);
    expect(one).not.toContain('no last day');
  });

  it('does not compare a last day or a first one that is no date', async () => {
    // As text, both come before any day of this century
    people[2].terminated_on = '01/02/2027';
    people[2].seniority_calculation_date = '01/02/2020';
    const left = await list({ left_to: '2025-12-31' });
    expect(listedIds(left)).toEqual(['5']);
    expect(left).toContain('that can be read for 2 of the people looked at');
    expect(listedIds(await list({ joined_to: '2025-12-31' }))).not.toContain('3');
  });

  it('refuses days the wrong way round, and a field that is gone', async () => {
    expect(await list({ left_from: '2026-04-01', left_to: '2026-03-01' })).toContain(
      'left_from 2026-04-01 is after left_to 2026-03-01. Nothing was read.'
    );
    expect(await list({ left_to: '2026-02-30' })).toContain('This day does not exist');
    people.forEach(person => delete person.terminated_on);
    expect(await list({ left_from: '2026-04-01' })).toContain('without terminated_on');
  });
});

describe('whose birthday is in a month', () => {
  let people: ReturnType<typeof inventEmployees>;
  beforeEach(() => {
    clearCache();
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    people = inventEmployees(6);
    ['1990-03-20', '1985-03-02', '1991-12-03', null, '1990-13-03', '1970-03-31'].forEach(
      (date, i) => (people[i].birthday_on = date)
    );
    people[5].active = false;
    vi.stubGlobal('fetch', standInFetch({ '/employees/employees': people }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const list = async (args: Record<string, unknown>) =>
    callText(await connect(registerEmployeesTool), 'factorial_employees', {
      action: 'list',
      ...args,
    });

  it('shows them by day, without the year, and says of how many it is not known', async () => {
    const text = await list({ birthday_month: 3 });
    expect(text.match(/"birthday":"[^"]*"/g)).toEqual([
      '"birthday":"03-02"',
      '"birthday":"03-20"',
      '"birthday":"03-31"',
    ]);
    expect(listedIds(text)).toEqual(['2', '1', '6']);
    expect(text).not.toMatch(/19[789]\d/);
    expect(text).toContain('with birthday_month 3 (');
    expect(text).toContain(
      'Factorial gives no birthday that can be read for 2 of the people looked at'
    );
    expect(text).toContain('Not active, such as somebody who has left: 1 of the 3');
    expect(listedIds(await list({ birthday_month: 12 }))).toEqual(['3']);
    people[2].birthday_on = '1991-10-03';
    clearCache();
    expect(listedIds(await list({ birthday_month: 10 }))).toEqual(['3']);
    for (const unread of ['03/04/1990', '1990-00-03']) {
      people[4].birthday_on = unread;
      clearCache();
      expect(await list({ birthday_month: 3 })).toContain('for 2 of the people looked at');
    }
  });

  it('counts only the people of the other filters, and keeps the order of a search', async () => {
    people[3].manager_id = people[0].manager_id = people[1].manager_id = '9';
    const text = await list({ birthday_month: 3, manager_id: 9 });
    expect(listedIds(text)).toEqual(['2', '1']);
    expect(text).toContain('no birthday that can be read for 1 of');
    people[0].full_name = 'Ana Ruiz';
    people[1].full_name = 'Mariana Lopez';
    clearCache();
    const found = await list({ action: 'search', query: 'ana', birthday_month: 3 });
    expect(listedIds(found)).toEqual(['1', '2']);
  });

  it('refuses a month that does not exist, and a field that is gone', async () => {
    for (const birthday_month of [0, 13, 3.5]) {
      expect(await list({ birthday_month })).not.toContain('Found');
    }
    expect(await list({})).not.toContain('birthday');
    people.forEach(person => delete person.birthday_on);
    clearCache();
    expect(await list({ birthday_month: 3 })).toContain('without birthday_on');
  });
});

describe('only who is active', () => {
  let people: ReturnType<typeof inventEmployees>;
  beforeEach(() => {
    clearCache();
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    people = inventEmployees(5);
    people[1].active = false;
    people[2].active = null as never;
    people.forEach((one, i) => (one.seniority_calculation_date = i % 2 ? null : '2026-01-01'));
    vi.stubGlobal('fetch', standInFetch({ '/employees/employees': people }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const list = async (args: Record<string, unknown>) =>
    callText(await connect(registerEmployeesTool), 'factorial_employees', {
      action: 'list',
      ...args,
    });

  it('leaves out the others and says of how many it is not known', async () => {
    const text = await list({ only_active: true });
    expect(listedIds(text)).toEqual(['1', '4', '5']);
    expect(text).toContain('with only_active true (');
    expect(text).toContain('3 total items');
    expect(text).toContain('does not say of 1 of the people looked at whether they are active');
    expect(text).not.toContain('Not active, such as');
    const all = await list({ only_active: false });
    expect(listedIds(all)).toHaveLength(5);
    expect(all).not.toContain('only_active');
    expect(all).toContain('Not active, such as somebody who has left: 1 of the 5');
    expect(all).toContain('does not say of 1 of the 5 found in all');
  });

  it('leaves out who is called active after the last day, and keeps who has yet to leave', async () => {
    people[0].terminated_on = '2020-01-01';
    people[4].terminated_on = '2999-01-01';
    expect(listedIds(await list({ only_active: true }))).toEqual(['4', '5']);
  });

  it('counts the remarks of the other filters among them, and works in a search', async () => {
    const joined = await list({ only_active: true, joined_from: '2000-01-01' });
    expect(joined).toContain('(seniority_calculation_date) for 1 of the people');
    const found = await list({ action: 'search', query: 'person', only_active: true });
    expect(listedIds(found)).toEqual(['1', '4', '5']);
  });
});
