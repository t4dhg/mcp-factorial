/**
 * HTTP client with retry logic for MCP FactorialHR
 *
 * Implements exponential backoff retry for transient failures.
 */

import { isDeepStrictEqual } from 'node:util';
import { credentialedFetch } from './credentialed-fetch.js';
import { getRequestSettings, debug, endpointUrl, getApiKey } from './config.js';
import {
  getUserLogin,
  LOGIN_COMMAND,
  loginChanged,
  LoginRequiredError,
  readLogin,
  writeActor,
} from './auth/mode.js';
import { getUserAccessToken } from './auth/user-token.js';
import { cache, unknownOutcome } from './cache.js';
import {
  assertCallLogin,
  callHasEnded,
  noteUnknownWrite,
  noteWriteMade,
  noteWrite,
} from './auth/attribution.js';
import {
  CallEndedError,
  ConfigurationError,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  RateLimitError,
  ServerError,
  TimeoutError,
  NetworkError,
  ValidationError,
  ConflictError,
  HttpError,
  RedirectError,
  quote,
  sentenceIn,
  withoutNumbersOf,
  withReason,
  UnprocessableEntityError,
  FactorialError,
  isRetryableError,
  formatValidationErrors,
  isRecord,
} from './errors.js';
import type { StoredLogin } from './auth/token-store.js';
import { type Id } from './utils.js';

/**
 * HTTP methods supported by the client
 */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Request options for the HTTP client
 */
/** A query parameter value; arrays are sent as repeated `key[]=value` pairs */
export type QueryParamValue =
  string | number | boolean | undefined | Array<string | number | boolean>;

export interface RequestOptions {
  /** Query parameters */
  params?: Record<string, QueryParamValue>;
  /** Request timeout in milliseconds (overrides default) */
  timeout?: number;
  /** Maximum retry attempts (overrides default) */
  maxRetries?: number;
  /** Skip retry logic */
  noRetry?: boolean;
}

/**
 * Extended options for write operations (POST, PUT, PATCH, DELETE)
 */
export interface WriteRequestOptions extends RequestOptions {
  /** HTTP method */
  method?: HttpMethod;
  /** Request body (will be JSON serialized) */
  body?: Record<string, unknown>;
  /** Idempotency key for safe retries */
  idempotencyKey?: string;
  /**
   * What the answer leaves open about this write, if anything. Then nobody
   * knows what became of it, and it is not called recorded.
   */
  doubt?: (answer: unknown) => string | false;
}

/**
 * Sleep for a given number of milliseconds
 */
export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Calculate delay for exponential backoff
 * @param attempt - Current attempt number (1-based)
 * @param baseDelay - Base delay in milliseconds
 * @returns Delay in milliseconds with jitter
 */
function getBackoffDelay(attempt: number, baseDelay = 1000): number {
  const exponentialDelay = baseDelay * Math.pow(2, attempt - 1);
  const maxDelay = 10000; // Cap at 10 seconds
  const delay = Math.min(exponentialDelay, maxDelay);
  // Add jitter (±20%)
  const jitter = delay * 0.2 * (Math.random() * 2 - 1);
  return Math.round(delay + jitter);
}

/** The longest wait before another attempt. Many clients give a tool one minute. */
const LONGEST_WAIT_MS = 30_000;

/** The seconds a 429 asks to wait, said as a number or as the moment to wait for */
export function retryAfterSeconds(response: Response): number | undefined {
  const said = response.headers.get('Retry-After') ?? '';
  const seconds = /^[a-z]{3}, /i.test(said)
    ? Math.ceil((Date.parse(said) - Date.now()) / 1000)
    : /^\d+$/.test(said)
      ? Number(said)
      : 0;
  return seconds > 0 ? seconds : undefined;
}

/**
 * How long to wait before the next attempt, or undefined when Factorial asks
 * for so long that the caller should be told instead of kept waiting.
 */
export function getRetryDelay(attempt: number, retryAfter?: number): number | undefined {
  const delay = retryAfter === undefined ? getBackoffDelay(attempt) : retryAfter * 1000;
  return delay > LONGEST_WAIT_MS ? undefined : delay;
}

/**
 * Build URL with query parameters
 */
function buildUrl(endpoint: string, params?: Record<string, QueryParamValue>): string {
  const url = endpointUrl(endpoint);

  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      if (value === undefined || value === null) return;
      if (Array.isArray(value)) {
        // Factorial expects Rails-style arrays: employee_ids[]=1&employee_ids[]=2
        const name = key.endsWith('[]') ? key : `${key}[]`;
        for (const item of value) url.searchParams.append(name, String(item));
        return;
      }
      url.searchParams.append(key, String(value));
    });
  }

  return url.toString();
}

