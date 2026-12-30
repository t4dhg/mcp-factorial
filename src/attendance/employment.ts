/**
 * Whether days fall outside the time that a person worked at the company: a
 * remark beside an answer, which must neither fail nor hold it up.
 */

import { getEmployee } from '../api/employees.js';
import { inTime, isCalendarDate, type Id } from '../utils.js';

/** How long an answer waits for the record of the person */
const LONGEST_MS = 5_000;

/**
 * A sentence for days from `first` to `last`, which stands before and after a
 * write; empty when nothing stands out
 */
export async function employmentNote(employeeId: Id, first: string, last: string): Promise<string> {
  const person = await inTime(getEmployee(employeeId), LONGEST_MS).catch(() => null);
  if (!person) return 'Whether this person worked at the company on these days could not be read.';
  const day = (value?: string | null) => {
    const date = value?.slice(0, 10);
    return date && isCalendarDate(date) ? date : undefined;
  };
  const [start, end] = [day(person.seniority_calculation_date), day(person.terminated_on)];
  const remarks: string[] = [];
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
