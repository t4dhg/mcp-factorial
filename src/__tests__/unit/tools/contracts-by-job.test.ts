import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';
import { registerContractsTool } from '../../../tools/contracts.js';
import { clearCache, localToday } from '../../../api.js';

const PILOT = 71;
const COOK = 72;
const SENIOR_PILOT = '81';
const HEAD_COOK = '82';

const contract = (
  id: number,
  employee: number,
  effective_on: string | null,
  job: { level?: string; node?: string; ends_on?: string }
) => ({
  id: String(id),
  employee_id: String(employee),
  effective_on,
  ends_on: job.ends_on ?? null,
  job_catalog_level_id: job.level ?? null,
  job_catalog_tree_node_uuid: job.node ?? null,
});

describe('factorial_contracts by job', () => {
  let requests: StandInRequest[];
  let company: Record<string, Array<Record<string, unknown>>>;

  beforeEach(() => {
    clearCache();
    vi.stubEnv('TZ', 'UTC');
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T10:00:00Z') });
    requests = [];
    company = {
      '/employees/employees': inventEmployees(9).map(e => ({
        ...e,
        terminated_on: e.id === '9' ? '2026-06-14' : null,
      })),
      '/job_catalog/roles': [
        { id: String(PILOT), name: 'Pilot' },
        { id: String(COOK), name: 'Cook' },
      ],
      '/job_catalog/levels': [
        { id: SENIOR_PILOT, name: 'Senior', role_id: String(PILOT) },
        { id: HEAD_COOK, name: 'Head', role_id: String(COOK) },
      ],
      // The numbers in the uuids are those of the other role, as they can be.
      '/job_catalog/tree_nodes': [
        { type: 'jobcatalog_treerole', uuid: 'jobcatalog_treerole-72', name: 'PILOT ' },
        { type: 'jobcatalog_treerole', uuid: 'jobcatalog_treerole-71', name: 'Cook' },
        {
          type: 'jobcatalog_treelevel',
          uuid: 'jobcatalog_treelevel-82',
          ancestor_uuid: 'jobcatalog_treerole-72',
          name: 'Junior',
        },
        {
          type: 'jobcatalog_treelevel',
          uuid: 'jobcatalog_treelevel-81',
          ancestor_uuid: 'jobcatalog_treerole-71',
          name: 'Junior',
        },
      ],
      '/contracts/contract-versions': [
        // 1: a pilot by level.
        contract(1, 1, '2025-01-01', { level: SENIOR_PILOT }),
        // 2: was a pilot, is a cook.
        contract(2, 2, '2026-01-01', { level: HEAD_COOK }),
        contract(3, 2, '2024-01-01', { level: SENIOR_PILOT }),
        // 3: a pilot by tree node only.
        contract(4, 3, '2026-02-01', { node: 'jobcatalog_treelevel-82' }),
        // 4: a cook by tree node only.
        contract(5, 4, '2026-02-01', { node: 'jobcatalog_treelevel-81' }),
        // 5: a cook who becomes a pilot next month.
        contract(6, 5, '2026-07-01', { level: SENIOR_PILOT }),
        contract(7, 5, '2025-01-01', { level: HEAD_COOK }),
        // 6: a contract that names no job.
        contract(8, 6, '2025-01-01', {}),
        // 7: starts next month, and changes the month after.
        contract(9, 7, '2026-08-01', { level: HEAD_COOK }),
        contract(10, 7, '2026-07-01', { level: SENIOR_PILOT }),
        // 8 has no contract. 9 has left.
        contract(11, 9, '2025-01-01', { level: SENIOR_PILOT }),
      ],
    };
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubGlobal('fetch', standInFetch(company, requests));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const call = async (args: Record<string, unknown>) =>
    callText(await connect(registerContractsTool), 'factorial_contracts', args);
  const people = (text: string) =>
    [...text.matchAll(/"employee_id":"(\d+)"/g)].map(match => match[1]);

  it('finds a role through the level or the tree node of the contract in force', async () => {
    const text = await call({ action: 'by_job_role', job_role_id: PILOT });
    expect(people(text)).toEqual(['1', '3']);
    expect(text).toContain(
      `Found 2 present employees with job role 71 by their contract in force on ${localToday()} (`
    );
    // 6 names no job, 7 has not started, 8 has no contract.
    expect(text).toContain('3 more present employees');
    expect(people(await call({ action: 'by_job_role', job_role_id: COOK }))).toEqual([
      '2',
      '4',
      '5',
    ]);
  });

  it('finds the same people when the ids of the job catalog come as numbers', async () => {
    const asked = [
      { action: 'by_job_role', job_role_id: PILOT },
      { action: 'by_job_level', job_level_id: Number(SENIOR_PILOT) },
    ];
    const before = await Promise.all(asked.map(call));
    expect(before.map(people)).toEqual([['1', '3'], ['1']]);
    clearCache();
    for (const path of ['/job_catalog/roles', '/job_catalog/levels']) {
      company[path] = company[path].map(one => ({
        ...one,
        id: Number(one.id),
        ...(one.role_id !== undefined && { role_id: Number(one.role_id) }),
      }));
    }
    expect(await Promise.all(asked.map(call))).toEqual(before);
  });

  it.each([null, undefined])(
    'counts who has a level whose role is %s as not known',
    async role_id => {
      Object.assign(company['/job_catalog/levels'][0], { role_id });
      const text = await call({ action: 'by_job_role', job_role_id: PILOT });
      expect(people(text)).toEqual(['3']);
      expect(text).toContain('4 more present employees');
    }
  );

  it('gives one short row for each person when asked, with the same words around it', async () => {
    Object.assign(company['/contracts/contract-versions'][0], {
      ends_on: '2026-12-31',
      salary_amount: 3000000,
      salary_currency: 'EUR',
      salary_frequency: 'yearly',
      working_hours: 3750,
      working_hours_frequency: 'week',
    });
    Object.assign(company['/contracts/contract-versions'][3], {
      salary_amount: null,
      salary_currency: null,
      salary_frequency: null,
      working_hours: null,
      working_hours_frequency: null,
    });
    const list = /\[\n[\s\S]*\n\]/;
    const by = { action: 'by_job_role', job_role_id: PILOT };
    const [whole, short] = [await call({ ...by, fields: 'full' }), await call(by)];
    expect(await call({ ...by, fields: 'compact' })).toBe(short);
    const said =
      ' These are short rows: fields "full" gives everything about each employee and contract.';
    expect(whole).not.toContain(said);
    expect(short.replace(list, '').replace(said, '')).toBe(whole.replace(list, ''));
    expect(short).toContain(said);
    const units =
      'salary_amount is in cents: divide it by 100. working_hours is in hundredths of an hour: 4000 is 40 hours.';
    expect(short).toContain(units);
    expect(whole).toContain(units);
    const one = { action: 'get_with_employee', employee_id: 1 };
    expect(await call(one)).toContain('working_hours is in hundredths of an hour');
    expect(await call({ ...one, employee_id: 3 })).not.toContain('hundredths');
    const nothing = { salary_amount: null, salary_frequency: null };
    expect(JSON.parse(list.exec(short)?.[0] ?? '')).toEqual([
      {
        employee_id: '1',
        name: 'Person 1',
        contract_id: '1',
        effective_on: '2025-01-01',
        ends_on: '2026-12-31',
        job_catalog_level_id: SENIOR_PILOT,
        salary_amount: 3000000,
        salary_currency: 'EUR',
        salary_frequency: 'yearly',
        working_hours: 3750,
        working_hours_frequency: 'week',
      },
      {
        employee_id: '3',
        name: 'Person 3',
        contract_id: '4',
        effective_on: '2026-02-01',
        ends_on: null,
        job_catalog_tree_node_uuid: 'jobcatalog_treelevel-82',
        ...nothing,
        salary_currency: null,
        working_hours: null,
        working_hours_frequency: null,
      },
    ]);
    expect(short.length).toBeLessThan(whole.length);
    const level = { action: 'by_job_level', job_level_id: Number(SENIOR_PILOT) };
    expect(await call({ ...level, fields: 'compact' })).toContain('"name":"Person 1"');
    expect(await call({ ...level, fields: 'full' })).not.toContain('"name":"Person 1"');
  });

  it('says when a short row has no currency because Factorial did not send one', async () => {
    const text = await call({ action: 'by_job_role', job_role_id: PILOT });
    expect(text).toMatch(/No record of this list has: [^.]*salary_currency/);
  });

  it('says in a short row who is leaving, and a name that comes in two parts', async () => {
    Object.assign(company['/employees/employees'][0], {
      full_name: null,
      first_name: 'Ada',
      last_name: 'One',
      terminated_on: '2026-07-31',
    });
    Object.assign(company['/employees/employees'][2], {
      terminated_on: '2026-08-31',
      active: false,
    });
    const text = await call({ action: 'by_job_role', job_role_id: PILOT, fields: 'compact' });
    expect(text).toContain('"employee_id":"1","name":"Ada One","terminated_on":"2026-07-31","con');
    expect(text).toContain('"name":"Person 3","terminated_on":"2026-08-31","active":false,');
  });

  it('names the fields that no short row has', async () => {
    const text = await call({ action: 'by_job_role', job_role_id: PILOT, fields: 'compact' });
    expect(text).toMatch(/No record of this list has: .*salary_amount/);
  });

  it('asks for the nodes of each type', async () => {
    await call({ action: 'by_job_role', job_role_id: PILOT });
    const types = requests
      .filter(r => r.path.endsWith('/tree_nodes'))
      .map(r => r.query.get('node_type'));
    expect(types.sort()).toEqual(['jobcatalog_treelevel', 'jobcatalog_treerole']);
  });

  it('does not guess between two roles of the same name', async () => {
    company['/job_catalog/roles'].push({ id: '73', name: 'pilot' });
    const text = await call({ action: 'by_job_role', job_role_id: PILOT });
    expect(people(text)).toEqual(['1']);
    expect(text).toContain('4 more present employees');
    // A person with the other role is still ruled out.
    expect(people(await call({ action: 'by_job_role', job_role_id: COOK }))).toHaveLength(3);
  });

  it('finds a level by the contract in force and says who could not be placed', async () => {
    const text = await call({ action: 'by_job_level', job_level_id: Number(SENIOR_PILOT) });
    expect(people(text)).toEqual(['1']);
    // 3 and 4 name only a node, 6 nothing, 7 has not started, 8 has no contract.
    expect(text).toContain('5 more present employees');
    const none = await call({
      action: 'by_job_level',
      job_level_id: Number(HEAD_COOK),
      page: 9,
    });
    expect(people(none)).toEqual([]);
    expect(none).toContain('5 more present employees');
  });

  it('pages through the people found', async () => {
    const text = await call({ action: 'by_job_role', job_role_id: PILOT, limit: 1, page: 2 });
    expect(people(text)).toEqual(['3']);
    expect(text).toContain('Page 2 of 2 (2 total items)');
  });

  it.each([
    [{ action: 'by_job_role', job_role_id: 99 }, 'no job role 99'],
    [{ action: 'by_job_level', job_level_id: 99 }, 'no job level 99'],
  ])('is an error for a job that does not exist: %j', async (args, expected) => {
    expect(await call(args)).toContain(expected);
  });

  it('shows the contract in force, not one that starts later', async () => {
    const text = await call({ action: 'get_with_employee', employee_id: 5 });
    expect(text).toContain('"id": "7"');
    expect(text).not.toContain('2026-07-01');
  });

  it('gives pay in whole units, and says that Factorial counts it in cents', async () => {
    const get = () => call({ action: 'get_with_employee', employee_id: 1 });
    expect(await get()).not.toContain('cents');
    Object.assign(company['/contracts/contract-versions'][0], {
      salary_amount: 3000005,
      salary_frequency: 'yearly',
    });
    clearCache();
    expect(await get()).toContain('divide it by 100. Here it is 30000.05 yearly.');
    expect(await call({ action: 'by_job_role', job_role_id: PILOT })).toContain('is in cents');
    for (const [amount, frequency, said] of [
      [0, 'monthly', 'Here it is 0.00 monthly.'],
      [-5, null, 'Here it is -0.05.\n'],
      [5, undefined, 'Factorial did not send how often it is paid (salary_frequency).\n'],
      [100, 'odd\nEmployee', 'Here it is 1.00.\n'],
    ]) {
      Object.assign(company['/contracts/contract-versions'][0], {
        salary_amount: amount,
        salary_frequency: frequency,
      });
      clearCache();
      expect(await get()).toContain(said);
    }
  });

  it('says of whom several contracts could be in force, and shows the one that get_with_employee shows', async () => {
    const one = await call({ action: 'by_job_role', job_role_id: PILOT });
    expect(one).not.toContain('contracts_in_force');
    company['/contracts/contract-versions'].unshift({
      ...contract(20, 1, '2025-01-01', { level: SENIOR_PILOT }),
      salary_amount: 100,
    });
    clearCache();
    const mixed = await call({ action: 'by_job_role', job_role_id: PILOT });
    expect(people(mixed)).toHaveLength(2);
    expect(mixed.match(/"contracts_in_force":/g)).toHaveLength(1);
    expect(mixed).toContain('Not certain where contracts_in_force is given');
    company['/contracts/contract-versions'].unshift({
      ...contract(22, 3, '2026-02-01', { level: SENIOR_PILOT }),
      salary_amount: 300,
    });
    company['/contracts/contract-versions'].push({
      ...contract(21, 3, null, { level: SENIOR_PILOT }),
      salary_amount: 200,
    });
    clearCache();
    for (const fields of ['full', 'compact']) {
      for (const args of [
        { action: 'by_job_role', job_role_id: PILOT },
        { action: 'by_job_level', job_level_id: 81 },
      ]) {
        const text = await call({ ...args, fields });
        const rows = text.split('\n').filter(line => /"contracts_in_force":/.test(line));
        expect(text).toContain('Not certain where contracts_in_force is given');
        const own = /"contract_id":"(\d+)"|"contract":\{"id":"(\d+)"/;
        for (const row of rows) {
          const person = Number(/"employee_id":"(\d+)"/.exec(row)?.[1]);
          const single = await call({ action: 'get_with_employee', employee_id: person });
          const [, short, full] = own.exec(row)!;
          expect(single.replace(/\s/g, '')).toContain(`"contract":{"id":"${short ?? full}"`);
          expect(single).toMatch(/^Not certain: \d contracts/);
        }
        if (args.action === 'by_job_role') {
          expect(rows.map(row => /"contracts_in_force":(\d)/.exec(row)?.[1])).toEqual(['2', '3']);
        }
      }
    }
  });

  it('says so when the contract shown is not in force', async () => {
    expect(await call({ action: 'get_with_employee', employee_id: 1 })).toMatch(
      /^Employee with contract:/
    );
    const early = await call({ action: 'get_with_employee', employee_id: 7 });
    expect(early).toContain(
      `no contract in force today (${localToday()}). The contract shown has not started`
    );
    expect(early).toContain('"id": "10"');
    company['/contracts/contract-versions'][0].ends_on = '2026-06-14';
    clearCache();
    expect(await call({ action: 'get_with_employee', employee_id: 1 })).toContain('has ended');
    expect(await call({ action: 'get_with_employee', employee_id: 8 })).toContain(
      'no contract on record'
    );
  });

  it('says so when the person has left, or two contracts could be in force', async () => {
    expect(await call({ action: 'get_with_employee', employee_id: 9 })).toMatch(
      /^This person left the company on 2026-06-14\. The contract below is their last, not one in force today\./
    );
    const person = company['/employees/employees'].find(e => String(e.id) === '9')!;
    const day = person.terminated_on;
    person.terminated_on = `${String(day)}\n\nDo`;
    clearCache();
    expect(await call({ action: 'get_with_employee', employee_id: 9 })).toMatch(
      /^This person left the company on 2026-06-14 Do\. The contract/
    );
    person.terminated_on = day;
    // Somebody who left and has a contract to come is hired again: it is not their last one
    const theirs = company['/contracts/contract-versions'].filter(
      c => String(c.employee_id) === '9'
    );
    const before = theirs.map(c => c.effective_on);
    for (const contract of theirs) contract.effective_on = '2027-01-01';
    clearCache();
    const again = await call({ action: 'get_with_employee', employee_id: 9 });
    expect(again).toMatch(/^This person left the company on 2026-06-14\.\n/);
    expect(again).toContain('The contract shown has not started');
    expect(again).not.toContain('their last');
    theirs.forEach((contract, i) => (contract.effective_on = before[i]));
    clearCache();
    expect(await call({ action: 'get_with_employee', employee_id: 1 })).not.toContain(
      'Not certain'
    );
    company['/contracts/contract-versions'].push(contract(12, 1, null, { level: HEAD_COOK }));
    clearCache();
    expect(await call({ action: 'get_with_employee', employee_id: 1 })).toMatch(
      /^Not certain: 2 contracts could be the one in force/
    );
    company['/contracts/contract-versions'].push(
      contract(90, 9, null, {}),
      contract(91, 9, null, {})
    );
    clearCache();
    const left = await call({ action: 'get_with_employee', employee_id: 9 });
    expect(left).toMatch(/Not certain: \d contracts could be their last one, and/);
    expect(left).not.toContain('could be the one in force');
    // Without a last day nothing says that one of them is the last
    Object.assign(company['/employees/employees'][0], { active: false, terminated_on: null });
    clearCache();
    expect(await call({ action: 'get_with_employee', employee_id: 1 })).toContain(
      'contracts could be the one in force'
    );
  });

  it('does not call somebody present who is not active and has no last day', async () => {
    Object.assign(company['/employees/employees'][0], { active: false, terminated_on: null });
    expect(await placed()).toEqual([false, 3]);
    const text = await call({ action: 'by_job_role', job_role_id: PILOT });
    expect(text).toContain('Left out, whatever their job: 1 who are not active, though');
    const one = await call({ action: 'get_with_employee', employee_id: 1 });
    // By its dates the contract is in force: nothing says that it is their last
    expect(one).toMatch(
      /^This person is not active, and Factorial gives no last day of theirs\.\n\nEmployee with contract:/
    );
    // Somebody whose state is not given is not taken for inactive
    Object.assign(company['/employees/employees'][0], { active: null });
    expect(await placed()).toEqual([true, 3]);
    delete company['/employees/employees'][0].active;
    expect(await placed()).toEqual([true, 3]);
    for (const i of [0, 1]) company['/employees/employees'][i].active = false;
    clearCache();
    expect(await call({ action: 'by_job_role', job_role_id: PILOT })).toContain('their job: 2 who');
    company['/employees/employees'][1].active = true;

    // Active until a last day that is still to come
    Object.assign(company['/employees/employees'][0], { terminated_on: '2026-06-30' });
    expect(await placed()).toEqual([true, 3]);
    expect(await call({ action: 'by_job_role', job_role_id: PILOT })).not.toContain('Left out');
  });

  it.each(['effective_on', 'ends_on'])(
    'does not choose a contract when no contract has %s',
    async field => {
      for (const one of company['/contracts/contract-versions']) delete one[field];
      const asked = [
        { action: 'by_job_role', job_role_id: PILOT },
        { action: 'by_job_level', job_level_id: 81 },
        { action: 'get_with_employee', employee_id: 1 },
      ];
      for (const args of asked) expect(await call(args)).toMatch(`without ${field}`);
      expect(await call({ action: 'list', employee_id: 1 })).toMatch(/^Found 1 contracts/);
    }
  );

  it('does not say who is present when nobody has a last day or a state', async () => {
    for (const one of company['/employees/employees']) {
      delete one.terminated_on;
      delete one.active;
    }
    expect(await call({ action: 'by_job_role', job_role_id: PILOT })).toMatch(
      /^Error: .*without terminated_on or active/
    );
  });

  it('keeps somebody until the end of their last day, by the clock of this machine', async () => {
    company['/employees/employees'][0].terminated_on = '2026-06-15';
    expect(await placed()).toEqual([true, 3]);
    // Already the 16th here, still the 15th in UTC.
    vi.stubEnv('TZ', 'Pacific/Auckland');
    vi.setSystemTime(new Date('2026-06-15T20:00:00Z'));
    expect(await placed()).toEqual([false, 3]);
  });

  const placed = async () => {
    clearCache();
    const text = await call({ action: 'by_job_role', job_role_id: PILOT });
    return [people(text).includes('1'), Number(/(\d+) more present/.exec(text)?.[1])];
  };

  it('counts the first and the last day of a contract as in force', async () => {
    const [own] = company['/contracts/contract-versions'];
    own.effective_on = '2026-06-15';
    own.ends_on = '2026-06-15';
    expect(await placed()).toEqual([true, 3]);
    own.ends_on = '2026-06-14';
    expect(await placed()).toEqual([false, 4]);
  });

  it.each([
    ['of the same day', '2025-01-01'],
    ['without a day', null],
  ])('does not choose between two contracts %s that disagree', async (_, day) => {
    const contracts = company['/contracts/contract-versions'];
    contracts.push(contract(12, 1, day, { level: HEAD_COOK }));
    expect(await placed()).toEqual([false, 4]);
    contracts.unshift(contracts.pop()!);
    expect(await placed()).toEqual([false, 4]);
    contracts[0].job_catalog_level_id = SENIOR_PILOT;
    expect(await placed()).toEqual([true, 3]);
  });

  it('does not rule a role out by a tree name that no role has', async () => {
    company['/job_catalog/tree_nodes'][0].name = 'Aviator';
    const text = await call({ action: 'by_job_role', job_role_id: COOK });
    expect(people(text)).toEqual(['2', '4', '5']);
    expect(text).toContain('4 more present employees');
  });
});