/**
 * Parse error response body
 */
function parseErrorBody(errorText: string): unknown {
  try {
    return JSON.parse(errorText);
  } catch {
    return null;
  }
}

/**
 * Pull a quotable sentence out of an error body. Factorial uses these shapes:
 * `{errors: {errors: [...]}}` for DTO validation, `{errors: [...]}` for missing
 * resources, and `{errors: "..."}` or `{message: "..."}` elsewhere. `{title, detail}` is what the
 * standard for errors of an API asks for (RFC 9457). A title alone is no reason,
 * and neither is a detail beside an ID: a record can have them.
 */
export function extractApiMessage(body: unknown, whole = body): string | undefined {
  const sentence = sentenceOf(body);
  return sentence && withoutNumbersOf(whole)(sentence);
}

function sentenceOf(body: unknown): string | undefined {
  if (body === null || typeof body !== 'object') return undefined;
  const said = body as Partial<
    Record<'errors' | 'message' | 'error' | 'error_description' | 'detail', unknown>
  >;
  // What a record itself says was written by somebody; its errors are Factorial's
  const record: typeof said = isRecord(body) ? { errors: said.errors } : said;
  if (typeof record.message === 'string' && record.message !== '') return record.message;
  if (typeof record.error === 'string' && record.error !== '') {
    // The code of an OAuth error, and beside it what it means here (RFC 6750)
    const { error, error_description: means } = record;
    return typeof means === 'string' && means.trim() !== '' ? `${error}: ${means}` : error;
  }
  const errors = record.errors;
  if (typeof errors === 'string' && errors.trim() !== '') return errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const [first] = errors as unknown[];
    if (typeof first === 'string') return first;
    return first && isRecord(first) ? undefined : sentenceIn(first);
  }
  if (errors !== null && typeof errors === 'object') {
    const nested = (errors as { errors?: unknown }).errors;
    if (Array.isArray(nested) && typeof nested[0] === 'string') return nested[0];
  }
  return 'id' in body || 'uuid' in body ? undefined : sentenceIn(record);
}

