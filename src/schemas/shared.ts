/**
 * Shared schema utilities and validation helpers
 */

import { isCalendarDate, isPossibleId, isRoundedId, toId, type Id } from '../utils.js';
import { z } from 'zod';
import { doubtLastWrite } from '../auth/attribution.js';
import { unknownOutcome } from '../cache.js';
import { SchemaValidationError } from '../errors.js';

/**
 * Resource identifier.
 *
 * Since API version 2026-07-01 every `id` and `*_id` field is serialised as a
 * string, in responses as well as in request parameters and webhook payloads,
 * because identifiers have outgrown the range a JSON number can carry without
 * precision loss. Records created before the migration keep their old value
 * with the new type (3243 becomes "3243"); new records get large values.
 * Treat identifiers as opaque strings: never parse them, compare them
 * numerically or do arithmetic on them.
 * See https://apidoc.factorialhr.com/changelog/string-migration-of-resource-identifiers
 */
export const resourceId = z.string();

/**
 * An ID that a tool takes. The published schema says a number, as it always did;
 * text is taken too, because a number cannot hold the large IDs exactly.
 */
export const idParam = z
  .union([z.number(), z.string().trim().regex(/^\d+$/, 'An ID holds only digits')])
  .transform(toId)
  .meta({ anyOf: undefined, type: 'number' });

/** An ID that is sent to Factorial */
export const writtenId = z.custom<Id>(id => isPossibleId(id) && !isRoundedId(id), 'Not an ID');

/** Bound client collections before Zod walks their elements and accumulates issues. */
export function inputArray<T extends z.ZodType>(itemSchema: T) {
  return z.array(itemSchema).max(1000);
}

/**
 * Date string pattern (YYYY-MM-DD)
 */
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A day as YYYY-MM-DD that exists. Another day would be written for 2026-02-30.
 */
export const dateString = z
  .string()
  .regex(datePattern, 'Date must be in YYYY-MM-DD format')
  .refine(isCalendarDate, 'This day does not exist');

/**
 * API response wrapper schema
 */
export function createApiResponseSchema<T extends z.ZodTypeAny>(dataSchema: T) {
  return z.object({
    data: dataSchema,
  });
}

/**
 * API list response wrapper schema
 */
export function createApiListResponseSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return z.object({
    data: z.array(itemSchema),
  });
}

/**
 * Parse and validate data against a schema
 * @throws SchemaValidationError if validation fails
 */
export function parseData<T>(schemaName: string, schema: z.ZodSchema<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join(', ');
    throw new SchemaValidationError(schemaName, issues, { data });
  }
  return result.data;
}

/**
 * Parse the answer to a write. It was accepted, so an answer in another shape
 * is not a failure that may be repeated.
 */
export function parseWritten<T>(schemaName: string, schema: z.ZodSchema<T>, data: unknown): T {
  try {
    return parseData(schemaName, schema, data);
  } catch (error) {
    doubtLastWrite();
    throw unknownOutcome(error as Error);
  }
}

/**
 * Safely parse data without throwing (returns undefined on failure)
 */
export function safeParseData<T>(schema: z.ZodSchema<T>, data: unknown): T | undefined {
  const result = schema.safeParse(data);
  return result.success ? result.data : undefined;
}

/** What to do about a list that cannot be given because of one record */
const ONE_STOPS_ALL =
  'One record in a form that this server does not know stops the whole list, so that it is not given without it. ' +
  'Asking for the same again will not help: look at that record in Factorial, or ask for a list that leaves it out.';

/** The same when none of several records can be read: no single one is the reason */
const none = (count: number): string =>
  `None of the ${count} records that came has a form that this server knows, so Factorial may have changed its API. ` +
  'Asking for the same again will not help: look for a newer version of this server, or ask for a list that leaves them out, and look in Factorial itself meanwhile.';

/**
 * Parse an array of items against a schema
 */
export function parseArray<T>(schemaName: string, itemSchema: z.ZodSchema<T>, data: unknown): T[] {
  if (!Array.isArray(data)) {
    throw new SchemaValidationError(schemaName, 'Expected an array', { data });
  }
  return data.map((item, index) => {
    const result = itemSchema.safeParse(item);
    if (!result.success) {
      const issues = result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join(', ');
      // Hours of a day have an ID such as 2_2026-03-02
      const id: unknown = (item as { id?: unknown } | null)?.id;
      const which = /^\d+(_\d{4}-\d{2}-\d{2})?$/.test(String(id)) ? ` (id ${String(id)})` : '';
      const noneFits = data.length > 1 && !data.some(other => itemSchema.safeParse(other).success);
      throw new SchemaValidationError(
        `${schemaName}[${index}]${which}`,
        `${issues}. ${noneFits ? none(data.length) : ONE_STOPS_ALL}`,
        { item }
      );
    }
    return result.data;
  });
}
