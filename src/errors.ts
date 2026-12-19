/** One refused field of a `validation_failed` answer. */
export interface FieldProblem {
  readonly code?: string;
  readonly message?: string;
}

/** The refused fields of a `validation_failed` answer, keyed by the API's field name. */
export type FieldProblems = Readonly<Record<string, readonly FieldProblem[]>>;

/**
 * The base of every error this SDK throws.
 *
 * Branch on `code`, never on `message`: the code is stable, the message is for people.
 */
export class RadifError extends Error {
  /** The HTTP status Radif answered, or 0 for an error the SDK raised itself (no answer, a bad key, a bad signature). */
  readonly status: number;
  /** Radif's stable error code, or `unknown` when the body was not the documented JSON. */
  readonly code: string;
  /** For validation errors, the refused fields and why. */
  readonly fields: FieldProblems;

  constructor(
    message: string,
    options: { status?: number; code?: string; fields?: FieldProblems; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.status = options.status ?? 0;
    this.code = options.code ?? 'unknown';
    this.fields = options.fields ?? {};
  }
}

/** 401: the API key is missing, unknown, revoked or made for another environment. */
export class AuthenticationError extends RadifError {}

/** 403: the website cannot take payments at the moment. */
export class PermissionError extends RadifError {}

/** 404: no payment with this id for your website. */
export class NotFoundError extends RadifError {}

/** 409: the idempotency key was used for another request, or the payment or order is busy or final. */
export class ConflictError extends RadifError {}

/** 400 or 422: a refused field (see `fields`) or a return address off the website's approved domains. */
export class ValidationError extends RadifError {}

/** 429: too many calls, still refused after every retry. */
export class RateLimitError extends RadifError {}

/** 5xx: the outcome is unknown; a create is safe to send again with the same idempotency key. */
export class ServerError extends RadifError {}

/**
 * Radif gave no answer: the connection failed or timed out, after every retry.
 *
 * After a create the outcome is unknown. Send the same request again with the same
 * idempotency key: Radif answers the payment it made, or makes it now.
 */
export class ConnectionError extends RadifError {}

/** The client was built with a key or option it cannot work with. Thrown before any request. */
export class ConfigurationError extends RadifError {
  constructor(message: string) {
    super(message, { code: 'configuration' });
  }
}

/**
 * A `2xx` answer, or a payment, that did not have the documented shape, such as an amount sent
 * as a string. Status 0, code `invalid_response`. It is refused, never read as paid.
 */
export class UnexpectedResponseError extends RadifError {
  constructor(message: string) {
    super(message, { code: 'invalid_response' });
  }
}

/** Why a message was refused. */
export type SignatureFailureReason = 'malformed' | 'stale' | 'mismatch' | 'secret_missing';

/**
 * A message failed verification and must not be acted on.
 *
 * `reason` says why: `malformed` (no usable `t` or `v1`), `stale` (`t` is outside the
 * tolerance), `mismatch` (no `v1` matches, or the signed body is not an event) or
 * `secret_missing` (the secret given was empty). `code` is `signature_` followed by the reason.
 */
export class SignatureVerificationError extends RadifError {
  readonly reason: SignatureFailureReason;

  constructor(reason: SignatureFailureReason, message: string) {
    super(message, { code: `signature_${reason}` });
    this.reason = reason;
  }
}

/**
 * Turns an error answer into the error of its status's family.
 *
 * @internal
 */
export function errorFromResponse(status: number, body: string): RadifError {
  let code = 'unknown';
  let message = `Radif answered HTTP ${status}.`;
  let fields: FieldProblems = {};

  const error = errorObjectOf(body);
  if (error !== null && typeof error.code === 'string') {
    code = error.code;
    if (typeof error.message === 'string') {
      message = error.message;
    }
    if (typeof error.fields === 'object' && error.fields !== null && !Array.isArray(error.fields)) {
      fields = error.fields as FieldProblems;
    }
  }

  const ErrorFamily = errorFamilyOf(status);
  return new ErrorFamily(message, { status, code, fields });
}

function errorObjectOf(body: string): Record<string, unknown> | null {
  try {
    const decoded: unknown = JSON.parse(body);
    if (typeof decoded === 'object' && decoded !== null && 'error' in decoded) {
      const error = (decoded as { error: unknown }).error;
      return typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : null;
    }
  } catch {
    return null;
  }
  return null;
}

function errorFamilyOf(status: number): typeof RadifError {
  switch (status) {
    case 400:
    case 422:
      return ValidationError;
    case 401:
      return AuthenticationError;
    case 403:
      return PermissionError;
    case 404:
      return NotFoundError;
    case 409:
      return ConflictError;
    case 429:
      return RateLimitError;
    default:
      return status >= 500 ? ServerError : RadifError;
  }
}
