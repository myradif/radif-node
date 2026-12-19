import type { Payment } from './payment.js';

/** What your order expects of its payment. */
export interface PaymentExpectation {
  /** The payment id you stored when you created the payment. */
  readonly paymentId: string;
  /** Your order's id. */
  readonly orderId: string;
  /** The order total, in `currency`. */
  readonly amount: number;
  /** `IRT` or `IRR`. */
  readonly currency: string;
}

/** What a payment means for its order. Only `paid` lets you mark the order paid. */
export type Verdict = 'paid' | 'canceled' | 'expired' | 'waiting' | 'mismatch';

/** The API names of the fields `matchPayment` compares, in the order it reports them. */
export type MatchedField = 'id' | 'order_id' | 'amount' | 'currency' | 'state';

/** The answer of `matchPayment`. */
export interface MatchResult {
  readonly verdict: Verdict;
  /** The fields that differ, in the order `id`, `order_id`, `amount`, `currency`, `state`; empty unless the verdict is `mismatch`. */
  readonly mismatched: readonly MatchedField[];
}

/**
 * Judges a payment against what its order expects.
 *
 * Every comparison is strict: a string must be a string and an amount must be the same
 * integer, so a payment that says `"1250000"` is not `1250000`. Mark the order paid only when
 * the verdict is `paid`. `waiting` covers `pending`, `processing` and any state this SDK does
 * not know.
 */
export function matchPayment(payment: Payment, expected: PaymentExpectation): MatchResult {
  const comparedFields: ReadonlyArray<[MatchedField, unknown, unknown]> = [
    ['id', payment.id, expected.paymentId],
    ['order_id', payment.orderId, expected.orderId],
    ['amount', payment.amount, expected.amount],
    ['currency', payment.currency, expected.currency],
  ];

  const mismatched: MatchedField[] = comparedFields
    .filter(([, actual, wanted]) => actual !== wanted)
    .map(([field]) => field);
  if (typeof payment.state !== 'string') {
    mismatched.push('state');
  }

  if (mismatched.length > 0) {
    return { verdict: 'mismatch', mismatched };
  }
  return { verdict: verdictOfState(payment.state), mismatched: [] };
}

function verdictOfState(state: string): Verdict {
  switch (state) {
    case 'paid':
    case 'canceled':
    case 'expired':
      return state;
    default:
      return 'waiting';
  }
}