/** The reason in the body of an error, which may be a short text and not JSON */
export function reasonInText(body: string): string | undefined {
  const text = body.trim();
  const parsed: unknown = parseErrorBody(text);
  // The body of an error can be the list of errors itself. In an answer that is
  // no error a list holds records, and its first text is not what went wrong.
  const said: unknown = Array.isArray(parsed) ? { errors: parsed } : parsed;
  // A page of a proxy or a whole record is no reason
  return (
    extractApiMessage(said, parsed) ??
    (/^[^<{[]{1,200}$/.test(text) ? withoutNumbersOf(null)(text) : undefined)
  );
}

/**
 * The credential one request carries.
 *
 * A company API key acts as the company; a user token acts as the employee who
 * logged in, and Factorial records what it writes under that employee.
 */
type Credential =
  | { kind: 'company'; headers: Record<string, string> }
  | { kind: 'user'; token: string; login: StoredLogin; headers: Record<string, string> };

async function userCredential(rejected?: string, after?: string): Promise<Credential> {
  const login = getUserLogin();
  const token = await getUserAccessToken({ rejected, after });
  if (!login) throw loginChanged(); // Somebody logged in just now
  return { kind: 'user', token, login, headers: { Authorization: `Bearer ${token}` } };
}

/**
 * Choose the credential for a request.
 *
 * A write goes out as the logged-in user whenever there is a login, and a
 * login that cannot be refreshed is an error: a write never falls back to the
 * API key, because that would record it under the company without anyone
 * having chosen that. A read uses the API key when there is one, since the key
 * sees the whole company and a user token sees only what that user may.
 *
 * @param rejected - a user token the API has just refused with a 401
 * @param after - the user token that an earlier attempt of this request carried
 */
async function credentialFor(
  method: HttpMethod,
  rejected?: string,
  after?: string
): Promise<Credential> {
  if (rejected !== undefined) return userCredential(rejected);
  // A read with the API key is the same read, whoever has logged in or out
  if ((method !== 'GET' || !process.env.FACTORIAL_API_KEY) && !getUserLogin()) {
    assertCallLogin();
    if (after !== undefined) throw loginChanged();
  }
  if (method !== 'GET') {
    // Throws in oauth mode when nobody has logged in.
    if (writeActor().kind === 'user') return userCredential(undefined, after);
    return { kind: 'company', headers: { 'x-api-key': getApiKey() } };
  }
  if (readLogin()) return userCredential(undefined, after);
  return { kind: 'company', headers: { 'x-api-key': getApiKey() } };
}

/**
 * Refuse a credential that cannot be a header, for example a key pasted with a
 * line break in it. fetch would refuse it too, with an error that repeats it.
 */
export function assertSendable(credential: Pick<Credential, 'kind' | 'headers'>): void {
  try {
    new Headers(credential.headers);
  } catch {
    throw new ConfigurationError(
      `${credential.kind === 'user' ? 'The token of your login' : 'FACTORIAL_API_KEY'} holds a ` +
        'character that cannot be sent, such as a line break. Nothing was sent.'
    );
  }
}

/**
 * Handle HTTP response and throw appropriate errors
 */
async function handleResponse<T>(
  response: Response,
  endpoint: string,
  method: HttpMethod = 'GET',
  credential: Credential['kind'] = 'company'
): Promise<T> {
  if (response.ok) {
    // Handle 204 No Content (common for DELETE operations)
    if (response.status === 204) {
      return undefined as T;
    }
    const data = (await response.json().catch((error: unknown) => {
      // The parser's own message quotes the body, which can hold a record
      if (!(error instanceof SyntaxError)) throw error;
      throw new Error("Factorial's answer could not be read: it is not JSON.");
    })) as T;
    debug('Response received', { endpoint, method, status: response.status });
    return data;
  }

  // The status alone says that it was refused, also when the text never arrives
  const errorText = await response.text().catch(() => '');
  const errorData = parseErrorBody(errorText);
  const validationBody = errorData as {
    errors?: Record<string, string[]>;
    message?: string;
  } | null;
  const reason = reasonInText(errorText);

  // The text can quote what was sent or a stored value. The caller gets it in
  // the error; the log gets the names of the fields it is about.
  debug(`API error (${response.status})`, {
    endpoint,
    method,
    fields: Object.keys(validationBody?.errors ?? {}).map(field => quote(field)),
  });

  // Said first, so that the text of Factorial is not taken for one of this server
  const refused = `Factorial refused this request (HTTP ${response.status}).`;

  // The path of one record ends with its ID
  const ofOneRecord =
    ['GET', 'DELETE'].includes(method) && /\d/.test(endpoint.split('?')[0].split('/').pop() ?? '');

  switch (response.status) {
    case 400:
      throw new ValidationError(
        endpoint,
        // Locations, folders and candidates are among those that answer a read with 400 and not 404
        `${refused} ${ofOneRecord ? `For some kinds of record ${method === 'GET' ? 'it answers so' : 'a read is answered so'} when none has this ID, so check the ID. ` : ''}${formatValidationErrors(validationBody, reason)}`,
        { raw: errorData }
      );
    case 401:
      throw new AuthenticationError(endpoint, undefined, reason);
    case 403:
      throw new AuthorizationError(
        endpoint,
        reason,
        { raw: errorData },
        credential,
        method === 'GET'
      );
    case 404:
      throw new NotFoundError(
        endpoint,
        undefined,
        reason,
        method === 'POST',
        method === 'GET' && !ofOneRecord
      );
    case 409:
      throw new ConflictError(
        endpoint,
        // The advice first: a long reason is cut at its end
        withReason(
          `${refused} It conflicts with what is on record. Read what is there before you try again.`,
          reason
        )
      );
    case 410:
      throw new HttpError(
        response.status,
        endpoint,
        withReason(`${refused} What was asked for is no longer there.`, reason)
      );
    case 422:
      throw new UnprocessableEntityError(
        endpoint,
        `${refused} ${formatValidationErrors(validationBody, reason)}`,
        { raw: errorData }
      );
    case 429:
      throw new RateLimitError(endpoint, retryAfterSeconds(response), undefined, reason);
    default:
      if (response.status >= 500) {
        throw new ServerError(response.status, endpoint, reason);
      }
      throw new HttpError(
        response.status,
        endpoint,
        withReason(`FactorialHR API error (${response.status}).`, reason)
      );
  }
}

/**
 * Keys that carry a Factorial resource identifier: `id`, `ids`, `*_id`, `*_ids`.
 */
const IDENTIFIER_KEY = /^(id|ids|.+_id|.+_ids)$/;

/**
 * Serialise identifiers in a request body as strings.
 *
 * Since API version 2026-07-01 Factorial types every `id` and `*_id` field as a
 * string in request payloads as well as in responses (see
 * https://apidoc.factorialhr.com/changelog/string-migration-of-resource-identifiers).
 * The tools still accept numeric identifiers from callers, so numbers (and
 * arrays of numbers) under identifier keys are converted here, at the HTTP
 * boundary, before the body is sent. Nested objects and arrays are handled;
 * everything else is passed through untouched.
 */
export function stringifyIdentifiers(value: unknown, key?: string): unknown {
  if (Array.isArray(value)) {
    return value.map(item => stringifyIdentifiers(item, key));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        stringifyIdentifiers(v, k),
      ])
    );
  }
  if (typeof value === 'number' && key !== undefined && IDENTIFIER_KEY.test(key)) {
    return String(value);
  }
  return value;
}

