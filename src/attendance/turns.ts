/**
 * One write about a person's attendance, a leave or another record, after another
 *
 * A write reads what is there, compares it with what was confirmed, and then
 * sends. Two calls that run at the same time both read before either has sent,
 * so two confirmations of one plan would write it twice. In turn, the second
 * one reads what the first one wrote.
 */

import { callHasEnded } from '../auth/attribution.js';
import { CallEndedError } from '../errors.js';
import { type Id } from '../utils.js';

type Turns<K> = Map<K, Promise<unknown>>;

/** The last call that waits or runs, for each person, and for everybody */
const last: Turns<Id> = new Map();

/** The same for leave, by the leave, or by the person that a new one is for */
const lastOfLeave: Turns<string> = new Map();

/** The same for clocking in or out now, by the person */
const lastOfClock: Turns<Id> = new Map();

/** The same for any other record, see src/tools/one-at-a-time.ts */
const lastOfRecord: Turns<string> = new Map();

/** Run it as the last of `key` when the last of each of `earlier` has ended, however it ended */
function after<K, T>(turns: Turns<K>, earlier: K[], key: K, run: () => Promise<T>): Promise<T> {
  const before = earlier.map(one => turns.get(one) ?? Promise.resolve());
  const turn = Promise.all(before).then(() => {
    // Whoever asked has stopped waiting, so nothing is read for them either
    if (callHasEnded()) throw new CallEndedError();
    return run();
  });
  const ended: Promise<unknown> = turn
    .catch(() => undefined)
    .then(() => {
      if (turns.get(key) === ended) turns.delete(key);
    });
  turns.set(key, ended);
  return turn;
}

/**
 * Run it when every earlier one about this person has ended.
 * One whose person is not known yet comes after, and before, those of everybody.
 */
export function inTurn<T>(person: Id | undefined, run: () => Promise<T>): Promise<T> {
  const about = person === undefined ? [...last.keys()] : [person, 'everybody' as const];
  return after(last, about, person ?? 'everybody', run);
}

/**
 * The same for an action of `factorial_time_off`: a new leave after the others
 * of that person, and a change or a decision after the others about that leave.
 * A read waits for nothing. A question waits, and shows what the call before made.
 */
export function inTurnOfLeave<T>(
  args: { action: string; id?: Id; employee_id?: Id },
  run: () => Promise<T>
): Promise<T> {
  const key =
    args.action === 'create'
      ? `person ${args.employee_id}`
      : ['update', 'cancel', 'approve', 'reject'].includes(args.action)
        ? `leave ${args.id}`
        : undefined;
  return key === undefined ? run() : after(lastOfLeave, [key], key, run);
}

/**
 * The same for clocking in or out now: after the others of that person that
 * record the moment of their call, and after nothing else, which can be long.
 * The caller takes the moment before it waits.
 */
export const inTurnOfClock = <T>(person: Id | undefined, run: () => Promise<T>): Promise<T> =>
  person === undefined ? run() : after(lastOfClock, [person], person, run);

/** The same for a creation or an update of another record. Without one it waits for nothing. */
export const inTurnOfRecord = <T>(record: string | undefined, run: () => Promise<T>): Promise<T> =>
  record === undefined ? run() : after(lastOfRecord, [record], record, run);

/**
 * Whether a call has to wait for the others. Reads and the previews of plans,
 * requests and deletes do not. Nor does clocking in or out now, which records the moment of
 * the call and waits in `inTurnOfClock`. The other previews wait too, and show what the call before has made.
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
