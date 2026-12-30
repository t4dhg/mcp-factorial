/**
 * Who the people are that a write names by ID, and whether they still work there:
 * two people can have the same name, and an ID says neither
 */

import { getPeople, getUnknownIdNote, goneWords } from '../api/index.js';
import type { Employee } from '../schemas.js';
import { displayName } from '../time-off/approver.js';
import { quotedValue, type Id } from '../utils.js';

const quotedName = (person: Employee): string => {
  const name = displayName(person);
  return name ? quotedValue(name) : '';
};

/**
 * One sentence on the person that a parameter names, or nothing when there is no
 * such parameter or nobody could be read. `self` is the employee that is changed.
 */
export async function whoIs(param: string, id: Id | undefined, self?: Id): Promise<string> {
  if (id === undefined) return '';
  const people = await getPeople();
  if (people.size === 0) return '';
  const person = people.get(String(id));
  if (!person) return (await getUnknownIdNote(id)).trim();
  const gone = goneWords(person);
  const who = quotedName(person) || 'somebody without a name that can be read';
  const same = String(id) === String(self) ? ', the same employee' : '';
  return `${param} ${id} is ${who}${same}${gone ? `, who ${gone}` : ''}.`;
}

/** Everybody by ID, as a list of people names them: the name, and whether they have left */
export async function peopleAsNamed(): Promise<Map<string, string>> {
  return new Map(
    [...(await getPeople())].map(([id, person]) => {
      const gone = goneWords(person);
      return [id, [quotedName(person), gone && `who ${gone}`].filter(Boolean).join(', ')];
    })
  );
}

/** The IDs in these lists that no employee has, in one sentence, or nothing */
export const unknownAmong = async (...lists: Array<Id[] | undefined>): Promise<string> =>
  (await getUnknownIdNote(...lists.flatMap(list => list ?? []))).trim();

/** Who of these people is not active or has left, in one sentence, or nothing */
export async function goneAmong(...lists: Array<Id[] | undefined>): Promise<string> {
  const ids = [...new Set(lists.flatMap(list => list ?? []).map(String))];
  if (ids.length === 0) return '';
  const people = await getPeople();
  const gone = ids.flatMap(id => {
    const person = people.get(id);
    const words = goneWords(person);
    return person && words
      ? [`${[id, quotedName(person)].filter(Boolean).join(' ')} ${words}`]
      : [];
  });
  return gone.length > 0 ? `Of these people, ${gone.join('; ')}.` : '';
}