/**
 * Make an HTTP request with retry logic
 * Supports both read (GET) and write (POST, PUT, PATCH, DELETE) operations
 */
export async function factorialRequest<T>(
  endpoint: string,
  options: WriteRequestOptions = {}
): Promise<T> {
  const config = getRequestSettings();
  const method = options.method ?? 'GET';
  const url = buildUrl(endpoint, options.params);
  const timeout = options.timeout ?? config.timeout;
  const body = options.body ? JSON.stringify(stringifyIdentifiers(options.body)) : undefined;

  // Write operations should not retry by default (except with idempotency key)
  const defaultMaxRetries = method === 'GET' ? config.maxRetries : options.idempotencyKey ? 2 : 1;
  const maxRetries = options.noRetry ? 1 : (options.maxRetries ?? defaultMaxRetries);

  debug(`${method} ${url}`);

  let lastError: Error | undefined;
  // A user token Factorial has refused. Set once: the request is retried a
  // single time with a fresh token, as Factorial's own guidance says.
  let rejectedToken: string | undefined;
  let sentAs: StoredLogin | undefined;
  let userToken: string | undefined;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    // Asked before the login is renewed too, which a server that is ending does not do
    if (method !== 'GET' && callHasEnded()) {
      // After an attempt that may have been carried out, that error stands
      lastError ??= new CallEndedError();
      break;
    }
    // Resolved outside the timed section: a token refresh is its own request.
    let credential: Credential;
    try {
      credential = await credentialFor(method, rejectedToken, userToken);
    } catch (error) {
      if (method === 'GET' || !callHasEnded()) throw error;
      lastError ??= new CallEndedError();
      break;
    }
    if (credential.kind === 'user') userToken = credential.token;
    assertSendable(credential);
    sentAs = credential.kind === 'user' ? credential.login : undefined;
    if (method !== 'GET') {
      if (callHasEnded()) {
        lastError ??= new CallEndedError();
        break;
      }
      noteWrite();
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    try {
      // Build headers
      const headers: Record<string, string> = {
        ...credential.headers,
        Accept: 'application/json',
      };

      // Add Content-Type for requests with body
      if (options.body) {
        headers['Content-Type'] = 'application/json';
      }

      // Add idempotency key header for write operations
      if (options.idempotencyKey) {
        headers['Idempotency-Key'] = options.idempotencyKey;
      }

      const response = await credentialedFetch(url, {
        method,
        headers,
        body,
        signal: controller.signal,
      });

      const result = await handleResponse<T>(response, endpoint, method, credential.kind);
      if (method !== 'GET' && carriesError(result)) {
        // Not one of our own error classes, so the outcome counts as unknown
        throw new Error(
          withReason(
            'Factorial accepted the request, but its answer holds an error.',
            reasonIn(result)
          )
        );
      }
      // Not one of our own error classes either
      const doubt = method !== 'GET' && options.doubt?.(unwrapRecord(result));
      if (doubt) throw new Error(doubt);
      if (method !== 'GET') noteWriteMade(sentAs);
      return result;
    } catch (error) {
      // A 401 means the request was not carried out, so repeating it is safe
      // for a write too. It does not count against the retry budget.
      if (error instanceof AuthenticationError && credential.kind === 'user') {
        if (rejectedToken === undefined) {
          rejectedToken = credential.token;
          attempt -= 1;
          continue;
        }
        throw new LoginRequiredError(
          'Factorial rejected your login (HTTP 401), and a freshly refreshed token as well. ' +
            `Run \`${LOGIN_COMMAND}\` in a terminal to log in again, then try again.`
        );
      }

      // Convert abort to timeout error
      if (error instanceof Error && error.name === 'AbortError') {
        lastError = new TimeoutError(timeout, endpoint);
      } else if (error instanceof TypeError && error.cause) {
        const { code } = error.cause as { code?: string };
        lastError = new NetworkError(
          `Could not reach Factorial${code ? ` (${code})` : ''}. Please try again.`,
          error
        );
      } else if (error instanceof Error) {
        lastError = error;
      } else {
        lastError = new NetworkError('An unexpected network error occurred');
      }

      // Only retry writes if idempotent and retryable
      const canRetryWrite = method === 'GET' || options.idempotencyKey;
      const shouldRetry = attempt < maxRetries && isRetryableError(lastError) && canRetryWrite;
      const delay = shouldRetry
        ? getRetryDelay(
            attempt,
            lastError instanceof RateLimitError ? lastError.retryAfter : undefined
          )
        : undefined;

      if (delay !== undefined) {
        debug(`Retry attempt ${attempt}/${maxRetries} after ${delay}ms`, {
          error: lastError.name,
        });
        await sleep(delay);
      } else {
        break;
      }
    } finally {
      // Only now: the body can stop arriving after the headers have
      clearTimeout(timeoutId);
    }
  }

  if (lastError && method !== 'GET' && !wasRefused(lastError)) {
    noteUnknownWrite(sentAs);
    throw unknownOutcome(lastError);
  }
  // The record can be another one than what was read before, or gone
  if (method !== 'GET') cache.clear();
  throw lastError ?? new NetworkError('Request failed after all retries');
}

