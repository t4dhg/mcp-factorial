/**
 * Saying which arguments an action did not use, and refusing an ID that is none
 *
 * A tool has one set of parameters for all its actions, so a model can give an
 * action a parameter that belongs to another. The action would drop it in
 * silence, and a list that was meant to be filtered would read as if it were. The
 * same holds for a name that the tool does not have, which the schema would drop.
 */

import * as z from 'zod';
import { buildPaginationParams } from '../pagination.js';
import { ID_TOO_LARGE, isPossibleId, isRoundedId } from '../utils.js';
import { textResponse, type ToolResult } from '../tool-utils.js';
import { CONFIRMING, TAKEN_ARGUMENTS } from './taken-arguments.js';

type Arguments = Record<string, unknown>;
type Handler = (args: Arguments, ...rest: unknown[]) => ToolResult | Promise<ToolResult>;

/** The names of the arguments that hold an ID of which `is` is true */
function idsThat(is: (id: unknown) => boolean, args: Arguments): string {
  return Object.entries(args)
    .filter(([name]) => /(^|_)ids?$/.test(name))
    .filter(([, value]) => (Array.isArray(value) ? value : [value]).some(is))
    .map(([name]) => name)
    .join(', ');
}

/**
 * An ID that no record can have. An action asks whether an ID was given, so 0
 * would count as none and a filter by it would list everybody.
 */
const isImpossible = (id: unknown): boolean =>
  (typeof id === 'number' || typeof id === 'string') && !isPossibleId(id);

/** A page or limit that the pager does not take as it was given, and what it took */
function changedPaging(args: Arguments): string {
  // These two read every page, and say so themselves
  const { action, employee_id, employee_ids, pending_for_me } = args;
  if (action === 'list_leaves' && pending_for_me) return '';
  if (action === 'list_allowances' && (employee_id ?? employee_ids) !== undefined) return '';
  const asked = args as { page?: number; limit?: number };
  const taken = buildPaginationParams(asked);
  const changed = (['page', 'limit'] as const)
    .filter(name => asked[name] !== undefined && asked[name] !== taken[name])
    .map(name => `${name} ${asked[name]} was taken as ${taken[name]}`);
  if (changed.length === 0) return '';
  return `${changed.join(', and ')}: both are whole numbers from 1, and a page holds at most 100.`;
}

/** Names that say whom something is about, also those that a model makes up */
const PERSON = /employee|person|people|user|worker|colleague|assignee|(^|[_-])emp([_-]|s?$|ids?$)/i;
/** Beside hours, these can only be a person too: a shift has no name and is one record */
const PERSON_OF_HOURS = /^((full|first|last)_?)?names?$|^access_?ids?$/i;
/** Names that say when somebody clocked */
const MOMENT = /clock|time(stamp)?$|^(start|end)|^(at|when|hours?|now|moment)$/i;

/** The actions of factorial_attendance that write, for whoever is taken to be meant */
const WRITES_HOURS =
  /^(create|update|delete|clock_in|clock_out|log_range|log_days|create_edit_request)$/;

/**
 * Why a write of hours cannot go on: an argument that it does not take says whom
 * or when it is about. Without it, the hours of the caller or the present moment
 * would be recorded.
 */
function wrongRecord(action: string, unused: string[], people: string[], times: string[]): string {
  const why = [
    people.length > 0 &&
      `${people.join(' and ')} would not choose whom it is about. Give one person as employee_id, in a call of their own`,
    times.length > 0 &&
      `${times.join(' and ')} would not choose the moment: the present one would be recorded. Give a declared moment as date (YYYY-MM-DD) and time (HH:MM), or neither to record the present one`,
  ].filter(Boolean);
  if (why.length === 0) return '';
  return `Error: ${action} does not take ${unused.join(', ')}. ${why.join('. ')}. Nothing was written.`;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function withUnusedNamed(
  handler: Handler,
  shape: Record<string, z.ZodType>,
  tool: string,
  actions: Record<string, readonly string[]> | undefined
): Handler {
  // A default is filled in before the handler, so it does not show that a value was given
  const defaults = Object.fromEntries(
    Object.entries(shape).map(([name, schema]) => [name, schema.safeParse(undefined).data])
  );
  return async (args, ...rest) => {
    // A tool with one job takes all of its parameters
    const action = actions ? String(args.action) : tool;
    const taken = actions ? actions[action] : Object.keys(shape);
    if (!taken) return handler(args, ...rest);
    const given = Object.entries(args).filter(([, value]) => value !== undefined);
    const used = given.filter(([name]) => taken.includes(name));
    const impossible = idsThat(isImpossible, Object.fromEntries(used));
    if (impossible) return textResponse(`Error: ${impossible}: an ID is a whole number above 0`);
    const tooLarge = idsThat(isRoundedId, Object.fromEntries(used));
    if (tooLarge) return textResponse(`Error: ${tooLarge}: ${ID_TOO_LARGE}.`);
    const unused = given
      .filter(
        ([name]) =>
          !(actions && name === 'action') && !CONFIRMING.includes(name) && !taken.includes(name)
      )
      .filter(([name, value]) => !same(value, defaults[name]))
      .map(([name]) => name);
    const writesHours = tool === 'factorial_attendance' && WRITES_HOURS.test(action);
    const people = unused.filter(
      name => PERSON.test(name) || (writesHours && PERSON_OF_HOURS.test(name))
    );
    // Clocking takes these two as `time`, and records the present moment without it and `date`
    const times =
      /^clock_(in|out)$/.test(action) && args.time === undefined && args.date === undefined
        ? unused.filter(name => MOMENT.test(name))
        : [];
    if (writesHours) {
      const wrong = wrongRecord(action, unused, people, times);
      if (wrong) return textResponse(wrong);
    }
    const result = await handler(args, ...rest);
    const named = `Not used, because ${action} does not take it: ${unused.join(', ')}.`;
    const whom =
      people.length > 0 ? ` So ${people.join(' and ')} did not choose whom it is about` : '';
    if (result.isError) {
      if (unused.length === 0) return result;
      // After the reason: a parameter that was spelled otherwise is often why it failed
      const text = named + (whom && `${whom}.`);
      return { ...result, content: [...result.content, { type: 'text', text }] };
    }
    const text = [
      unused.length > 0 &&
        `${named} What follows is the same as without it.` +
          (whom && `${whom}: look at whom it names.`),
      changedPaging({ ...Object.fromEntries(used), action }),
    ]
      .filter(Boolean)
      .join('\n');
    if (!text) return result;
    // First, so that it is read before a list that may be long
    return { ...result, content: [{ type: 'text', text }, ...result.content] };
  };
}

interface ToolRegistrar {
  // The SDK's own signature is generic per tool; this module only forwards it.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registerTool: (...registration: any[]) => any;
}

/** Make every tool registered from now on name the arguments it did not use */
export function installUnusedArguments(server: ToolRegistrar): void {
  const register = server.registerTool.bind(server) as (...registration: unknown[]) => unknown;
  server.registerTool = (
    name: string,
    config: { inputSchema?: Record<string, z.ZodType> },
    handler: Handler
  ) =>
    register(
      name,
      {
        ...config,
        // Loose, so that a name the tool does not have arrives here and is named. The
        // published schema stays as it was: it does not invite such names.
        inputSchema: z
          .looseObject(config.inputSchema ?? {})
          .meta({ additionalProperties: undefined }),
      },
      withUnusedNamed(handler, config.inputSchema ?? {}, name, TAKEN_ARGUMENTS[name])
    );
}
