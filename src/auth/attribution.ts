/**
 * Telling the caller who Factorial records a write under.
 *
 * With a user login a write is the user's. With only a company API key it is
 * the company's: Factorial shows it under the key's account, and nothing in
 * the response says so. A person who asked for "my" approval to be recorded
 * would never find out it was not, so every preview and every result of a
 * company-key write says it, in one place, here.
 *
 * The count of writes is kept per tool call in an AsyncLocalStorage, so the
 * HTTP client can report a write without knowing which tool it is serving. The
 * same scope tells it when the client has ended the call, and the end of the
 * server which calls are writing.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import {
  getUserLogin,
  LOGIN_COMMAND,
  loginChanged,
  loginKey,
  LoginRequiredError,
  writeActor,
} from './mode.js';
import type { StoredLogin } from './token-store.js';

interface CallScope {
  companyWrites: number;
  /** Sent with the company API key, and nobody knows what became of them */
  unknownWrites: number;
  /** Aborted when the client ends the call, for example because it waited too long */
  signal?: AbortSignal;
  /** The login that the call began with, or the first one used when that could not be read */
  login?: string;
  /** Whether it has come to a write */
  writes?: boolean;
}

const callScope = new AsyncLocalStorage<CallScope>();

/** Called by the HTTP client after a write made with the company API key succeeded */
export function noteCompanyKeyWrite(): void {
  const scope = callScope.getStore();
  if (scope) scope.companyWrites += 1;
}

/** Called by the HTTP client when it does not know what became of a write made with the company API key */
export function noteUnknownCompanyKeyWrite(): void {
  const scope = callScope.getStore();
  if (scope) scope.unknownWrites += 1;
}

/** Called when the answer to the last write turns out not to be readable, after it was noted as made */
export function doubtLastWrite(): void {
  const scope = callScope.getStore();
  // None was noted when a user login made it
  if (!scope || scope.companyWrites === 0) return;
  scope.companyWrites -= 1;
  scope.unknownWrites += 1;
}

/** The login that the tool call being served began with */
export const callLogin = (): string => callScope.getStore()?.login ?? '';

/** The tool calls being served, each until its answer is ready */
const calls = new Map<CallScope, Promise<unknown>>();
let ending = false;

/**
 * Whether the tool call that is being served may send nothing more: its client
 * has ended it, or the server is ending
 */
export function callHasEnded(): boolean {
  return ending || (callScope.getStore()?.signal?.aborted ?? false);
}

/** Called by the HTTP client before it sends a write */
export function noteWrite(): void {
  const scope = callScope.getStore();
  if (scope) scope.writes = true;
}

/** Whether the tool call that is being served has come to a write, so that its answer matters */
export const callHasWritten = (): boolean => callScope.getStore()?.writes ?? false;

/**
 * Called when the server ends: no other write is sent, and the calls that have
 * sent one can say what became of it, for as long as `limitMs`
 */
export async function finishWrites(limitMs: number): Promise<void> {
  ending = true;
  const writing = [...calls].filter(([scope]) => scope.writes).map(([, call]) => call);
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise(resolve => (timer = setTimeout(resolve, limitMs)));
  await Promise.race([Promise.allSettled(writing), limit]);
  clearTimeout(timer);
}

/**
 * Stops a request of a tool call whose login has changed since it began. What
 * was shown, asked and checked before was for the other one.
 */
export function assertCallLogin(login?: StoredLogin): void {
  const scope = callScope.getStore();
  if (!scope) return;
  scope.login ??= loginKey(login);
  if (scope.login !== loginKey(login)) throw loginChanged();
}

function loginAtStart(): string | undefined {
  try {
    return loginKey(getUserLogin());
  } catch {
    // The request says what is wrong with the settings or the login file
    return undefined;
  }
}

const HOW_TO_FIX =
  `To have writes recorded under your own user, log in once with \`${LOGIN_COMMAND}\` ` +
  'in a terminal.';

/** The sentence every write-capable tool description carries */
export const ATTRIBUTION_RULE =
  "Attribution: a write with a user login is recorded as that user's, one with a company API key " +
  "under the key's account, not under you, as the answer says: tell the user.";

/** Tools with no write action; every other tool gets ATTRIBUTION_RULE */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'factorial_discover',
  'factorial_contracts',
  'factorial_documents',
  'factorial_job_catalog',
  'factorial_payroll',
]);

/** What a client is told about a tool, so that it can ask before one that writes */
function annotationsFor(name: string): { readOnlyHint: boolean; destructiveHint?: boolean } {
  // Only reads Factorial, but its downloads write files on this computer.
  if (name === 'factorial_documents' && READ_ONLY_TOOLS.has(name))
    return { readOnlyHint: false, destructiveHint: false };
  if (READ_ONLY_TOOLS.has(name)) return { readOnlyHint: true };
  return { readOnlyHint: false, destructiveHint: true };
}