/** Failures of a connection that was never made, so nothing was sent */
function wasNotSent(error: Error): boolean {
  const { code = '', syscall } = ((error.cause as Error | undefined)?.cause ?? {}) as {
    code?: string;
    syscall?: string;
  };
  // These two can also end a connection that was in use
  if (code === 'ENETUNREACH' || code === 'EHOSTUNREACH') return syscall === 'connect';
  return ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(code);
}

/** Whether a failed write certainly changed nothing */
function wasRefused(error: Error): boolean {
  if (error instanceof ServerError || error instanceof TimeoutError) return false;
  if (error instanceof NetworkError) return wasNotSent(error);
  // Factorial, or a server before it, gave up waiting: it can have the whole request
  if (error instanceof HttpError && error.statusCode === 408) return false;
  // After 301 to 303 the write may have been carried out; 307 and 308 say it was not
  if (error instanceof RedirectError) return error.statusCode >= 307;
  // Any other error of ours is an answer of Factorial that refuses the request.
  // The rest is what fetch or the JSON parser threw.
  return error instanceof FactorialError;
}

/**
 * Wrapper type for paginated API responses
 */
export interface ApiResponse<T> {
  data: T;
}

/**
 * Pagination block Factorial attaches to every list response. Verified live on
 * 2026-09-06 on API 2026-07-01: `has_next_page`, `has_previous_page`, `total`
 * and `limit` are always present; the first page also carries `start_cursor`
 * and `end_cursor`; endpoints that return everything at once (shifts) say
 * `paginateable: false` with `limit: null`. There is no `current_page` or
 * `total_pages`.
 */
export interface ApiListMeta {
  has_next_page?: boolean;
  has_previous_page?: boolean;
  total?: number;
  limit?: number | null;
  paginateable?: boolean;
  start_cursor?: string;
  end_cursor?: string;
}

/**
 * Wrapper type for list API responses
 */
export interface ApiListResponse<T> {
  data: T[];
  meta?: ApiListMeta;
}

/** One page of a list endpoint, with the pagination block the API sent */
export interface ApiPage<T> {
  data: T[];
  meta?: ApiListMeta;
}

/**
 * Safety cap on the exhaustive read. At 100 items a page this is 100,000
 * records, far beyond any real query this server makes; it exists so that an
 * endpoint that never turns `has_next_page` off cannot spin forever.
 */
export const MAX_LIST_PAGES = 1000;

/**
 * Extract a single record from a response.
 *
 * Factorial returns single records at the top level: `GET /{resource}/{id}`
 * and every `POST`, `PUT` and `PATCH` respond with the record itself, and only
 * list endpoints wrap their payload as `{ data: [...], meta: {...} }`. This was
 * verified live on 2026-09-06 on API 2026-07-01 and the reference agrees. The
 * `{ data: record }` envelope is still accepted so that a tenant or version
 * that does wrap single records keeps working.
 */
export function unwrapRecord<T>(response: unknown): T {
  if (
    response !== null &&
    typeof response === 'object' &&
    !Array.isArray(response) &&
    'data' in response
  ) {
    const inner = response.data;
    if (inner !== null && typeof inner === 'object' && !Array.isArray(inner)) {
      return inner as T;
    }
  }
  return response as T;
}

const filled = (value: unknown): boolean =>
  Boolean(value) && (typeof value !== 'object' || Object.keys(value as object).length > 0);

/**
 * Whether an answer with a status of success carries an error all the same:
 * itself, in the record it wraps, or in one of the records it lists. An
 * `errors` that is not empty says so in each of these places. A record can have
 * a field with the name `error` or `message`, so an answer with an ID, or a
 * listed record, is not judged by those. Beside records, `error` counts and
 * `message` does not.
 */
