import { expect, it } from 'vitest';
import { goneWords, hasLeft, leftUnsaid } from '../../api/contracts.js';

it.each([
  ['2026-03-09', true],
  ['2026-03-10', false],
  ['2026-03-09T22:00:00Z', true],
  ['2026-03-10T00:00:00Z', false],
  ['2026-03-11', false],
  ['', false],
  [null, false],
  [undefined, false],
  // No date to compare: as text it would come before today
  ['01/02/2027', false],
  ['2026-02-30', false],
])('a last day of %s has passed on 10 March: %s', (terminated_on, left) => {
  expect(hasLeft({ active: true, terminated_on }, '2026-03-10')).toBe(left);
  expect(hasLeft({ active: false, terminated_on }, '2026-03-10')).toBe(
    left || (terminated_on && !/[/]|02-30/.test(terminated_on) ? false : 'not active')
  );
});

it('says of nobody who cannot be read that they have left', () => {
  expect([leftUnsaid(undefined), goneWords(null)]).toEqual([false, '']);
  expect(leftUnsaid({ active: false, terminated_on: '2020-01-31' })).toBe(false);
  expect(goneWords({ active: false, terminated_on: '2020-01-31' })).toBe('is not active');
});
