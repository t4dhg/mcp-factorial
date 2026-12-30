/**
 * Whether days fall outside the time that a person worked at the company: a
 * remark beside an answer, which must neither fail nor hold it up.
 */

import { getEmployee } from '../api/employees.js';
import { dayIn, inTime, type Id } from '../utils.js';

/** How long an answer waits for the record of the person */
const LONGEST_MS = 5_000;

/** The day from which Factorial counts the seniority of a person, when it can be read */
export const firstDayOf = (employeeId: Id): Promise<string | undefined> =>
  inTime(getEmployee(employeeId), LONGEST_MS).then(
    person => dayIn(person.seniority_calculation_date),
    () => undefined
  );

/**
 * A sentence for days from `first` to `last`, which stands before and after a
 * write; empty when nothing stands out
 */
export async function employmentNote(
  employeeId: Id,
  first: string,
  last: string,
  /** `fresh` before a write, which must not go by a record up to five minutes old */
  options?: { fresh?: boolean }
): Promise<string> {
  const person = await inTime(getEmployee(employeeId, options), LONGEST_MS).catch(() => null);
  if (!person) return 'Whether this person worked at the company on these days could not be read.';
  const [start, end] = [dayIn(person.seniority_calculation_date), dayIn(person.terminated_on)];
  const remarks: string[] = [];
  if (person.seniority_calculation_date === undefined)
    remarks.push(
      'Factorial did not send since when this person works at the company (seniority_calculation_date), so days before that would not be named here.'
    );
  if (person.terminated_on === undefined)
    remarks.push(
      'Factorial did not send the last day of this person at the company (terminated_on), so days after one would not be named here.'
    );
  if (start && first < start)
    remarks.push(
      `Factorial counts the seniority of this person from ${start}: they may not have worked there on the days before it.`
    );
  if (end && last > end)
    remarks.push(
      `The last day of this person at the company is ${end}: ask whether hours on a day after it are right.`
    );
  if (!end && person.active === false)
    remarks.push(
      'This person is not active in Factorial: ask whether these are the right person and days.'
    );
  return remarks.join(' ');
}