function carriesError(answer: unknown): boolean {
  if (answer === null || typeof answer !== 'object') return false;
  if (Array.isArray(answer)) {
    return answer.some(item => filled((item as { errors?: unknown } | null)?.errors));
  }
  const { errors, error, message, id, data } = answer as Record<string, unknown>;
  if (filled(errors)) return true;
  if ((id ?? null) !== null) return false;
  if (typeof data === 'object' && filled(data)) return filled(error) || carriesError(data);
  return filled(error) || filled(message);
}

/**
 * The reference answers a deletion with the record that was deleted. An answer
 * that names another one does not say what happened to this one.
 */
function namesAnother(answer: unknown, endpoint: string): string | false {
  const asked = endpoint.split('/').pop();
  return (
    isOther(answer, asked) &&
    `Factorial's answer to the deletion of record ${asked} names another record.`
  );
}

/** Whether an answer is about another record than the one with this ID */
function isOther(answer: unknown, id: string | number | undefined): boolean {
  const answered = (answer as { id?: string | number } | null | undefined)?.id ?? null;
  return answered !== null && String(answered) !== String(id);
}

/** For `doubt`: an answer about another record does not say what happened to this one */
export const unlessOther = (id: Id, what: string) => (answer: unknown) =>
  isOther(answer, id) &&
  `Factorial accepted the request, but its answer is about another record than ${what} ${id}.`;

/** For `doubt`: every creation is answered with the new record, which has an ID */
const unlessCreated = (answer: unknown) =>
  ((answer as { id?: unknown } | null | undefined)?.id ?? null) === null &&
  'Factorial accepted the request, but its answer does not hold the new record.';

/** For `doubt`: an answer that names somebody else does not say what was recorded for this person */
export const unlessFor = (employeeId: Id) => (answer: unknown) => {
  const answered =
    (answer as { employee_id?: string | number } | null | undefined)?.employee_id ?? null;
  return (
    unlessCreated(answer) ||
    (answered !== null &&
      String(answered) !== String(employeeId) &&
      `Factorial accepted the request, but its answer is about another person than employee ${employeeId}.`)
  );
};

/** For `doubt`: the answer to a removal has to show what was removed */
export const unlessRemoved =
  (isShown: (answer: unknown) => boolean, what: string, check: string) =>
  (answer: unknown): string | false =>
    !isShown(answer) &&
    `Factorial accepted the request, but its answer does not show that ${what} was removed. ${check}.`;

/** Whether an answer that lists records has the one with this ID */
export const listsRecord = (id: Id) => (answer: unknown) =>
  Array.isArray(answer) &&
  answer.some((record: { id?: unknown } | null) => String(record?.id) === String(id));

/** What such an answer says about its error, wherever in it that is */
function reasonIn(answer: unknown): string | undefined {
  const { data, error } = (answer ?? {}) as { data?: unknown; error?: unknown };
  const failed = [answer, data].map(list =>
    Array.isArray(list) ? (list as unknown[]).find(item => carriesError([item])) : undefined
  );
  for (const part of [answer, error, data, ...failed]) {
    const reason = extractApiMessage(part, answer);
    if (reason) return reason;
  }
  return undefined;
}

/**
 * Read one record by the ID that ends the endpoint. An answer that is not that
 * record is an error: shown as the record it would be a false answer.
 */
export async function fetchOne<T>(endpoint: string, options?: RequestOptions): Promise<T> {
  const response = await factorialRequest<unknown>(endpoint, options);
  const record = unwrapRecord<{ id?: unknown } | null | undefined>(response);
  const asked = endpoint.split('/').pop();
  if (carriesError(response) || String(record?.id) !== asked) {
    throw new Error(
      withReason(
        `Factorial's answer for ${endpoint} does not hold record ${asked}, so it says nothing about it.`,
        reasonIn(response)
      )
    );
  }
  return record as T;
}

/**
 * The paging block of a list answer, in the forms that the code compares: a total
 * written as text is a number, and a value that says nothing is left out.
 */
function metaOf(meta: ApiListMeta | null | undefined): ApiListMeta | undefined {
  if (!meta) return undefined;
  const { total, has_next_page: more, ...rest } = meta as Record<string, unknown>;
  const count = typeof total === 'string' && /^\d+$/.test(total) ? Number(total) : total;
  const next = more === 'true' ? true : more === 'false' ? false : more;
  return {
    ...rest,
    ...(typeof count === 'number' && { total: count }),
    ...(typeof next === 'boolean' && { has_next_page: next }),
  };
}

