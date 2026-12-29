/**
 * One write about a person's attendance after another
 *
 * A write reads what is there, compares it with what was confirmed, and then
 * sends. Two calls that run at the same time both read before either has sent,
 * so two confirmations of one plan would write it twice. In turn, the second
 * one reads what the first one wrote.
 */

import { callHasEnded } from '../auth/attribution.js';
import { CallEndedError } from '../errors.js';

/** The last call that waits or runs, for each person, and for everybody */
const last = new Map<number | 'everybody', Promise<unknown>>();

/**
 * Run it when every earlier one about this person has ended, however it ended.
 * One whose person is not known yet comes after, and before, those of everybody.
 */
export function inTurn<T>(person: number | undefined, run: () => Promise<T>): Promise<T> {
  const about = person === undefined ? [...last.keys()] : [person, 'everybody' as const];
  const before = about.map(key => last.get(key) ?? Promise.resolve());
  const turn = Promise.all(before).then(() => {
    // Whoever asked has stopped waiting, so nothing is read for them either
    if (callHasEnded()) throw new CallEndedError();
    return run();
  });
  const key = person ?? 'everybody';
  const ended: Promise<unknown> = turn
    .catch(() => undefined)
    .then(() => {
      if (last.get(key) === ended) last.delete(key);
    });
  last.set(key, ended);
  return turn;
}

/**
 * Whether a call has to wait for the others. Reads and the previews of plans,
 * requests and deletes do not. Nor does clocking in or out now, which records the moment of
 * the call. The other previews wait too, and show what the call before has made.
 */
export function waitsItsTurn(args: {
  action: string;
  confirm?: boolean;
  confirmation_token?: string;
  date?: string;
  time?: string;
}): boolean {
  if (args.action === 'clock_in' || args.action === 'clock_out') {
    return args.date !== undefined || args.time !== undefined;
  }
  // Without it, a delete only asks
  if (args.action === 'delete') return args.confirm === true;
  return ['create', 'update'].includes(args.action) || args.confirmation_token !== undefined;
}
