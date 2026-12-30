/**
 * Say what a create or an update really saved
 *
 * Factorial ignores a field it does not take, without an error, so an answer
 * with status 200 does not prove that a value was saved. The record in the
 * answer does.
 */

import { formatJson, textResponse, type ToolResult } from '../tool-utils.js';
import { NotFoundError, ValidationError, WriteOutcomeUnknownError } from '../errors.js';
import {
  inTime,
  isCalendarDate,
  isDayWithTime,
  MISLEADING_CHARACTERS,
  plainLine,
  quotedValue,
} from '../utils.js';

/** Fields where upper and lower case mean the same */
const ANY_CASE = new Set(['gender', 'nationality', 'country', 'email']);

/** Fields that hold a phone number, with or without its spaces and dashes */
const PHONES = new Set(['phone_number']);

type Value = string | number | boolean | readonly (number | string)[] | null | undefined;

/** A value written one way, whatever its spacing or the form of its accents */
function written(value: unknown, field: string): string {
  if (Array.isArray(value)) {
    return value
      .map(item => String(item))
      .sort()
      .join(',');
  }
  const plain = ['string', 'number', 'boolean'].includes(typeof value) ? String(value) : '';
  const text = plain.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (PHONES.has(field)) return text.replace(/[\s().-]/g, '');
  return ANY_CASE.has(field) ? text.toLowerCase() : text;
}

/** Whether the record shows this value */
export function shows(record: unknown, field: string, value: Value): boolean {
  const answer = record as Record<string, unknown> | null | undefined;
  // Without a record, an empty value would look saved
  if (!answer?.id) return false;
  const found = answer[field];
  const asked = written(value, field);
  // A field the record lacks says nothing, not even about an empty value
  if (found === undefined) return false;
  // Factorial can answer a date with its time
  const day = /(_on|_at|date)$/.test(field) && /^\d{4}-\d{2}-\d{2}$/.test(asked);
  if (day && typeof found === 'string') {
    return found.slice(0, 10) === asked;
  }
  return written(found, field) === asked;
}

interface Save {
  /** The record in words, as in "Team" */
  what: string;
  /** What Factorial answered */
  record: unknown;
  /** The tool's parameters that hold the values, by name */
  asked: Record<string, Value>;
  /** Where the record holds a parameter under another name */
  recordField?: Record<string, string>;
  /** What else the person has to know, in whole sentences */
  note?: string;
  /** The record before the update, when it could be read */
  before?: object | null;
  /** People by ID as an answer names them, to say who left a list or is new in it */
  names?: ReadonlyMap<string, string>;
}

/** The parameters whose value the record does not show */
export function notShown({ record, asked, recordField = {} }: Omit<Save, 'what'>): string[] {
  return Object.entries(asked)
    .filter(([, value]) => value !== undefined)
    .filter(([param, value]) => !shows(record, recordField[param] ?? param, value))
    .map(([param]) => param);
}

/**
 * The answer to a create. Never an error: the record exists, and an error would
 * have it created twice.
 */
export function createdResponse(save: Save): ToolResult {
  const missing = notShown(save);
  const heading =
    missing.length === 0
      ? `${save.what} created${save.note ? `. ${save.note}` : ':'}`
      : `${save.what} created, but Factorial's answer does not show the value given for: ${missing.join(', ')}. Do not create it again; check the record.${save.note ? ` ${save.note}` : ''}`;
  return textResponse(formatJson(save.record ?? null, heading));
}

/** Refuse an update that would change nothing */
export function requireChange(asked: Record<string, Value>): void {
  if (Object.values(asked).every(value => value === undefined)) {
    throw new Error(`nothing to update. Give at least one of: ${Object.keys(asked).join(', ')}`);
  }
}

/**
 * Refuse a write with a day that does not exist or is in another form, which
 * Factorial can take for another day, and one of a period that ends before it starts
 */
export function requireDays(
  given: Record<string, string | null | undefined>,
  period?: { from: string; to: string; start?: string | null; finish?: string | null }
): void {
  for (const [name, value] of Object.entries(given)) {
    if (value !== undefined && value !== null && !isCalendarDate(value))
      throw new Error(
        `${name} ${quotedValue(value)} is not a real day in the form YYYY-MM-DD. Nothing was written.`
      );
  }
  if (!period) return;
  const { from, to, start, finish } = period;
  if (start && finish && finish < start)
    throw new Error(
      `${to} ${finish} is before ${from} ${start}: check the dates. Nothing was written.`
    );
}

