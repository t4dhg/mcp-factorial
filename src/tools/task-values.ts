/**
 * What Factorial saved of a task in a project
 *
 * The answer to such a write holds only IDs, so the task is read afterwards.
 * It shows no start date.
 */

import { getProjectTask, getTaskValues } from '../api/index.js';
import type { ProjectTask } from '../schemas.js';
import { formatJson, textResponse, type ToolResult } from '../tool-utils.js';
import { plainLine, type Id } from '../utils.js';
import {
  createdResponse,
  noted,
  ofRead,
  readBefore,
  replacedBy,
  requireOrder,
  SAME_BEFORE,
  updatedResponse,
} from './saved.js';

/** What was asked for, under the names of the tool's parameters */
interface Asked {
  project_id?: Id;
  name?: string;
  description?: string;
  starts_on?: string;
  ends_on?: string;
  status?: string;
}

/** The statuses that a task was seen with (verified live on 2026-07-01) */
const SHOWN: unknown[] = ['todo', 'done'];

const recordField = { description: 'content', ends_on: 'due_on' };

const oneSpace = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * What a text with tags says without them, or nothing when it has more than plain
 * formatting: a link, an image, a struck out word or an attribute can say something of its own.
 */
function wordsOf(html: string): string | undefined {
  const bare = html
    .replace(/<\/?(?:p|div|br|ul|ol|li) ?\/?>/gi, ' ')
    .replace(/<\/?(?:strong|b|em|i|u|span)>/gi, '');
  if (bare.includes('<') || /&(?!(?:nbsp|lt|gt|quot|#39|amp);)#?\w+;/.test(bare)) return undefined;
  const sign: Record<string, string> = {
    nbsp: ' ',
    lt: '<',
    gt: '>',
    quot: '"',
    '#39': "'",
    amp: '&',
  };
  return oneSpace(bare.replace(/&(nbsp|lt|gt|quot|#39|amp);/g, (_, name: string) => sign[name]));
}

/** The task as it is now, which of the values it can confirm, and what to say about the others */
async function confirm(answer: ProjectTask, { starts_on, description, status, ...asked }: Asked) {
  const held = await getTaskValues(answer);
  // The task itself is only todo or done, so another status may be saved and not be seen
  const unseen = held && status && !SHOWN.includes(status) && held.status !== status;
  // Factorial's own editor writes a description with tags, which cannot be compared
  const text = typeof held?.content === 'string' ? held.content : '';
  const formatted = /<\w/.test(text);
  const sameWords = wordsOf(text) === oneSpace(description ?? '');
  const others = [
    starts_on !== undefined &&
      'Factorial does not show the start date of a task, so starts_on is not confirmed.',
    description !== undefined &&
      formatted &&
      !sameWords &&
      'The description has formatting tags, so compare it with the one you gave.',
    unseen &&
      `Factorial shows a task only as todo or done, and this one as ${plainLine(String(held.status))}, so the status ${status} is not confirmed.`,
  ].filter(Boolean);
  const { content, ...shown } = held ?? {};
  return {
    held,
    // Free text about the work is repeated only to who has just written it
    record: { ...answer, ...shown, ...(description !== undefined && { content }) },
    asked: {
      ...asked,
      ...(!formatted && { description }),
      ...(!unseen && { status }),
    },
    others: others.join(' '),
  };
}

const NOT_READ =
  "Factorial's answer holds only its IDs, and the task could not be read afterwards, so the other values are not confirmed.";

// How a task in progress or discarded is shown has not been seen
export const STATUS_AS_SHOWN =
  'A task that is in progress or discarded may have the status todo or done here.';
const MAY_DIFFER =
  'A task that is in progress or discarded may be shown as todo or done, so its status, before and now, may be another than the one shown.';

/** The answer to a new task, compared with the task itself */
export async function taskCreated(
  answer: ProjectTask,
  given: Asked,
  already: string
): Promise<ToolResult> {
  const { held, record, asked, others } = await confirm(answer, given);
  if (!held)
    return textResponse(
      formatJson(answer, `Task created. ${[NOT_READ, already].filter(Boolean).join(' ')}`)
    );
  return createdResponse({
    what: 'Task',
    record,
    asked,
    recordField,
    note: [others, already].filter(Boolean).join(' '),
  });
}

/** What an update replaced. A status that was shown is not said to be the exact one. */
function heldBefore(before: Record<string, unknown> | null, given: Asked, record?: object): string {
  const replaced = replacedBy(before, { asked: { ...given }, recordField }, record);
  const exact = before?.status !== undefined && !SHOWN.includes(before.status);
  if (given.status === undefined || exact) return replaced;
  // Whether it held the same status before cannot be told
  return replaced === SAME_BEFORE ? MAY_DIFFER : `${replaced} ${MAY_DIFFER}`;
}

/** Change a task, and say what it held before and what it holds now */
export async function changeTask(
  id: Id,
  given: Asked,
  write: () => Promise<ProjectTask>
): Promise<ToolResult> {
  let seen: ProjectTask | undefined;
  const before = await readBefore(
    getProjectTask(id).then(async task => {
      seen = task;
      const held = await getTaskValues(task);
      if (!held) throw new Error('The task could not be read');
      return { ...task, ...held };
    })
  );
  const unchecked = requireOrder(before, { ...given }, recordField);
  const answer = await noted(ofRead('Task', before ?? seen, write()), () =>
    [heldBefore(before, given), unchecked].filter(Boolean).join(' ')
  );
  const { held, record, asked, others } = await confirm(answer, given);
  const note = [others, heldBefore(before, given, record), unchecked].filter(Boolean).join(' ');
  if (!held) return textResponse(formatJson(answer, `Task update sent. ${NOT_READ} ${note}`));
  if (Object.values(asked).every(value => value === undefined)) {
    return textResponse(formatJson(record, `Task update sent. ${note}`));
  }
  return updatedResponse({ what: 'Task', before, record, asked, recordField, note });
}
