/**
 * Tool utilities for MCP FactorialHR
 *
 * Provides helper functions for consistent tool handler implementation.
 */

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
 * A value for an answer. Indented, a list takes up to twice the characters, so
 * each of its records gets one line; a single record keeps a line per field.
 */
export function asJson(value: unknown): string {
  if (!Array.isArray(value) || value.length === 0) return JSON.stringify(value, null, 2);
  const list = `[\n${value.map(onOneLine).join(',\n')}\n]`;
  const absent = absentFrom(value);
  if (absent.length === 0) return list;
  return `${list}\n\nNo record of this list has: ${absent.join(', ')}. Factorial did not send it, and may have renamed it.`;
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
