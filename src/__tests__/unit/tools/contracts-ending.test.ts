import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  callText,
  connect,
  inventEmployees,
  listedIds,
  standInFetch,
} from '../../helpers/stand-in.js';
import { registerContractsTool } from '../../../tools/contracts.js';
import { clearCache } from '../../../api.js';

const contract = (id: number, employee: number, effective_on: string, ends_on: string | null) => ({
  id: String(id),
  employee_id: String(employee),
  job_title: 'Pilot',
  effective_on,
  ends_on,
  salary_amount: 123456,
});

describe('contracts that end between two days', () => {
  let company: Record<string, Array<Record<string, unknown>>>;
  let read: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    clearCache();
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    company = {
      '/employees/employees': inventEmployees(5),
      '/contracts/contract-versions': [
        contract(1, 1, '2025-01-01', '2026-03-31'),
        contract(2, 2, '2025-01-01', '2026-01-01'),
        contract(3, 3, '2025-01-01', null),
        contract(4, 4, '2025-01-01', '2026-04-01'),
        contract(5, 2, '2027-01-01', null),
        contract(6, 2, '2026-01-02', null),
        contract(7, 1, '2024-01-01', '2024-12-31'),
      ],
    };
    read = vi.fn(standInFetch(company));
    vi.stubGlobal('fetch', read);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const list = async (args: Record<string, unknown>) =>
    callText(await connect(registerContractsTool), 'factorial_contracts', {
      action: 'list',
      ...args,
    });
  const quarter = { ends_from: '2026-01-01', ends_to: '2026-03-31' };

  it('gives them with their names, the first to end first, both days counted', async () => {
    Object.assign(company['/employees/employees'][0], {
      active: false,
      terminated_on: '2026-03-31',
    });
    const text = await list(quarter);
    expect(listedIds(text)).toEqual(['2', '1']);
    expect(text).toContain('contracts with ends_from 2026-01-01 and ends_to 2026-03-31 (');
    const [followed, last] = JSON.parse(text.slice(text.indexOf('\n\n['))) as unknown[];
    expect(followed).toEqual({
      id: '2',
      employee_id: '2',
      employee_name: 'Person 2',
      job_title: 'Pilot',
      effective_on: '2025-01-01',
      ends_on: '2026-01-01',
      followed_by: { id: '6', effective_on: '2026-01-02', ends_on: null },
    });
    expect(last).toEqual({
      id: '1',
      employee_id: '1',
      employee_name: 'Person 1',
      active: false,
      terminated_on: '2026-03-31',
      job_title: 'Pilot',
      effective_on: '2025-01-01',
      ends_on: '2026-03-31',
    });
  });

  it.each([
    ['starts later than the day after', contract(9, 1, '2026-04-02', null), false],
    ['starts on the day after', contract(9, 1, '2026-04-01T00:00:00Z', null), true],
    ['ended before', contract(9, 1, '2025-06-01', '2025-07-01'), false],
    ['ends on the same day', contract(9, 1, '2026-01-01', '2026-03-31'), false],
    ['ends later', contract(9, 1, '2025-01-01', '2026-04-01'), true],
    ['says no day', { ...contract(9, 1, '', null), effective_on: null }, true],
    ['is of another person', contract(9, 4, '2026-04-01', null), false],
  ])(
    'says that another contract follows only when it runs on: one that %s',
    async (_, other, is) => {
      company['/contracts/contract-versions'] = [
        contract(1, 1, '2025-01-01', '2026-03-31T00:00:00Z'),
        other,
      ];
      const text = await list({ ...quarter, employee_id: 1 });
      expect(listedIds(text)[0]).toBe('1');
      expect(text.includes('"followed_by":{"id":"9"')).toBe(is);
    }
  );

  it.each<[string, Array<[number, string | null, string | null]>, Record<number, string>]>([
    [
      'an old version without an end is not what follows',
      [
        [1, '2023-01-01', null],
        [2, '2025-01-01', '2026-03-31'],
      ],
      { 2: '' },
    ],
    [
      'the last to take effect replaces and follows',
      [
        [1, '2023-01-01', '2026-01-31'],
        [2, '2024-01-01', '2028-01-31'],
        [3, '2025-01-01T00:00:00Z', '2027-01-31T00:00:00Z'],
      ],
      { 1: '"replaced_by":{"id":"3"},"followed_by":{"id":"3"}' },
    ],
    [
      'an end that was moved earlier',
      [
        [1, '2025-01-01', '2026-03-31'],
        [2, '2025-06-01', '2026-02-28'],
      ],
      { 1: '"replaced_by":{"id":"2"}', 2: '' },
    ],
    [
      'one that gives no day it took effect can be the one in force',
      [
        [1, '2025-01-01', '2026-03-31'],
        [2, null, null],
      ],
      { 1: '"followed_by":{"id":"2"}' },
    ],
    [
      'one that gives a day goes before one that gives none',
      [
        [1, '2025-01-01', '2026-03-31'],
        [2, '2026-04-01', null],
        [3, null, null],
      ],
      { 1: '"followed_by":{"id":"2"}' },
    ],
    [
      'one from the last day itself, with times in the days',
      [
        [1, '2025-01-01T00:00:00Z', '2026-03-31T00:00:00Z'],
        [2, '2026-03-31T00:00:00Z', '2026-04-30T00:00:00Z'],
      ],
      { 1: '"replaced_by":{"id":"2"},"followed_by":{"id":"2"}' },
    ],
    [
      'of two from the same day, the one without an end',
      [
        [1, '2025-01-01', '2026-03-31'],
        [2, '2025-06-01', null],
        [3, '2025-06-01', '2026-02-01'],
      ],
      { 1: '"replaced_by":{"id":"2"},"followed_by":{"id":"2"}' },
    ],
    [
      'one from the same day does not replace it',
      [
        [1, '2025-01-01T00:00:00Z', '2026-03-31'],
        [2, '2025-01-01', '2026-03-31'],
      ],
      { 1: '', 2: '' },
    ],
  ])('says what took the place of a contract: %s', async (_, versions, said) => {
    company['/contracts/contract-versions'] = versions.map(([id, from, to]) => ({
      ...contract(id, 1, '', to),
      effective_on: from,
    }));
    const text = await list({ ...quarter, employee_id: 1 });
    for (const [id, words] of Object.entries(said)) {
      const row = text.split('\n').find(line => line.includes(`{"id":"${id}"`)) ?? '';
      const others = [...row.matchAll(/"(?:replaced|followed)_by":\{"id":"\d+"/g)];
      expect(others.map(([other]) => `${other}}`).join(',')).toBe(words);
      // The day to go by is the last day of that one
      for (const [, other, ends] of row.matchAll(/_by":\{"id":"(\d+)"[^}]*"ends_on":([^}]*)\}/g)) {
        const end = versions.find(([one]) => String(one) === other)?.[2];
        expect(ends).toBe(JSON.stringify(end?.slice(0, 10) ?? null));
      }
      expect(row.match(/_by":\{[^}]*"ends_on"/g) ?? []).toHaveLength(others.length);
    }
  });

  it('takes one of the days, one person and pages', async () => {
    expect(listedIds(await list({ ends_from: '2026-04-01' }))).toEqual(['4']);
    expect(listedIds(await list({ ends_to: '2024-12-31' }))).toEqual(['7']);
    expect(listedIds(await list({ ends_from: '2024-01-01', employee_id: 1 }))).toEqual(['7', '1']);
    const second = await list({ ends_from: '2024-01-01', limit: 1, page: 2 });
    expect(listedIds(second)).toEqual(['2']);
    expect(second).toContain('4 total');
  });

  it.each([
    ['cannot be read', () => Promise.resolve(new Response('{}', { status: 403 }))],
    ['do not come', () => new Promise<Response>(() => undefined)],
  ])('gives them without names when the employees %s', async (_, employees) => {
    vi.useFakeTimers();
    const answer = read.getMockImplementation() as typeof fetch;
    read.mockImplementation((url: string, init?: RequestInit) =>
      url.includes('/employees/employees') ? employees() : answer(url, init)
    );
    const pending = list(quarter);
    await vi.advanceTimersByTimeAsync(5_001);
    const text = await pending;
    vi.useRealTimers();
    expect(listedIds(text)).toEqual(['2', '1']);
    expect(text).toContain('The employees could not be read');
  });

  it('refuses days the wrong way round, and a field that is gone', async () => {
    expect(await list({ ends_from: '2026-02-01', ends_to: '2026-01-01' })).toContain(
      'is after ends_to 2026-01-01. Nothing was read.'
    );
    expect(await list({ ends_from: '2026-02-30' })).toContain('This day does not exist');
    expect(read).not.toHaveBeenCalled();
    company['/contracts/contract-versions'].forEach(one => delete one.ends_on);
    expect(await list(quarter)).toContain('without ends_on');
  });
});
