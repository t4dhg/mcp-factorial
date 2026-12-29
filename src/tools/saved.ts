/**
 * Say what a create or an update really saved
 *
 * Factorial ignores a field it does not take, without an error, so an answer
 * with status 200 does not prove that a value was saved. The record in the
 * answer does.
 */

import { formatJson, textResponse, type ToolResult } from '../tool-utils.js';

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

/** The answer to an update: an error when nothing shows that it happened */
export function updatedResponse(save: Save): ToolResult {
  const missing = notShown(save);
  if (missing.length === 0) return textResponse(formatJson(save.record, `${save.what} updated:`));

  const what = `Factorial's answer does not show the new value of: ${missing.join(', ')}. Read the ${save.what.toLowerCase()} again to see what was saved.`;
  const given = Object.values(save.asked).filter(value => value !== undefined).length;
  if (missing.length === given) {
    throw new Error(`Nothing shows that the ${save.what.toLowerCase()} was updated. ${what}`);
  }
  return textResponse(formatJson(save.record, `${save.what} updated in part. ${what}`));
}
