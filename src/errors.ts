/**
 * Structured error types for MCP FactorialHR
 *
 * Provides a clear error hierarchy for better error handling and user messages.
 */

import { plainLine } from './utils.js';

/**
 * Base error class for all Factorial-related errors
 */
export class FactorialError extends Error {
  public readonly isRetryable: boolean;
  public readonly context?: Record<string, unknown>;

  constructor(
    message: string,
    options?: {
      isRetryable?: boolean;
      context?: Record<string, unknown>;
      cause?: Error;
    }
  ) {
    super(message);
    this.name = 'FactorialError';
    this.isRetryable = options?.isRetryable ?? false;
    this.context = options?.context;
    if (options?.cause) {
      this.cause = options.cause;
    }
  }
}

/**
 * A redirect that was not followed, because it would have sent credentials on
 */
export class RedirectError extends FactorialError {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'RedirectError';
  }
}

/** The longest reason quoted from an answer: a sentence, never a page or a record */
const LONGEST_REASON = 500;

/** The longest list of refused fields, each of which says what to correct */
const LONGEST_FIELD_LIST = 5000;

/** Every key, token and secret that this process has sent or been given, in each form it can come back in */
const sent = new Set<string>();

/** A shorter text is no real secret, and would blank out ordinary words */
const SHORTEST_SECRET = 8;

/**
 * A text inside something written in base64. What it looks like depends on how
 * many bytes stand before it, and its ends share a character with their neighbours.
 */
function inBase64(secret: string): string[] {
  return [0, 1, 2].map(before => {
    const bytes = Buffer.concat([Buffer.alloc(before), Buffer.from(secret)]);
    const whole = bytes.length - (bytes.length % 3);
    const rest = Math.floor(((bytes.length - whole) * 8) / 6);
    return bytes.toString('base64').slice([0, 2, 3][before], (whole / 3) * 4 + rest);
  });
}

/** Keep a key, token or secret out of every reason quoted from now on */
export function neverQuote(secret: string): void {
  if (secret.length < SHORTEST_SECRET || sent.has(secret)) return;
  const inAddress = encodeURIComponent(secret);
  const base64 = inBase64(secret);
  const hex = Buffer.from(secret).toString('hex');
  const forms = [
    secret,
    JSON.stringify(secret).slice(1, -1),
    inAddress,
    inAddress.replace(/%[0-9A-F]{2}/g, code => code.toLowerCase()),
    new URLSearchParams({ '': secret }).toString().slice(1),
    encodeURI(secret),
    encodeURIComponent(inAddress),
    hex,
    hex.toUpperCase(),
    ...base64,
    ...base64.map(text => text.replaceAll('+', '-').replaceAll('/', '_')),
  ];
  for (const form of forms) if (form.length >= SHORTEST_SECRET) sent.add(form);
}

/** A text without the credentials that this process knows */
export function withoutCredentials(text: string): string {
  // The longest first: one can be a part of another
  const longestFirst = [...sent].sort((a, b) => b.length - a.length);
  return longestFirst.reduce((told, secret) => told.replaceAll(secret, '[credential]'), text);
}