/**
 * What a confirmation step says about attribution: empty when the write will
 * be the logged-in user's.
 */
export function attributionPreviewNote(): string {
  let actor;
  try {
    actor = writeActor();
  } catch (error) {
    if (error instanceof LoginRequiredError) return `Attribution: ${error.message}`;
    throw error;
  }
  if (actor.kind === 'user') return '';
  return (
    'Attribution: this server is using a company API key, so Factorial will record this ' +
    `action under the company API key's account, not under you. ${HOW_TO_FIX}`
  );
}

function resultNotice(count: number, unknown: number, failed: boolean): string {
  // After an error nobody knows what was recorded, only who it would be under
  if (failed || count === 0) {
    return (
      "Attribution: Factorial records whatever this call changed under the company API key's account, " +
      `not under you, because this server is using a company API key. ${HOW_TO_FIX}`
    );
  }
  const what = count === 1 ? 'this action' : `these ${count} actions`;
  const rest =
    unknown > 0
      ? ` The same holds for ${unknown} more, if Factorial made ${unknown === 1 ? 'it' : 'them'}.`
      : '';
  return (
    `Attribution: Factorial recorded ${what} under the company API key's account, not ` +
    `under you, because this server is using a company API key.${rest} ${HOW_TO_FIX}`
  );
}

interface ToolResultLike {
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
  [key: string]: unknown;
}

type AnyHandler = (...handlerArgs: unknown[]) => unknown;

function withAttribution(handler: AnyHandler): AnyHandler {
  return (...handlerArgs: unknown[]) => {
    // The SDK gives the arguments, if the tool takes any, and then this
    const extra = handlerArgs.at(-1) as { signal?: AbortSignal } | undefined;
    const scope: CallScope = {
      companyWrites: 0,
      unknownWrites: 0,
      signal: extra?.signal,
      login: loginAtStart(),
    };
    const call = callScope.run(scope, async () => {
      const result = (await handler(...handlerArgs)) as ToolResultLike;
      const { companyWrites, unknownWrites } = scope;
      if (companyWrites + unknownWrites === 0 || !Array.isArray(result?.content)) return result;
      return {
        ...result,
        content: [
          ...result.content,
          {
            type: 'text',
            text: resultNotice(companyWrites, unknownWrites, result.isError === true),
          },
        ],
      };
    });
    calls.set(scope, call);
    const over = () => calls.delete(scope);
    call.then(over, over);
    return call;
  };
}

/**
 * Holds the reads of a resource or a prompt to the login that they began with.
 * A prompt also says who "you" are and goes on when a read fails, so it is not
 * given at all when the login is another one at its end.
 */
export function withLogin(handler: AnyHandler, compareAtEnd: boolean): AnyHandler {
  return (...handlerArgs: unknown[]) => {
    const login = loginAtStart();
    return callScope.run({ companyWrites: 0, unknownWrites: 0, login }, async () => {
      const result = await handler(...handlerArgs);
      const now = compareAtEnd ? loginAtStart() : login;
      // One that cannot be read is not known to be another
      if (login !== undefined && now !== undefined && now !== login) throw loginChanged();
      return result;
    });
  };
}

interface ToolRegistrar {
  // The SDK's own signature is generic per tool; this module only forwards it.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registerTool: (...registration: any[]) => any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registerPrompt?: (...registration: any[]) => any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registerResource?: (...registration: any[]) => any;
}

/**
 * Make every tool registered on `server` from now on carry the attribution
 * rule in its description and the attribution notice in its results, and tell
 * the client whether it writes. Resources and prompts are held to one login as
 * tools are. Call it before the first registration.
 */
export function installAttribution(server: ToolRegistrar): void {
  const register = server.registerTool.bind(server) as (...registration: unknown[]) => unknown;
  server.registerTool = (name: string, config: { description?: string }, handler: AnyHandler) => {
    const described = READ_ONLY_TOOLS.has(name)
      ? config
      : {
          ...config,
          description:
            `${(config.description ?? '').replace(/([^.])$/, '$1.')} ${ATTRIBUTION_RULE}`.trim(),
        };
    const annotated = { ...described, annotations: annotationsFor(name) };
    return register(name, annotated, withAttribution(handler));
  };
  for (const kind of ['registerPrompt', 'registerResource'] as const) {
    const add = server[kind]?.bind(server) as ((...registration: unknown[]) => unknown) | undefined;
    if (!add) continue;
    server[kind] = (...registration: unknown[]) => {
      const handler = registration.pop() as AnyHandler;
      return add(...registration, withLogin(handler, kind === 'registerPrompt'));
    };
  }
}
