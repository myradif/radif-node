# Changelog

All notable changes to `@radif/node` are listed here. The project follows
[Semantic Versioning](https://semver.org/).

## 1.0.0 — 2026-12-19

- `RadifClient` with `createPayment`, `getPayment` and `cancelPayment` for the Pay with Radif API 1.0.0.
- `newIdempotencyKey()`, `verifyMessage()` and `matchPayment()`, also offered on `RadifClient`.
- Retries of connection failures, timeouts, `429` and `5xx` with the same idempotency key.
- One error class per error status, all extending `RadifError`.
- ES module and CommonJS builds with type declarations, for Node.js 18 and later, with no dependencies.
- Refuses a malformed key, idempotency key or payment id before any request, an empty message secret before any check, and never follows a redirect.
- Passes the shared Pay with Radif conformance kit.
