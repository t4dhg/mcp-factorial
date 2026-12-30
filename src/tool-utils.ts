/**
 * Tool utilities for MCP FactorialHR
 *
 * Provides helper functions for consistent tool handler implementation.
 */

import { quote } from './errors.js';

/**
 * Text content item in a tool response
 */
interface TextContent {
  type: 'text';
  text: string;
}

/**
 * Tool response structure matching MCP SDK expectations
 */
export interface ToolResult {
  [x: string]: unknown;
  content: TextContent[];
  isError?: boolean;
}

/**
 * Format an error into a consistent tool error response
 */
export function formatToolError(error: unknown): ToolResult {
  const message = error instanceof Error ? error.message : 'Unknown error';
  return {
    content: [{ type: 'text', text: `Error: ${message}` }],
    isError: true,
  };
}

/**
 * A refusal: the request was understood and deliberately not carried out.
 * Marked as an error so a client cannot read it as the action having happened.
 */
export function refusalResponse(text: string): ToolResult {
  return {
    content: [{ type: 'text', text }],
    isError: true,
  };
}

/**
 * Create a text response. A text that says it is an error is marked as one:
 * without the mark, a client takes a refused request for a successful one.
 */
export function textResponse(text: string): ToolResult {
  if (text.startsWith('Error: ')) return refusalResponse(text);
  return {
    content: [{ type: 'text', text }],
  };
}

/**
 * Wrap a tool handler with consistent error handling
 *
 * @param handler - The async handler function
 * @returns A wrapped handler that catches errors and formats them consistently
 */
export function wrapToolHandler<T>(
  handler: (args: T) => Promise<ToolResult>
): (args: T) => Promise<ToolResult> {
  return async (args: T) => {
    try {
      return await handler(args);
    } catch (error) {
      return formatToolError(error);
    }
  };
}

// Add confirmation gates through `checkConfirmation` in tools/shared.ts, which
// is what every tool handler uses. A second wrapper used to live here, unused,
// holding its own copy of the same policy lookup and the same two defects.
// Note that confirmation.ts holds a third, richer mechanism (token-based,
// two-phase) that nothing currently imports.

