/**
 * The questions that were shown before a change, in this process. A confirmation
 * answers one of them, once: `confirm: true` on a first call, for another record
 * or for another change is no answer, because nobody saw what it is about. Neither
 * is one that was sent before the question was there, and only waited for its turn.
 */
import { callArrived, callHasEnded, nextInOrder } from '../auth/attribution.js';
import { readerKey } from '../auth/mode.js';
import { recordedUnder } from '../attendance/gate.js';
import { isOver } from '../clock.js';
import type { Id } from '../utils.js';
import type { OperationName } from '../write-safety.js';

export interface Question<Facts> {
  /** What the record was, unless it could not be read */
  facts?: Facts;
  /** What was going to be changed */
  change: string;
  /** Under whose name it would have been recorded */
  under: string;
  at: number;
  /** The same moment, in the order of `nextInOrder` */
  order: number;
  /** An answer uses the question up, also when the change failed: what is there may be another thing now */
  answered?: boolean;
}

/** So many that whoever asks about a long list first can still confirm all of it */
const MOST_SHOWN = 1000;
/** After this, a confirmation is hardly the answer to that question any more. A token lasts as long */
const SHOWN_FOR_MS = 15 * 60_000;

const shown = new Map<string, Question<unknown>>();

/**
 * By who read it too: what one login was shown is not told to the next. A record that
 * is not there yet is told apart by what was asked for, so that two of them can wait.
 */
const keyOf = (operation: OperationName, id: Id | undefined, change = ''): string =>
  `${readerKey()} ${operation} ${id ?? `new ${change}`}`;

/** Keep a question, once its text is ready to be shown. Nobody sees the answer of a call that has ended */
export function rememberQuestion(
  operation: OperationName,
  id: Id | undefined,
  asked: { facts?: unknown; change: string }
): void {
  if (callHasEnded()) return;
  const key = keyOf(operation, id, asked.change);
  shown.delete(key);
  shown.set(key, { ...asked, under: recordedUnder(), at: Date.now(), order: nextInOrder() });
  if (shown.size > MOST_SHOWN) shown.delete([...shown.keys()][0]);
}

/** Forget what the question about a record showed, because a later preview showed it again */
export const forgetQuestion = (operation: OperationName, id: Id): void => {
  shown.delete(keyOf(operation, id));
};

/** Forget what the questions showed (tests) */
export const clearShown = (): void => shown.clear();

/** The last question about a record, unless it was long ago */
export function lastQuestion(
  operation: OperationName,
  id: Id | undefined,
  change = ''
): Question<unknown> | undefined {
  const question = shown.get(keyOf(operation, id, change));
  return question && !isOver(question.at, SHOWN_FOR_MS) ? question : undefined;
}

/** Whether a confirmation answers a question about this record and this change; it does so once */
export function answersQuestion(
  operation: OperationName,
  id: Id | undefined,
  change: string
): boolean {
  const question = lastQuestion(operation, id, change);
  if (!question || question.answered || question.order > callArrived()) return false;
  if (question.change !== change || question.under !== recordedUnder()) return false;
  question.answered = true;
  return true;
}
