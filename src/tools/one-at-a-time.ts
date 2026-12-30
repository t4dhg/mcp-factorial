/**
 * Creations of one record, and updates, terminations or moves of one, one after another
 *
 * A creation first looks whether the record is there, and an update reads what
 * it replaces. Two that run at the same time both read before either has sent:
 * the second would not say that it repeats the first, or that it undoes it.
 * Others run at the same time as before, because a long queue ends in calls
 * that nobody waits for any more.
 */

import { inTurnOfRecord } from '../attendance/turns.js';
import { formatToolError, type ToolResult } from '../tool-utils.js';
import { sameText, type Id } from '../utils.js';
import { TAKEN_ARGUMENTS, type ToolName } from './taken-arguments.js';

/**
 * What tells one new record from another, as the tools name it. The day of a session is
 * not here: written in two ways it can be the same day, so sessions of one name wait.
 */
const IDENTITY = [
  'name',
  'title',
  'first_name',
  'last_name',
  'location_id',
  'project_id',
  'employee_id',
  'project_worker_id',
  'attendance_shift_id',
  'training_id',
  'job_posting_id',
  'candidate_id',
];

/** Which record a call is about, or undefined for one that waits for nothing */
function recordOf(tool: ToolName, args: { action: string; id?: Id }): string | undefined {
  if (/^(update|terminate|move)/.test(args.action)) return `${tool} ${args.action} ${args.id}`;
  if (!/^(create|assign)/.test(args.action)) return undefined;
  const given = args as Record<string, string | number | undefined>;
  // One that the action does not take says nothing about the record
  const taken = (field: string) => TAKEN_ARGUMENTS[tool]?.[args.action]?.includes(field) ?? false;
  // One person can be written with two names
  const byEmail = taken('email') && sameText(given.email) !== '';
  const fields = byEmail ? ['email'] : IDENTITY.filter(taken);
  const values = fields.map(field => sameText(String(given[field] ?? '')));
  return JSON.stringify([tool, args.action, ...values]);
}

/** The handler of a tool, whose calls about one record wait for each other */
export const oneAtATime =
  <A extends { action: string; id?: Id }>(tool: ToolName, run: (args: A) => Promise<ToolResult>) =>
  async (args: A): Promise<ToolResult> => {
    try {
      return await inTurnOfRecord(recordOf(tool, args), () => run(args));
    } catch (error) {
      return formatToolError(error);
    }
  };
