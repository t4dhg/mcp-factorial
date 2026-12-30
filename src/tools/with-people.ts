/** Who each record of a list is about, for a list that Factorial gives with employee IDs only */
import { getPeople, leftUnsaid } from '../api/index.js';
import { displayName } from '../time-off/approver.js';
import type { Employee } from '../schemas.js';

const UNREAD =
  '\n\nAn employee_name that is null beside an ID could not be read or is not on record; the ID is right.';

/** The records with the name beside `employee_id`, and a mark on those of people who are not active or have left */
export async function withPeople<T extends { employee_id?: unknown }>(records: T[]) {
  const named = records.some(record => record.employee_id != null);
  const people = named ? await getPeople() : new Map<string, Employee>();
  const of = records.flatMap(record => {
    const person = people.get(String(record.employee_id));
    return person ? [{ employee_active: person.active }] : [];
  });
  // Undefined, so that the answer says that Factorial no longer sends whose each one is
  const unsent = records.every(record => record.employee_id === undefined);
  const rows = records.map(record => {
    if (unsent) return { ...record, employee_id: undefined, employee_name: undefined };
    const person = people.get(String(record.employee_id));
    return {
      ...record,
      employee_name: displayName(person),
      ...(person?.active === false && { employee_active: false }),
      ...(leftUnsaid(person) && { employee_has_left: true }),
    };
  });
  const unread = rows.some(row => row.employee_name === null && row.employee_id != null);
  const marks = { of, fields: of.length > 0 ? ['employee_active'] : [] };
  return { rows, marks, note: unread ? UNREAD : '' };
}

/**
 * Finds a person by the ID of their access, which is another number than their employee
 * ID. Factorial gives it for the assignees of a task and the author and signees of a document.
 */
export function byAccess(people: Map<string, Employee>) {
  const known = new Map(
    [...people.values()]
      .filter(person => person.access_id != null)
      .map(person => [String(person.access_id), person])
  );
  return (access_id: unknown) => {
    const person = known.get(String(access_id));
    return person ? whoIs(person) : { access_id: String(access_id), name: null };
  };
}

export const whoIs = (person: Employee) => ({
  employee_id: person.id,
  name: displayName(person),
  ...(person.active === false && { active: false }),
  ...(leftUnsaid(person) && { has_left: true }),
});