/** An address, up to what cannot be in one */
const ADDRESS = /(?<![^\s"'<>()[\]{},;])[^\s"'<>()[\]{},;@]+@[^\s"'<>()[\]{},;]*/g;

/** What can stand between two digits of one number, and not the day after it */
const BETWEEN = String.raw`(?! \d{4}-\d\d-\d\d)[ ()./–-]{0,2}`;

/**
 * A phone number with the prefix of a country, a Spanish identity number (DNI,
 * NIE) and an account number (IBAN). Their form says that they are about a
 * person, whatever the sentence is about: the ID of a record never looks so.
 * A lower-case letter after a space is one only when it is no word of its own.
 */
const NUMBER_BY_FORM = new RegExp(
  [
    String.raw`(?<!\w)(?:(?:\+ ?|00[ .-]?)34(?:${BETWEEN}\d){9}|(?:\+ ?|00(?=[1-9]\d?\d?[ .-]))[1-9](?:${BETWEEN}\d){7,14})\d*`,
    String.raw`(?:(?<![A-Za-z0-9])|(?<=\b(?:DNI|NIF|NIE)))(?:\d{8}|\d\d\.\d{3}\.\d{3}|[XYZxyz][ .-]?\d{7})(?:[.–-]?[A-Za-z]| [A-HJ-Z]| [b-df-hj-np-tv-xz])(?![A-Za-z0-9])`,
    String.raw`(?<![A-Za-z0-9])[Ee][Ss]\d\d(?:${BETWEEN}\d){10,20}\d*`,
    String.raw`(?<![A-Za-z0-9])(?!ID)[A-Z]{2}\d\d(?=(?:[ .–-]?[A-Z]*[ .–-]?\d){10})(?:(?! \d{4}-\d\d-\d\d)[ .–-]?[A-Z0-9]{4}){2,7}(?:(?! \d{4}-\d\d-\d\d)[ .–-]?[A-Z0-9]{1,3})?(?![A-Za-z0-9])`,
  ].join('|'),
  'g'
);

/** What Factorial said, short enough to quote, without a credential, an address or such a number */
export function quote(reason: string, longest = LONGEST_REASON): string {
  const line = plainLine(withoutCredentials(reason))
    .replace(/\s+/g, ' ')
    .replace(ADDRESS, '(an address, not repeated here)')
    .replace(NUMBER_BY_FORM, '(a number, not repeated here)')
    .replace(/\.$/, '');
  return line.length > longest ? `${line.slice(0, longest)}...` : line;
}

/** "Factorial said: ..." after a message, when there is a reason */
export const withReason = (message: string, reason?: string): string =>
  reason ? `${message} Factorial said: ${quote(reason)}.` : message;

/**
 * HTTP-related errors with status code
 */
export class HttpError extends FactorialError {
  public readonly statusCode: number;
  public readonly endpoint: string;

  constructor(
    statusCode: number,
    endpoint: string,
    message: string,
    options?: {
      isRetryable?: boolean;
      context?: Record<string, unknown>;
    }
  ) {
    super(message, options);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.endpoint = endpoint;
  }
}

/**
 * Authentication error (401)
 */
export class AuthenticationError extends HttpError {
  constructor(endpoint: string, context?: Record<string, unknown>, reason?: string) {
    super(
      401,
      endpoint,
      withReason('Invalid API key. Please check your FACTORIAL_API_KEY.', reason),
      { isRetryable: false, context }
    );
    this.name = 'AuthenticationError';
  }
}

/**
 * Authorization error (403)
 *
 * The message quotes whatever Factorial said. The old text asserted the API key
 * lacked permission, which is only one of the causes and was usually the wrong
 * one: a write into a signed-off attendance period is refused the same way, and
 * reading "check your API key" sent people to look in the wrong place entirely.
 */
export class AuthorizationError extends HttpError {
  constructor(
    endpoint: string,
    apiMessage?: string,
    context?: Record<string, unknown>,
    /** Which credential was refused; the likely causes differ */
    credential: 'company' | 'user' = 'company',
    /** Whether it was only a read, which a signed-off period does not stop */
    reading = false
  ) {
    const reason = apiMessage
      ? `Factorial said: ${quote(apiMessage)}.`
      : 'It returned no explanation.';
    // An answer can need several reads, and the others may be allowed
    const what = reading ? `It was the read of ${endpoint}. ` : '';
    const causes = [
      ...(credential === 'user'
        ? [
            'your permission group in Factorial does not allow this',
            'the OAuth application you logged in through does not have the scope for this resource',
          ]
        : ['the API key does not have the scope for this resource']),
      // Only hours are closed with the period; elsewhere the hint would mislead
      ...(endpoint.includes('/attendance/') && !reading
        ? ['the attendance period for the date is signed off (an audit marks such days signed_off)']
        : []),
    ];
    super(
      403,
      endpoint,
      `Factorial refused this request (HTTP 403). ${what}${reason} Common causes: ${causes.join('; ')}.`,
      {
        isRetryable: false,
        context,
      }
    );
    this.name = 'AuthorizationError';
  }
}

/**
 * Resource not found error (404)
 */
export class NotFoundError extends HttpError {
  constructor(
    endpoint: string,
    context?: Record<string, unknown>,
    reason?: string,
    posted = false,
    listed = false
  ) {
    super(
      404,
      endpoint,
      withReason(
        // A POST creates or acts: what is missing can be any record that it names
        posted
          ? 'Not found. Factorial does not have a record that this request names, or does not take this request.'
          : listed
            ? `Not found. Factorial does not answer for ${endpoint.split('?')[0]}, which is a list and not one record. If FACTORIAL_API_VERSION or FACTORIAL_BASE_URL is set, check it.`
            : `Resource not found: ${endpoint.split('?')[0]}. The requested record may not exist.`,
        reason
      ),
      {
        isRetryable: false,
        context,
      }
    );
    this.name = 'NotFoundError';
  }
}

/**
 * Rate limit error (429)
 */
export class RateLimitError extends HttpError {
  public readonly retryAfter?: number;

  constructor(
    endpoint: string,
    retryAfter?: number,
    context?: Record<string, unknown>,
    reason?: string
  ) {
    const message = retryAfter
      ? `Rate limit exceeded. Please wait ${retryAfter} second${retryAfter === 1 ? '' : 's'} before trying again.`
      : 'Rate limit exceeded. Please wait a moment before trying again.';

    super(429, endpoint, withReason(message, reason), {
      isRetryable: true,
      context,
    });
    this.name = 'RateLimitError';
    this.retryAfter = retryAfter;
  }
}

/**
 * Validation error (400)
 */
export class ValidationError extends HttpError {
  constructor(endpoint: string, message: string, context?: Record<string, unknown>) {
    super(400, endpoint, quote(message, LONGEST_FIELD_LIST), {
      isRetryable: false,
      context,
    });
    this.name = 'ValidationError';
  }
}

/**
 * Conflict error (409) - Resource already exists or state conflict
 */
export class ConflictError extends HttpError {
  constructor(endpoint: string, message: string, context?: Record<string, unknown>) {
    super(409, endpoint, quote(message), {
      isRetryable: false,
      context,
    });
    this.name = 'ConflictError';
  }
}

/**
 * Safely extract validation errors from raw API response
 */
function extractValidationErrors(context?: Record<string, unknown>): Record<string, string[]> {
  if (!context?.raw || typeof context.raw !== 'object') {
    return {};
  }

  const raw = context.raw as Record<string, unknown>;
  if (!raw.errors || typeof raw.errors !== 'object') {
    return {};
  }

  // Validate that each entry is an array of strings
  const errors = raw.errors as Record<string, unknown>;
  const result: Record<string, string[]> = {};

  for (const [key, value] of Object.entries(errors)) {
    if (Array.isArray(value) && value.every((item): item is string => typeof item === 'string')) {
      result[key] = value;
    }
  }

  return result;
}

/**
 * Unprocessable Entity error (422) - Validation failed on the server
 */
export class UnprocessableEntityError extends HttpError {
  public readonly validationErrors: Record<string, string[]>;

  constructor(endpoint: string, message: string, context?: Record<string, unknown>) {
    super(422, endpoint, quote(message, LONGEST_FIELD_LIST), {
      isRetryable: false,
      context,
    });
    this.name = 'UnprocessableEntityError';
    this.validationErrors = extractValidationErrors(context);
  }
}

/**
 * Server error (5xx)
 */
export class ServerError extends HttpError {
  constructor(
    statusCode: number,
    endpoint: string,
    reason?: string,
    context?: Record<string, unknown>
  ) {
    super(
      statusCode,
      endpoint,
      `${withReason(`Server error (${statusCode}).`, reason)} Please try again later.`,
      {
        isRetryable: true,
        context,
      }
    );
    this.name = 'ServerError';
  }
}

/**
 * Request timeout error
 */
export class TimeoutError extends FactorialError {
  public readonly timeoutMs: number;

  constructor(timeoutMs: number, endpoint?: string) {
    super(`Request timed out after ${timeoutMs / 1000} seconds. Please try again.`, {
      isRetryable: true,
      context: { endpoint, timeoutMs },
    });
    this.name = 'TimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Network error (connection issues)
 */
export class NetworkError extends FactorialError {
  constructor(message: string, cause?: Error) {
    super(message, {
      isRetryable: true,
      cause,
    });
    this.name = 'NetworkError';
  }
}

/**
 * A write that was sent and whose result is not known: no answer came, or one
 * that could not be read. It must not invite a repeat, which could create the
 * record a second time.
 */
export class WriteOutcomeUnknownError extends FactorialError {
  /** Why it is not known, without an invitation to repeat */
  public readonly reason: string;

  constructor(cause: Error) {
    // An invitation to repeat goes, except where it is all that Factorial said
    const reason = cause.message
      .replace(/(?<!Factorial said:) Please try again( later)?\.$/, '')
      .replace(/\.?$/, '.');
    super(
      `${reason} Factorial may have made this change all the same. Do not repeat it before ` +
        'reading the record or its list again: a repeat could make the change twice.',
      { isRetryable: false, cause }
    );
    this.reason = reason;
    this.name = 'WriteOutcomeUnknownError';
  }
}

/**
 * The client ended the call before a write of it was sent. Nobody reads the
 * answer any more, so a write sent now would be one that nobody knows about.
 */
export class CallEndedError extends FactorialError {
  constructor() {
    super(
      'This change was not sent to Factorial: the client had already ended the call, or this server was told to stop.'
    );
    this.name = 'CallEndedError';
  }
}

/**
 * Configuration error
 */
export class ConfigurationError extends FactorialError {
  constructor(message: string) {
    super(message, { isRetryable: false });
    this.name = 'ConfigurationError';
  }
}

/**
 * Schema validation error (response doesn't match expected format)
 */
export class SchemaValidationError extends FactorialError {
  public readonly schemaName: string;

  constructor(schemaName: string, message: string, context?: Record<string, unknown>) {
    super(`API response validation failed for ${schemaName}: ${message}`, {
      isRetryable: false,
      context,
    });
    this.name = 'SchemaValidationError';
    this.schemaName = schemaName;
  }
}

/**
 * Determine if an error is retryable
 */
export function isRetryableError(error: unknown): boolean {
  if (error instanceof FactorialError) {
    return error.isRetryable;
  }
  // Network errors are generally retryable
  if (error instanceof Error && error.name === 'AbortError') {
    return true;
  }
  return false;
}

/**
 * Get a user-friendly error message from any error
 */
export function getUserMessage(error: unknown): string {
  if (error instanceof FactorialError) {
    return error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return 'An unexpected error occurred';
}

// ============================================================================
// Write Operation Errors
// ============================================================================

/**
 * Operation cancelled by user (e.g., confirmation declined)
 */
export class OperationCancelledError extends FactorialError {
  public readonly operation: string;

  constructor(operation: string) {
    super(`Operation "${operation}" was cancelled.`, { isRetryable: false });
    this.name = 'OperationCancelledError';
    this.operation = operation;
  }
}

/**
 * Confirmation token expired or invalid
 */
export class ConfirmationExpiredError extends FactorialError {
  constructor() {
    super('Confirmation token has expired or is invalid. Please try the operation again.', {
      isRetryable: false,
    });
    this.name = 'ConfirmationExpiredError';
  }
}

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/**
 * The sentence of one error that is written as an object, with the field it is
 * about. A title alone is none: it can be the name of a refused field, or a record.
 */
export function sentenceIn(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object') return undefined;
  const { message, error: said, title, detail, field, source } = error as Record<string, unknown>;
  const detailed = textOf(detail) && [textOf(title), detail].filter(Boolean).join(': ');
  const sentence = textOf(message) ?? textOf(said) ?? detailed;
  const about = textOf(field) ?? textOf((source as { pointer?: unknown } | null)?.pointer);
  return sentence && about ? `${about}: ${sentence}` : sentence;
}

/** The same for one error in a list, when the sentence holds all that the error says */
function wholeSentenceIn(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object') return undefined;
  const { status, source, field, ...rest } = error as Record<string, unknown>;
  const about = [
    ...(field === undefined ? [] : [field]),
    ...(source === undefined
      ? []
      : Object.entries((source ?? { none: null }) as Record<string, unknown>).flat()),
  ];
  const whole =
    ['message', 'error', 'detail', 'detail,title'].includes(Object.keys(rest).sort().join()) &&
    [...Object.values(rest), ...about].every(textOf) &&
    // One field, or one source that is only a pointer
    (source === undefined
      ? about.length < 2
      : field === undefined && about.length === 2 && about[0] === 'pointer') &&
    // The HTTP status, which the message says already
    (status === undefined || /^"?[45]\d{2}"?$/.test(JSON.stringify(status)));
  return whole ? sentenceIn(error) : undefined;
}

/** How deep a list of refused fields is followed; Factorial's have one or two levels */
const DEEPEST_FIELD = 5;

/** Fields that hold something about a person, what somebody wrote about one, or the refused value */
const PERSONAL =
  /name|mail|phone|address|street|city|postal|zip|birth|gender|national|country|identifier|tax|social|security|bank|iban|swift|bic|salary|amount|contact|disab|description|observation|comment|note|born|value|input|given|medical|(?:^|_)(?:dni|nif|nie|nss|sex)(?:_|$)|_reasons?$/i;

const NEGATION = "(?:not|n't)";

/**
 * How the reason starts for which a value was refused, in English or Spanish.
 * Only what refuses a value: "Has diabetes" or "Is not well" is about a person.
 */
const REASON = new RegExp(
  '^(?:' +
    [
      '(?:(?:is|are|was|has|have|already) )*(?:been )?(?:taken|used|in use|empty|blank|required|invalid|missing|reserved|unknown|unsupported|refused|duplicated?|too (?:long|short|big|small|large|many|few|low|high|weak))',
      `(?:is|are) ?${NEGATION} (?:valid|included|allowed|permitted|unique|supported|recogni[sz]ed|an? (?:valid|number|email|date))`,
      `(?:must|should|may|can|could|ca)(?: ?${NEGATION}|not)? (?:not )?(?:be|have|match|contain|start|end|exist|belong|include)`,
      `(?:does|do) ?${NEGATION} (?:match|exist|belong|contain)`,
      'already (?:exists|assigned|registered)',
      '(?:needs|has) to be',
      '(?:no )?(?:es|está|son) (?:válid|inválid|obligatori|requerid|vací|demasiado|en uso)',
      '(?:no )?(?:puede|debe|tiene que|existe|coincide)',
      'ya (?:existe|está en uso|ha sido)',
      'falta',
    ].join('|') +
    ')',
  'iu'
);

/** What an error says, beside the value it is about */
const SAYS = new Set(['message', 'error', 'title', 'detail', 'code', 'type', 'status']);

/** An address, or a number as long as that of a phone, a person or an account */
const TELLS_WHO = /@|\d(?:[\s.-]?\d){4}/;

const NOT_REPEATED = '(a value, not repeated here)';

/** Fields of a person whose value is a number or a day, also as a Spanish sentence names them */
const NUMBER_OF_A_PERSON =
  /phone|tel[eé]fono|mobile|m[oó]vil|birth|(?<![a-z])born|nacimiento|salary|salario|bank(?![ _]?holiday)|iban|identifier|(?:account|contact)[ _]?number|social[ _]?security|postal[ _]?code|(?:^|[^a-z])(?:dni|nif|nie|nss|ssn|tax|zip)(?:[^a-z]|$)/i;

/** A calendar day as an API or a person writes it, or five digits or more in one number */
const DAY = String.raw`\d{4}-\d\d-\d\d(?!\d)(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?)?|(?<!\d)\d\d?/\d\d?/\d{4}(?!\d)`;
const DAY_OR_NUMBER = new RegExp(String.raw`${DAY}|\d(?:(?:[\s()./_–-]|,(?!\s)){0,3}\d){4,}`, 'g');
const ONLY_A_DAY = new RegExp(`^(?:${DAY})$`);

const kindsOf = (names: string) => ({
  isPersonal: NUMBER_OF_A_PERSON.test(names),
  isBirth: /birth|(?<![a-z])born|nacimiento/i.test(names),
});

/** Past this many values nobody looks further, and a number is left out */
const MOST_VALUES = 10_000;

/** The names of the fields in an answer, and the words that can name one */
function fieldsNamedIn(body: unknown): string {
  const names: string[] = [];
  const waiting = [body];
  for (let seen = 0; waiting.length > 0; seen++) {
    if (seen === MOST_VALUES) return 'birth';
    const value = waiting.pop();
    if (typeof value === 'string' && !/\s/.test(value)) names.push(value);
    if (value === null || typeof value !== 'object') continue;
    if (!Array.isArray(value)) names.push(Object.keys(value).join(' '));
    for (const below of Object.values(value) as unknown[]) waiting.push(below);
  }
  return names.join(' ').replace(/([a-z])([A-Z])/g, '$1_$2');
}

/**
 * For the sentences of one answer: leaves a long number out when the answer
 * names a field of a person that is one, in whatever way. The rest of the
 * sentence stays, because it says what to do. An address goes in quote().
 */
export function withoutNumbersOf(body: unknown): (text: string) => string {
  let ofFields: { isPersonal: boolean; isBirth: boolean } | undefined;
  return text => {
    // Most sentences hold none, and then the answer is not looked through
    if (text.search(DAY_OR_NUMBER) < 0) return text;
    ofFields ??= kindsOf(fieldsNamedIn(body));
    // In a sentence an identifier can be that of any record
    const ofText = kindsOf(text.replace(/identifier/gi, ''));
    const isPersonal = ofFields.isPersonal || ofText.isPersonal;
    // A day says little about anybody, unless it is that of a birth
    const isBirth = ofFields.isBirth || ofText.isBirth;
    return text.replace(DAY_OR_NUMBER, found =>
      (ONLY_A_DAY.test(found) ? isBirth : isPersonal) ? '(a number, not repeated here)' : found
    );
  };
}

/**
 * Whether an object is a record of Factorial, and not an error or the refused
 * fields. A record can have a message of its own, which somebody wrote.
 */
export const isRecord = (errors: object): boolean => {
  const { id } = errors as { id?: unknown };
  return (
    (typeof id === 'number' || (typeof id === 'string' && /\d/.test(id))) &&
    Object.keys(errors).some(
      field => /(?<!^(?:request|trace))_id$|_at$/.test(field) || PERSONAL.test(field)
    )
  );
};

/**
 * What an answer says about the refused fields: by field, in a list, or as a
 * text. An answer can hold the refused values too, or a whole record, so below
 * a personal field only a reason is repeated.
 */
function refusalsIn(
  errors: unknown,
  tell = (text: string) => text,
  depth = 0,
  personal = false
): string {
  if (errors === null || typeof errors !== 'object') {
    const text = typeof errors === 'string' ? errors : JSON.stringify(errors);
    const told =
      !personal ||
      errors === null ||
      (REASON.test(text.trim().replace(/’/g, "'")) && !TELLS_WHO.test(text));
    return told ? quote(tell(text)) : NOT_REPEATED;
  }
  if (depth === DEEPEST_FIELD) return '(more, not repeated here)';
  if (Array.isArray(errors)) {
    return errors
      .map(error => {
        const sentence = wholeSentenceIn(error);
        return sentence ? quote(tell(sentence)) : refusalsIn(error, tell, depth + 1, personal);
      })
      .join(', ');
  }
  const named = Object.entries(errors).map(
    ([field, value]) =>
      [TELLS_WHO.test(field) ? '(a name, not repeated here)' : field, value] as const
  );
  if (isRecord(errors)) {
    return `(a record, not repeated here, with ${quote(named.map(([field]) => field).join(', '))})`;
  }
  const said = sentenceIn(errors) !== undefined;
  return named
    .map(([field, value]) => {
      // `reason` is a field that somebody filled in, or, as a text in an entry of a
      // list, why that entry was refused
      const filledIn = field === 'reason' && (depth === 0 || Array.isArray(value));
      const below = PERSONAL.test(field) || filledIn || (personal && !(said && SAYS.has(field)));
      return `${field}: ${refusalsIn(value, tell, depth + 1, below)}`;
    })
    .join('; ');
}

/**
 * Format validation errors from API response into a human-readable message
 */
export function formatValidationErrors(
  errorData: { errors?: unknown; message?: string } | null,
  /** What the answer says when it has neither */
  reason?: string
): string {
  const unnamed = reason ? `Validation failed: ${quote(reason)}` : 'Validation failed';
  if (!errorData) return unnamed;

  // The answer can be the list itself
  const errors: unknown = Array.isArray(errorData) ? errorData : errorData.errors;
  const tell = withoutNumbersOf(errorData);
  const said = errors ? refusalsIn(errors, tell) : '';
  if (said) return `Validation failed: ${said}`;

  return typeof errorData.message === 'string' && errorData.message && !isRecord(errorData)
    ? quote(tell(errorData.message))
    : unnamed;
}

/** No employee has the ID, neither when it is read alone nor in the whole list */
export class UnknownEmployeeError extends Error {}

/**
 * A request that failed on the way, in words: the runtime says "fetch failed".
 * The original error is not kept, because it can hold the address.
 */
export function noAnswer(what: string, error: unknown, timeoutMs: number): NetworkError {
  const { name, cause } = error as { name?: string; cause?: { code?: unknown } };
  const code = typeof cause?.code === 'string' ? ` (${cause.code})` : '';
  const reason =
    name === 'TimeoutError'
      ? `it did not answer within ${timeoutMs / 1000} seconds`
      : `it could not be reached${code}`;
  return new NetworkError(`${what}: ${reason}. Please try again later.`);
}