/** JSON on one line. JSON leaves some characters as they are that also end a line. */
export function onOneLine(value: unknown): string {
  return (JSON.stringify(value) ?? 'null').replace(
    /[\u0085\u2028\u2029]/g,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

/**
 * The fields that a list was to show and no record of it has. Factorial sends a
 * field without a value as null, so one that is nowhere was renamed or removed,
 * and JSON would drop it without a word.
 */
function absentFrom(records: unknown[]): string[] {
  const isRecord = (record: unknown): record is Record<string, unknown> =>
    typeof record === 'object' && record !== null && !Array.isArray(record);
  if (!records.every(isRecord)) return [];
  return Object.keys(records[0]).filter(field =>
    records.every(record => field in record && record[field] === undefined)
  );
}

/**
 * The records of a list for its short form: without the fields named in `drop`
 * and those that are empty, but for the ones in `keep`, whose being empty is said.
 */
function withoutEmpty(records: unknown[], drop: readonly string[], keep: readonly string[]) {
  const empty = (value: unknown) =>
    value == null || value === '' || (Array.isArray(value) && value.length === 0);
  return records.map(record =>
    Object.fromEntries(
      Object.entries(record as object).filter(
        ([field, value]) => keep.includes(field) || (!drop.includes(field) && !empty(value))
      )
    )
  );
}

/** What a filter by status could not place, because Factorial has a status that this server does not know */
export function otherStatusNote(result: { otherStatus: number; otherStatuses: string[] }): string {
  if (result.otherStatus === 0) return '';
  return `Not in this answer: ${result.otherStatus} with a status that this server does not know (${quote(result.otherStatuses.join(', '))}). Without the status filter they are listed too.\n\n`;
}

/** What a record without its mark would hide */
const UNSAID: Record<string, string> = {
  active: 'are not active',
  ats_rejection_reason_id: 'were rejected',
  deleted_at: 'were deleted',
  employee_active: 'are of somebody who is not active',
  ends_on: 'have ended or will end',
  inactive_since: 'are not active',
  qualified: 'were turned down',
  status: 'are drafts or were deleted',
  terminated_on: 'have a last day',
};

/** A mark that comes from another record, under the name that Factorial gives it */
const SENT_AS: Record<string, string> = {
  employee_active: 'active (of the employee)',
};

/** Marks that say the same: a row still shows it by the one that is there */
const SAME_MARK: Record<string, string> = {
  ats_rejection_reason_id: 'qualified',
  qualified: 'ats_rejection_reason_id',
};

const goneNote = (fields: string[]): string =>
  `\n\nNo record of this list has: ${fields.map(field => SENT_AS[field] ?? field).join(', ')}. Factorial did not send it, and may have renamed it.`;

/** The same sentence below a list that is not written as JSON, or nothing */
export function notSent(records: readonly object[], fields: readonly string[]): string {
  const gone = fields.filter(field =>
    records.every(record => (record as Record<string, unknown>)[field] === undefined)
  );
  return records.length > 0 && gone.length > 0 ? goneNote(gone) : '';
}

/**
 * A value for an answer. Indented, a list takes up to twice the characters, so
 * each of its records gets one line; a single record keeps a line per field.
 *
 * `marks` are the fields that a row has only when they say something, with the
 * records they come from: without them, no row would be marked and none would
 * say why.
 *
 * `short` writes a list in its short form. What no record has is looked for in the
 * whole records, so that a renamed field is not taken for an empty one.
 */
export function asJson(
  value: unknown,
  marks: { of: readonly object[]; fields: readonly string[] } = { of: [], fields: [] },
  short?: { drop: readonly string[]; keep: readonly string[] }
): string {
  if (!Array.isArray(value) || value.length === 0) return JSON.stringify(value, null, 2);
  const written = short ? withoutEmpty(value, short.drop, short.keep) : value;
  const list = `[\n${written.map(onOneLine).join(',\n')}\n]`;
  const absent = absentFrom(value);
  const unmarked = marks.fields.filter(field =>
    marks.of.every(record => (record as Record<string, unknown>)[field] === undefined)
  );
  const gone = [...absent, ...unmarked];
  if (gone.length === 0) return list;
  const hidden = unmarked
    .filter(
      field => !marks.fields.includes(SAME_MARK[field]) || unmarked.includes(SAME_MARK[field])
    )
    .map(field => UNSAID[field] ?? `have ${field}`);
  const unsaid =
    hidden.length > 0 ? ` So nothing here says which records ${hidden.join(', or ')}.` : '';
  return `${list}${goneNote(gone)}${unsaid}`;
}

/**
 * Format JSON data for display in a tool response
 */
export function formatJson(data: unknown, prefix?: string): string {
  const json = asJson(data);
  return prefix ? `${prefix}\n\n${json}` : json;
}

/**
 * The filters a list was narrowed by, for its heading: " with folder_id 5 and
 * status active". Without it "Found 0" reads as "there is none at all".
 * Pass what was applied, not what was asked for. An empty value is left out,
 * because Factorial takes it as no filter.
 */
export function narrowedBy(filters: Record<string, string | number | boolean | undefined>): string {
  const applied = Object.entries(filters)
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([name, value]) => `${name} ${value}`);
  return applied.length > 0 ? ` with ${applied.join(' and ')}` : '';
}

/**
 * Format a list result with pagination info
 */
export function formatListResult(
  items: unknown[],
  entityName: string,
  paginationInfo: string
): string {
  return `Found ${items.length} ${entityName}${items.length !== 1 ? 's' : ''} (${paginationInfo}):\n\n${asJson(items)}`;
}