/** The same for a write with `starts_on` and `ends_on` */
export function requireStartAndEnd(asked: { starts_on?: string; ends_on?: string }): void {
  const { starts_on, ends_on } = asked;
  const period = { from: 'starts_on', to: 'ends_on', start: starts_on, finish: ends_on };
  requireDays({ starts_on, ends_on }, period);
}

/** The same for a training session, which can have a time as well */
export function requireStartAndEndTime(asked: { starts_on?: string; ends_on?: string }): void {
  const day = (value?: string) => (value && isDayWithTime(value) ? value.slice(0, 10) : value);
  const { starts_on, ends_on } = asked;
  requireStartAndEnd({ starts_on: day(starts_on), ends_on: day(ends_on) });
  // A day alone, or a time that does not say of which place, is not a moment to compare
  const [start, finish] = [starts_on, ends_on].map(value =>
    value && /T.*(Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN
  );
  if (finish < start)
    throw new Error(
      `ends_on ${ends_on} is before starts_on ${starts_on}: check the times. Nothing was written.`
    );
}

/**
 * The end that an update leaves out is the one that the record has. Only a plain day
 * counts: a moment in UTC can be on another day than the one that was meant.
 */
function requireOrder(before: object | null, asked: Save['asked'], fields: Save['recordField']) {
  if (asked.starts_on === undefined && asked.ends_on === undefined) return;
  const day = (name: 'starts_on' | 'ends_on'): string | undefined => {
    const value =
      asked[name] ?? (before as Record<string, unknown> | null)?.[fields?.[name] ?? name];
    return typeof value === 'string' && isCalendarDate(value) ? value : undefined;
  };
  requireStartAndEnd({ starts_on: day('starts_on'), ends_on: day('ends_on') });
}

/**
 * How long a write waits for a read that only adds to its answer. The client
 * gives up on the call after about a minute, and then the write is not sent.
 */
const EXTRA_READ_MS = 5_000;

/** The record that a write is about to touch, or null when it cannot be read in time */
export function readBefore<T extends object>(read: Promise<T>): Promise<T | null> {
  return inTime(read, EXTRA_READ_MS).catch(() => null);
}

/** Whether both are the same to the letter; the order of a list does not count */
function identical(held: unknown, asked: Value): boolean {
  // Not shown, which is not the same as empty
  if (held === undefined) return false;
  if (!Array.isArray(held) || !Array.isArray(asked)) {
    // An ID or a number may come as text
    return typeof held === 'string' || typeof held === 'number' || typeof held === 'boolean'
      ? String(held) === String(asked)
      : (held ?? '') === (asked ?? '');
  }
  const sorted = (list: readonly unknown[]) => list.map(String).sort().join();
  return sorted(held) === sorted(asked as readonly (number | string)[]);
}

/** A value to put back: a line break stays in it, written as \\n */
const heldText = (held: unknown): string =>
  JSON.stringify(held).replace(MISLEADING_CHARACTERS, ' ');

const listed = (ids: unknown[]) => ids.map(id => plainLine(String(id))).join(', ');

export const SAME_BEFORE = 'It held these values before as well.';

/**
 * What an update replaced, in words, so that it can be put back. Who left a list
 * and who is new in it comes from the answer, because Factorial may ignore a list.
 */
export function replacedBy(
  before: object | null,
  { asked, recordField = {}, names }: Pick<Save, 'asked' | 'recordField' | 'names'>,
  answer?: unknown
): string {
  if (!before) return 'What it held before could not be read.';
  const [old, now] = [before, answer ?? {}] as Array<Record<string, unknown>>;
  const replaced = Object.entries(asked)
    .map(([param, value]) => [param, value, recordField[param] ?? param] as const)
    .filter(([, value, field]) => value !== undefined && !identical(old[field], value))
    .map(([param, , field]) => {
      const held = old[field];
      if (held === undefined) return `${param} not shown`;
      if (!Array.isArray(held)) return `${param} ${held === null ? 'empty' : heldText(held)}`;
      const left = now[field];
      const after: unknown[] = Array.isArray(left) ? left : held;
      const without = (ids: unknown[], others: unknown[]) => {
        const known = new Set(others.map(String));
        return ids.filter(id => !known.has(String(id)));
      };
      const named = (ids: unknown[]) =>
        ids.map(id => {
          const name = names?.get(String(id));
          return name ? `${listed([id])} ${name}` : listed([id]);
        });
      const [out, joined] = [named(without(held, after)), named(without(after, held))];
      const changes = [
        out.length > 0 && `no longer there: ${out.join(', ')}`,
        joined.length > 0 && `new: ${joined.join(', ')}`,
      ].filter(change => change !== false);
      return (
        `${param} ${held.length > 0 ? listed(held) : 'empty'}` +
        (changes.length > 0 ? ` (${changes.join('; ')})` : '')
      );
    });
  return replaced.length > 0 ? `Before: ${replaced.join('; ')}.` : SAME_BEFORE;
}

/** Send a write. When nobody knows what became of it, the error also says `note`. */
export async function noted<T>(write: Promise<T>, note: () => string | undefined): Promise<T> {
  try {
    return await write;
  } catch (error) {
    const more = error instanceof WriteOutcomeUnknownError && note();
    // Another one, because calls that wait for the same answer share the first
    throw more ? new Error(`${(error as Error).message} ${more}`, { cause: error }) : error;
  }
}

/** A 404 on the change of a record that was read just before */
const notTaken = (what: string, error: NotFoundError): Error =>
  new Error(
    `${error.message.replace(' The requested record may not exist.', '')} ` +
      `Nothing was changed. The ${what.toLowerCase()} itself was read just before, so the ID of the ${what.toLowerCase()} is right: ` +
      'Factorial does not take this change, does not allow it to this login or key, or somebody deleted the record in between. ' +
      `Do not look for another ID for the ${what.toLowerCase()}. ` +
      'If the change names another record, such as a manager, a location or the people of a team, check that ID.',
    { cause: error }
  );

/** A 400 on the change of a record that could not be read: some kinds answer so when there is none */
const perhapsNoSuch = (what: string, error: ValidationError): Error =>
  new Error(
    `${error.message.replace(/\.?$/, '.')} The ${what.toLowerCase()} could not be read before the change either, so check its ID.`,
    { cause: error }
  );

/** The refusal of a change, with what reading the record just before tells about its ID */
export const ofRead = <T>(what: string, before: unknown, write: Promise<T>): Promise<T> =>
  write.catch(error => {
    if (before && error instanceof NotFoundError) throw notTaken(what, error);
    if (!before && error instanceof ValidationError) throw perhapsNoSuch(what, error);
    throw error;
  });

/**
 * An update whose answer says what it replaced. `write` gets that sentence too,
 * for an error of its own. `which` says what record it is, for one whose own
 * values do not show it, and `names` who is in its lists. Both must not fail.
 */
export async function updateNoted(
  save: Omit<Save, 'record' | 'note' | 'before' | 'names'>,
  read: Promise<object>,
  write: (replaced: string) => Promise<unknown>,
  more: { which?: Promise<string>; names?: Promise<Save['names']> } = {}
): Promise<ToolResult> {
  const [before, about, names] = await Promise.all([readBefore(read), more.which, more.names]);
  requireOrder(before, save.asked, save.recordField);
  const say = (replaced: string) => (about ? `${about} ${replaced}` : replaced);
  const replaced = say(replacedBy(before, save));
  const record = await noted(ofRead(save.what, before, write(replaced)), () => replaced);
  const note = say(replacedBy(before, { ...save, names }, record));
  return updatedResponse({ ...save, before, record, note });
}

/**
 * Whether an answer shows nothing that was not so before. A value that the record
 * held already is in the answer also when nothing was saved, so it proves nothing.
 */
export function nothingNew(missing: string[], differed: string[]): boolean {
  return missing.length > 0 && differed.every(name => missing.includes(name));
}

/**
 * The error of an update of which the answer shows no value that was asked for.
 * It may show another change, so it does not say that nothing was updated.
 */
export function notUpdated(what: string, missing: string[], note: string): Error {
  return new Error(
    `The update of ${what} is not confirmed: Factorial's answer does not show the new value of ` +
      `${missing.join(', ')}. Read the record again to see what was saved. ${note}`
  );
}

/** The answer to an update: an error when nothing shows that it happened */
export function updatedResponse(save: Save): ToolResult {
  const missing = notShown(save);
  if (missing.length === 0) {
    return textResponse(
      formatJson(save.record, `${save.what} updated${save.note ? `. ${save.note}` : ':'}`)
    );
  }

  const before = save.note ? ` ${save.note}` : '';
  const what = `Factorial's answer does not show the new value of: ${missing.join(', ')}. Read the ${save.what.toLowerCase()} again to see what was saved.${before}`;
  if (nothingNew(missing, notShown({ ...save, record: save.before }))) {
    throw new Error(`Nothing shows that the ${save.what.toLowerCase()} was updated. ${what}`);
  }
  return textResponse(formatJson(save.record, `${save.what} updated in part. ${what}`));
}