/** What a page holds when no limit is asked for */
const PAGE_SIZE = 100;

/**
 * Whether a page follows, when Factorial does not say it: the total tells it, and
 * without a total a page that is exactly full may have another after it.
 */
function mayHaveMore(read: number, batch: number, size: number, total?: number): boolean {
  if (batch === 0) return false;
  return total === undefined ? batch === size : read < total;
}

/**
 * The records in the answer of a list endpoint. Factorial answers some empty
 * lists with `{ "errors": null }`. Any other answer without a list says
 * nothing about how many records there are, so it is never read as none.
 */
function listIn<T>(response: unknown, endpoint: string): ApiPage<T> {
  const answer = (Array.isArray(response) ? { data: response } : (response ?? {})) as {
    data?: unknown;
    meta?: ApiListMeta;
    errors?: unknown;
  };
  const meta = metaOf(answer.meta);
  const failed = carriesError(response);
  if (Array.isArray(answer.data) && !failed) return { data: answer.data as T[], meta };
  const none = !failed && (answer.data ?? null) === null && answer.errors === null && !meta?.total;
  if (none && meta?.has_next_page !== true) return { data: [], meta };
  if (Array.isArray(answer.data)) {
    throw new Error(
      withReason(
        `Factorial's answer for ${endpoint} holds a list and an error, so the list may not be complete.`,
        reasonIn(response)
      )
    );
  }
  throw new Error(
    withReason(
      `Factorial's answer for ${endpoint} holds no list, so it does not say whether there are any records.`,
      reasonIn(response)
    )
  );
}

/**
 * Read exactly one page of a list endpoint and return it with its meta.
 * This is for user-facing pagers that expose page and limit to the caller.
 * Anything that needs the whole result set must use fetchList.
 */
export async function fetchPage<T>(
  endpoint: string,
  options?: RequestOptions
): Promise<ApiPage<T>> {
  const response = await factorialRequest<unknown>(endpoint, options);
  return listIn<T>(response, endpoint);
}

/**
 * Read a list endpoint exhaustively.
 *
 * Factorial pages list endpoints at 100 items by default and reports the
 * remainder in `meta.has_next_page`, so a single request silently truncates
 * anything longer than a page: a 249-day window of estimated_times came back
 * as the first 100 days and nothing else (found 2026-09-06). This follows
 * `has_next_page` until it is false. Filters in `options.params` travel with
 * every page; a caller-supplied `page` is where the read starts and a
 * caller-supplied `limit` is kept. Every list compared on 2026-12-29 said whether
 * a page follows. One that does not is read on while its total is not reached, or
 * without a total while its pages are exactly full. When the same full page comes again,
 * it is the whole list only if no answer so far speaks of pages.
 *
 * A list of several pages is read with `page` on every request, the first page
 * included. Without `page`, leaves and contract versions come in another order
 * (found 2026-12-29).
 *
 * A record added or removed between two pages moves the others, so one can be
 * read twice and another never. Such a list is read once more, and if it does
 * not add up again this throws. One change is not seen: a record removed and
 * another added between the same two pages leave the count and the ids right.
 * `meta.total` agreed with the records on every list compared on 2026-12-29,
 * with and without filters.
 */
export async function fetchList<T>(endpoint: string, options?: RequestOptions): Promise<T[]> {
  let read = await readAllPages<T>(endpoint, options);
  if (read.problem) {
    debug(`fetchList(${endpoint}): ${read.problem}, reading it again`);
    read = await readAllPages<T>(endpoint, options);
  }
  if (read.problem) {
    throw new Error(
      `The whole list could not be read from ${endpoint}: ${read.problem}. ` +
        'It may be changing at this moment. Try again once; if the same comes back, this list cannot be read in full.'
    );
  }
  return read.records;
}

