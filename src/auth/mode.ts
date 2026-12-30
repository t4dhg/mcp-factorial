/**
 * Which credential a request uses, and so who Factorial records as its author.
 *
 * A company API key acts as the company: Factorial has no person to record a
 * write under. A user login (OAuth authorization code flow) acts as the
 * employee who logged in. Writes prefer the login, because a write that is
 * recorded under somebody else is worse than a write that does not happen.
 */

import { ConfigurationError, FactorialError } from '../errors.js';
import { LoginUnseenError, readStoredLogin, type StoredLogin } from './token-store.js';

export type AuthMode = 'auto' | 'api_key' | 'oauth';

/** The command a person runs to log in, as it appears in every message */
export const LOGIN_COMMAND = 'npx -y @t4dhg/mcp-factorial login';

/** No usable login: the person has to run the login command */
export class LoginRequiredError extends FactorialError {
  constructor(message: string) {
    super(message, { isRetryable: false });
    this.name = 'LoginRequiredError';
  }
}

/**
 * FACTORIAL_AUTH_MODE: `auto` (default) writes with a login when one is stored
 * and with the API key otherwise; `api_key` ignores any login; `oauth` never
 * writes with the API key.
 */
export function getAuthMode(): AuthMode {
  const raw = process.env.FACTORIAL_AUTH_MODE?.trim().toLowerCase();
  if (raw === undefined || raw === '') return 'auto';
  if (raw === 'auto' || raw === 'api_key' || raw === 'oauth') return raw;
  throw new ConfigurationError(
    `FACTORIAL_AUTH_MODE must be auto, api_key or oauth, got "${process.env.FACTORIAL_AUTH_MODE}".`
  );
}

/**
 * The stored login this process may use; undefined in api_key mode or when there
 * is none. With an API key a read also goes on when nobody can see whether there
 * is one; `writeActor` does not.
 */
export function getUserLogin(): StoredLogin | undefined {
  if (getAuthMode() === 'api_key') return undefined;
  try {
    return readStoredLogin();
  } catch (error) {
    if (error instanceof LoginUnseenError && process.env.FACTORIAL_API_KEY) return undefined;
    throw error;
  }
}

/**
 * The login that reads are made with; undefined when they use the API key,
 * which sees the whole company where a user token sees only what that user may.
 */
export function readLogin(): StoredLogin | undefined {
  return process.env.FACTORIAL_API_KEY ? undefined : getUserLogin();
}

/**
 * Whose answers may be kept together: what one person was allowed to read may
 * not answer the next. A new login of the same person counts as another one,
 * because it can allow less.
 */
export function readerKey(): string {
  try {
    const login = readLogin();
    return login
      ? `login ${login.employee_id} of ${login.api_origin ?? ''} at ${login.obtained_at}`
      : 'key';
  } catch {
    // The request says what is wrong with the settings or the login file
    return 'unreadable';
  }
}

/** Which login it is. Refreshing keeps it; logging in makes another, also for the same person */
export const loginKey = (login?: StoredLogin): string =>
  login ? JSON.stringify([login.employee_id, login.client_id, login.obtained_at]) : 'none';

export const loginChanged = (): FactorialError =>
  new FactorialError(
    'The Factorial login of this server changed while this request was being made. It was not ' +
      'carried out, because it would have been made with another login than it began with.'
  );

export type WriteActor = { kind: 'user'; login: StoredLogin } | { kind: 'company' };

/**
 * Who the next write will be recorded under.
 *
 * @throws LoginRequiredError in oauth mode when nobody has logged in
 * @throws ConfigurationError when nobody can see whether there is a login: with
 *   the API key the write would go out under the company
 */
export function writeActor(): WriteActor {
  const mode = getAuthMode();
  if (mode === 'api_key') return { kind: 'company' };
  let login: StoredLogin | undefined;
  try {
    login = readStoredLogin();
  } catch (error) {
    if (!(error instanceof LoginUnseenError)) throw error;
    throw new ConfigurationError(
      `${error.message} Nothing was written, because it could be recorded under the wrong account.` +
        (mode === 'auto'
          ? ' To write with the API key and without a login, set FACTORIAL_AUTH_MODE=api_key.'
          : '')
    );
  }
  if (login) return { kind: 'user', login };
  if (mode === 'oauth') {
    throw new LoginRequiredError(
      'FACTORIAL_AUTH_MODE is oauth and nobody has logged in, so nothing can be written. ' +
        `Run \`${LOGIN_COMMAND}\` in a terminal, then try again. Nothing was written.`
    );
  }
  return { kind: 'company' };
}

/** FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS=true, and nothing looser */
export function companyKeyApprovalsAllowed(): boolean {
  return process.env.FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS?.trim().toLowerCase() === 'true';
}
