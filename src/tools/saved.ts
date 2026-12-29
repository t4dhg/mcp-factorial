/**
 * Say what a create or an update really saved
 *
 * Factorial ignores a field it does not take, without an error, so an answer
 * with status 200 does not prove that a value was saved. The record in the
 * answer does.
 */

import { formatJson, textResponse, type ToolResult } from '../tool-utils.js';
import { WriteOutcomeUnknownError } from '../errors.js';
import { inTime, plainLine, quotedValue } from '../utils.js';

/** Fields where upper and lower case mean the same */
const ANY_CASE = new Set(['gender', 'nationality', 'country', 'email']);

/** Fields that hold a phone number, with or without its spaces and dashes */
const PHONES = new Set(['phone_number']);

type Value = string | number | boolean | readonly number[] | null | undefined;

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
  if (!Array.isArray(held) || !Array.isArray(asked)) {
    // An ID or a number may come as text
    return ['string', 'number', 'boolean'].includes(typeof held)
      ? String(held) === String(asked)
      : (held ?? '') === (asked ?? '');
  }
  const sorted = (list: readonly unknown[]) => list.map(String).sort().join();
  return sorted(held) === sorted(asked as readonly number[]);
}

const listed = (ids: unknown[]) => ids.map(id => plainLine(String(id))).join(', ');

/**
 * What an update replaced, in words, so that it can be put back. Who is no
 * longer in a list comes from the answer, because Factorial may ignore a list.
 */
function replacedBy(before: object | null, asked: Record<string, Value>, answer?: unknown): string {
  if (!before) return 'What it held before could not be read.';
  const [old, now] = [before, answer ?? {}] as Array<Record<string, unknown>>;
  const replaced = Object.entries(asked)
    .filter(([field, value]) => value !== undefined && !identical(old[field], value))
    .map(([field]) => {
      const held = old[field];
      if (held === undefined) return `${field} not shown`;
      if (!Array.isArray(held)) return `${field} ${held === null ? 'empty' : quotedValue(held)}`;
      const left = now[field];
      const kept = new Set(Array.isArray(left) ? left.map(String) : held.map(String));
      const out = held.filter(id => !kept.has(String(id)));
      return (
        `${field} ${held.length > 0 ? listed(held) : 'empty'}` +
        (out.length > 0 ? ` (no longer there: ${listed(out)})` : '')
      );
    });
  return replaced.length > 0
    ? `Before: ${replaced.join('; ')}.`
    : 'It held these values before as well.';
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

/** An update whose answer says what it replaced */
export async function updateNoted(
  save: Omit<Save, 'record' | 'note'>,
  read: Promise<object>,
  write: () => Promise<unknown>
): Promise<ToolResult> {
  const before = await readBefore(read);
  const record = await noted(write(), () => replacedBy(before, save.asked));
  return updatedResponse({ ...save, record, note: replacedBy(before, save.asked, record) });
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
  const given = Object.values(save.asked).filter(value => value !== undefined).length;
  if (missing.length === given) {
    throw new Error(`Nothing shows that the ${save.what.toLowerCase()} was updated. ${what}`);
  }
  return textResponse(formatJson(save.record, `${save.what} updated in part. ${what}`));
}
