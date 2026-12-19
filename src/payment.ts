import { UnexpectedResponseError } from './errors.js';

/** `IRT` is toman, `IRR` is rial (10 rials = 1 toman). */
export type Currency = 'IRT' | 'IRR';

/** The states this SDK knows. `Payment.state` stays a plain string so a new state still parses. */
export type KnownPaymentState = 'pending' | 'processing' | 'paid' | 'canceled' | 'expired';

/**
 * A payment, as every answer and every message carries it.
 *
 * Treat a `state` you do not know as waiting. Times are `Date`s (UTC instants). Fields Radif
 * adds later are ignored.
 */
export interface Payment {
  readonly id: string;
  readonly orderId: string;
  /** As you sent it, in `currency`. */
  readonly amount: number;
  readonly currency: Currency | (string & {});
  /** The amount in toman. */
  readonly amountToman: number;
  readonly state: KnownPaymentState | (string & {});
  /** Send the customer here. */
  readonly checkoutUrl: string;
  readonly returnUrl: string;
  readonly description: string | null;
  readonly createdAt: Date;
  /** 15 minutes after creation. */
  readonly expiresAt: Date;
  readonly paidAt: Date | null;
  /** Radif's tracking number of the transfer, once `paid`. */
  readonly reference: string | null;
}

const FINAL_STATES: ReadonlySet<string> = new Set(['paid', 'canceled', 'expired']);

/** True once the payment can no longer change: `paid`, `canceled` or `expired`. */
export function isFinal(payment: Pick<Payment, 'state'>): boolean {
  return FINAL_STATES.has(payment.state);
}

/**
 * Builds a payment from the API's JSON object.
 *
 * Every field is checked strictly: an amount sent as a string or a fraction, or an order id
 * sent as a number, is refused rather than coerced.
 *
 * @throws UnexpectedResponseError when a field is missing or of the wrong type
 */
export function parsePayment(data: unknown): Payment {
  const fields = new FieldReader(data, 'payment');
  return {
    id: fields.string('id'),
    orderId: fields.string('order_id'),
    amount: fields.integer('amount'),
    currency: fields.string('currency'),
    amountToman: fields.integer('amount_toman'),
    state: fields.string('state'),
    checkoutUrl: fields.string('checkout_url'),
    returnUrl: fields.string('return_url'),
    description: fields.nullableString('description'),
    createdAt: fields.date('created_at'),
    expiresAt: fields.date('expires_at'),
    paidAt: fields.nullableDate('paid_at'),
    reference: fields.nullableString('reference'),
  };
}

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;

/**
 * Reads typed fields out of a decoded JSON object, refusing any field of the wrong type.
 *
 * @internal
 */
export class FieldReader {
  private readonly values: Record<string, unknown>;

  constructor(
    data: unknown,
    private readonly objectName: string,
  ) {
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      throw new UnexpectedResponseError(`The ${objectName} is not a JSON object.`);
    }
    this.values = data as Record<string, unknown>;
  }

  string(field: string): string {
    const value = this.values[field];
    if (typeof value !== 'string') {
      throw this.refusal(field, 'a string');
    }
    return value;
  }

  nullableString(field: string): string | null {
    const value = this.values[field] ?? null;
    if (value !== null && typeof value !== 'string') {
      throw this.refusal(field, 'a string or null');
    }
    return value;
  }

  integer(field: string): number {
    const value = this.values[field];
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
      throw this.refusal(field, 'an integer');
    }
    return value;
  }

  date(field: string): Date {
    return parseDate(this.string(field)) ?? this.throwRefusal(field, 'an RFC 3339 date-time');
  }

  nullableDate(field: string): Date | null {
    const value = this.nullableString(field);
    if (value === null) {
      return null;
    }
    return parseDate(value) ?? this.throwRefusal(field, 'an RFC 3339 date-time or null');
  }

  object(field: string): unknown {
    const value = this.values[field];
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw this.refusal(field, 'an object');
    }
    return value;
  }

  private throwRefusal(field: string, expectedType: string): never {
    throw this.refusal(field, expectedType);
  }

  private refusal(field: string, expectedType: string): UnexpectedResponseError {
    return new UnexpectedResponseError(`The ${this.objectName} field "${field}" is not ${expectedType}.`);
  }
}

function parseDate(value: string): Date | null {
  if (!RFC3339.test(value)) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