/** Read every page once, and say what does not add up */
async function readAllPages<T>(
  endpoint: string,
  options?: RequestOptions
): Promise<{ records: T[]; problem?: string }> {
  const params = options?.params ?? {};
  const startPage = typeof params.page === 'number' && params.page > 0 ? params.page : 1;
  const records: T[] = [];
  const totals = new Set<number>();
  let page = startPage;
  // The first request goes out exactly as the caller built it, so an endpoint
  // that does not page never sees `page`.
  let numbered = params.page !== undefined;
  // Whether any answer so far spoke of pages: a later one can leave it out
  let hasPages = false;
  for (;;) {
    const response = listIn<T>(
      await factorialRequest<unknown>(
        endpoint,
        numbered ? { ...options, params: { ...params, page } } : options
      ),
      endpoint
    );
    const said = response.meta?.has_next_page;
    const read = records.length + response.data.length;
    const size = Number(response.meta?.limit) || Number(params.limit) || PAGE_SIZE;
    // Without a word about pages, the same page again means that it ignores the number
    const batch = response.data;
    const repeated =
      page > startPage &&
      said === undefined &&
      response.meta?.total === undefined &&
      isDeepStrictEqual(batch, records.slice(-batch.length));
    hasPages ||=
      said === true || response.meta?.total !== undefined || Number(response.meta?.limit) > 0;
    if (repeated) {
      // A list that has pages has more than the first of them
      return hasPages
        ? { records, problem: `page ${page} was the same as the page before it` }
        : { records };
    }
    const more =
      said ??
      // One that says it does not page holds everything
      (response.meta?.paginateable !== false &&
        mayHaveMore(read + (startPage - 1) * size, batch.length, size, response.meta?.total));
    if (!numbered && more) {
      // More than one page: start again with the page number. Some lists have
      // another order without it, and a first page in one order followed by
      // the rest in the other repeats some records and never reads others.
      numbered = true;
      continue;
    }
    records.push(...batch);
    if (response.meta?.total !== undefined) totals.add(response.meta.total);
    if (!more) break;
    if (batch.length === 0) return { records, problem: `page ${page} was empty and not the last` };
    page += 1;
    if (page - startPage >= MAX_LIST_PAGES) {
      throw new Error(
        `fetchList(${endpoint}): more than ${MAX_LIST_PAGES} pages, refusing to continue`
      );
    }
  }
  if (page > startPage) {
    debug(
      `fetchList(${endpoint}): read ${records.length} records across ${page - startPage + 1} pages`
    );
  }

  const ids = records
    .map(record => {
      // Job tree nodes have a uuid and no id
      const { id, uuid } = (record ?? {}) as { id?: unknown; uuid?: unknown };
      return id ?? uuid;
    })
    .filter(id => id !== undefined && id !== null);
  if (new Set(ids.map(String)).size < ids.length)
    return { records, problem: 'a record came twice' };
  if (totals.size > 1) return { records, problem: 'the number of records changed' };
  const [total] = totals;
  if (startPage === 1 && total !== undefined && total !== records.length) {
    return { records, problem: `${records.length} records came of ${total}` };
  }
  return { records };
}

// ============================================================================
// Write Operation Helpers
// ============================================================================

/**
 * Create a resource (POST request that is answered with the new record)
 */
export async function postOne<T>(
  endpoint: string,
  body: Record<string, unknown>,
  options?: Omit<WriteRequestOptions, 'method' | 'body'>
): Promise<T> {
  const response = await factorialRequest<unknown>(endpoint, {
    doubt: unlessCreated,
    ...options,
    method: 'POST',
    body,
  });
  return unwrapRecord<T>(response);
}

/**
 * Update a resource (PUT request expecting single item response)
 */
export async function putOne<T>(
  endpoint: string,
  body: Record<string, unknown>,
  options?: Omit<WriteRequestOptions, 'method' | 'body'>
): Promise<T> {
  const response = await factorialRequest<unknown>(endpoint, {
    ...options,
    method: 'PUT',
    body,
  });
  return unwrapRecord<T>(response);
}

/**
 * Partially update a resource (PATCH request expecting single item response)
 */
export async function patchOne<T>(
  endpoint: string,
  body: Record<string, unknown>,
  options?: Omit<WriteRequestOptions, 'method' | 'body'>
): Promise<T> {
  const response = await factorialRequest<unknown>(endpoint, {
    doubt: unlessOther(endpoint.slice(endpoint.lastIndexOf('/') + 1), 'record'),
    ...options,
    method: 'PATCH',
    body,
  });
  return unwrapRecord<T>(response);
}

/**
 * Delete a resource (DELETE request, typically returns 204 No Content)
 */
export async function deleteOne(
  endpoint: string,
  options?: Omit<WriteRequestOptions, 'method' | 'body'>
): Promise<void> {
  await factorialRequest<unknown>(endpoint, {
    doubt: answer => namesAnother(answer, endpoint),
    ...options,
    method: 'DELETE',
  });
}

/**
 * Perform a custom action on a resource (POST to action endpoint)
 * Used for actions like approve, reject, archive, etc.
 */
export async function postAction<T>(
  endpoint: string,
  body?: Record<string, unknown>,
  options?: Omit<WriteRequestOptions, 'method' | 'body'>
): Promise<T> {
  const response = await factorialRequest<unknown>(endpoint, {
    ...options,
    method: 'POST',
    body: body || {},
  });
  return unwrapRecord<T>(response);
}
