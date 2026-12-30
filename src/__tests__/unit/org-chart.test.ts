import { describe, expect, it } from 'vitest';
import { buildOrgChart, chartAsJson } from '../../resources/employees.js';

type Node = ReturnType<typeof buildOrgChart>[number];

/** `{ 2: '1' }`: employee 2 reports to employee 1 */
const chart = (managers: Record<string, string | null>) =>
  buildOrgChart(
    Object.entries(managers).map(([id, manager_id]) => ({
      id,
      full_name: `Person ${id}`,
      email: `person${id}@example.com`,
      manager_id,
    }))
  );
/** Lists and not an object, so that the order counts */
const shape = (nodes: Node[]): unknown => nodes.map(node => [node.id, shape(node.reports)]);

describe('buildOrgChart', () => {
  it.each([
    [
      'a plain hierarchy',
      { 1: null, 2: '1', 3: '2', 4: '1' },
      [
        [
          '1',
          [
            ['2', [['3', []]]],
            ['4', []],
          ],
        ],
      ],
    ],
    [
      'reports listed before their manager',
      { 1: '3', 2: '1', 3: null },
      [['3', [['1', [['2', []]]]]]],
    ],
    [
      'several at the top, in the order of the list',
      { 1: '3', 2: null, 3: null },
      [
        ['2', []],
        ['3', [['1', []]]],
      ],
    ],
    ['a manager who is not in the list', { 1: '9', 2: '1' }, [['1', [['2', []]]]]],
    [
      'somebody who is their own manager',
      { 1: '1', 2: '1', 3: null },
      [
        ['1', [['2', []]]],
        ['3', []],
      ],
    ],
    ['two people who manage each other', { 1: '2', 2: '1', 3: '1' }, [['2', [['1', [['3', []]]]]]]],
    [
      'a loop that is found from below',
      { 1: '2', 2: '3', 3: '4', 4: '2', 5: '4' },
      [
        [
          '4',
          [
            ['3', [['2', [['1', []]]]]],
            ['5', []],
          ],
        ],
      ],
    ],
  ])('holds everybody once with %s', (_, managers, expected) => {
    expect(shape(chart(managers))).toEqual(expected);
  });

  it('keeps the manager Factorial has for the one at the top of a longer loop', () => {
    expect(chart({ 1: '2', 2: '1' })[0]).toMatchObject({ id: '2', manager_id: '1' });
  });

  it('keeps the manager Factorial has for the one at the top of a loop', () => {
    expect(chart({ 1: '1' })).toMatchObject([
      { id: '1', name: 'Person 1', email: 'person1@example.com', manager_id: '1', reports: [] },
    ]);
  });

  it('holds everybody once in a long chain that ends in a loop', () => {
    let nodes = chart(
      Object.fromEntries(
        Array.from({ length: 2000 }, (_, i) => [String(i + 1), String(Math.min(i + 2, 2000))])
      )
    );
    let people = 0;
    for (; nodes.length === 1; nodes = nodes[0].reports) people++;
    expect([people, nodes]).toEqual([2000, []]);
  });
});

it('says who is not active and of whom that is not known, and nothing of the others', () => {
  const person = (id: string, active?: boolean | null) => ({
    ...{ id, full_name: `Person ${id}`, email: null, manager_id: id === '1' ? null : '1', active },
  });
  const [one] = buildOrgChart([
    person('1', false),
    person('2', true),
    person('3', null),
    person('4'),
  ]);
  expect(one.active).toBe(false);
  expect(one.reports.map(node => node.active)).toEqual([undefined, null, null]);
  expect('active' in one.reports[0]).toBe(false);
  expect(chartAsJson([one])).toContain('"active":false');
});

it('marks who has left though they are called active, and nobody else', () => {
  const left = (id: string, active: boolean | null, terminated_on: string | null) => ({
    ...{ id, full_name: id, email: null, manager_id: null, active, terminated_on },
  });
  const chart = buildOrgChart([
    left('1', true, '2020-01-31'),
    left('2', true, '2099-01-31'),
    left('3', false, '2020-01-31'),
    left('4', null, '2020-01-31'),
  ]);
  expect(chart.map(node => node.has_left)).toEqual([true, undefined, undefined, true]);
});

describe('chartAsJson', () => {
  it('gives each person a line, further in for each manager above', () => {
    const nodes = chart({ 1: null, 2: '1', 3: '2', 4: '1', 5: null });
    const text = chartAsJson(nodes);
    expect(JSON.parse(text)).toEqual(nodes);
    const people = text.split('\n').filter(line => line.includes('"id"'));
    expect(people.map(line => [line.search(/\S/), /"id":"(\d)"/.exec(line)?.[1]])).toEqual([
      [1, '1'],
      [2, '2'],
      [3, '3'],
      [2, '4'],
      [1, '5'],
    ]);
  });

  it('keeps a long line of managers and a name with a character that ends a line', () => {
    const nodes = chart(
      Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i + 1, i ? `${i}` : null]))
    );
    nodes[0].name = 'a\u2028b\u0085c';
    const text = chartAsJson(nodes);
    expect(JSON.parse(text)).toEqual(nodes);
    expect(text.split(/[\n\u0085\u2028]/).filter(line => line.includes('"id"'))).toHaveLength(30);
    expect(text).not.toMatch(/[\u0085\u2028]/);
  });

  it('is an empty list for nobody', () => {
    expect(chartAsJson([])).toBe('[]');
  });
});
