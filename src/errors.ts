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

/** Every key, token and secret that this process has sent */
const sent = new Set<string>();

/** Keep a key, token or secret out of every reason quoted from now on */
export function neverQuote(secret: string): void {
  // A shorter one is no real secret, and would blank out ordinary words
  if (secret.length >= 8) sent.add(secret);
}

/** What Factorial said, short enough to quote, without a credential it repeated */
export function quote(reason: string, longest = LONGEST_REASON): string {
  let told = reason;
  for (const secret of sent) told = told.replaceAll(secret, '[credential]');
  const line = plainLine(told).replace(/\s+/g, ' ').replace(/\.$/, '');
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
    credential: 'company' | 'user' = 'company'
  ) {
    const reason = apiMessage
      ? `Factorial said: ${quote(apiMessage)}.`
      : 'It returned no explanation.';
    const causes = [
      ...(credential === 'user'
        ? [
            'your permission group in Factorial does not allow this',
            'the OAuth application you logged in through does not have the scope for this resource',
          ]
        : ['the API key does not have the scope for this resource']),
      // Only hours are closed with the period; elsewhere the hint would mislead
      ...(endpoint.includes('/attendance/')
        ? ['the attendance period for the date is signed off (an audit marks such days signed_off)']
        : []),
    ];
    super(
      403,
      endpoint,
      `Factorial refused this request (HTTP 403). ${reason} Common causes: ${causes.join('; ')}.`,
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
  constructor(endpoint: string, context?: Record<string, unknown>, reason?: string) {
    super(
      404,
      endpoint,
      withReason('Resource not found. The requested record may not exist.', reason),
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
      ? `Rate limit exceeded. Please wait ${retryAfter} seconds before trying again.`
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
    this.name = 'WriteOutcomeUnknownError';
  }
}

/**
 * The client ended the call before a write of it was sent. Nobody reads the
 * answer any more, so a write sent now would be one that nobody knows about.
 */
export class CallEndedError extends FactorialError {
  constructor() {
    super('This change was not sent to Factorial: the client had already ended the call.');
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

  const { errors } = errorData;
  if (errors) {
    // By field, or a plain list or text, which has no field to name
    const text = (value: unknown): string =>
      [value]
        .flat()
        .map(part => quote(typeof part === 'string' ? part : JSON.stringify(part)))
        .join(', ');
    const messages =
      typeof errors === 'object' && !Array.isArray(errors)
        ? Object.entries(errors)
            .map(([field, value]) => `${field}: ${text(value)}`)
            .join('; ')
        : text(errors);
    return `Validation failed: ${messages}`;
  }

  return errorData.message ? quote(errorData.message) : unnamed;
}

/** No employee has the ID, neither when it is read alone nor in the whole list */
export class UnknownEmployeeError extends Error {}
