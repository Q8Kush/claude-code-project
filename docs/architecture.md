# Architecture
Modular monolith: Node 22 (ESM, no framework), PostgreSQL 16, three installable web apps (Preact + htm, no build step), WebSocket for live data.

| Path | Purpose |
|---|---|
| `server/app.js`, `routes/*` | HTTP router, security headers, rate limits, static files; public / customer / driver / admin / ai endpoints |
| `server/trips.js` | Trip state machine, dispatch, atomic acceptance, cancel, destination change |
| `server/pricing.js`, `routing.js` | Locked fares; A* over the bundled road graph (or your own OSRM). Never straight-line pricing: no road route means no quote |
| `server/ledger.js`, `money.js` | Double entry, wallets, holds, deposits, withdrawals, adjustments, 9 integrity checks |
| `server/reports.js`, `export.js` | Every report and its XLSX / CSV / PDF |
| `server/ai/*`, `actions.js` | Office: tasks, tools, collaboration, human approvals |
| `server/jobs.js` | Dispatch rounds, presence, notification retries, retention, daily summary, office monitor |
| `server/reference.js`, `settings.js` | Permissions, roles, chart of accounts, defaults, owner decisions |
| `web/shared` | UI kit, map helper, brand mark, shared screens; `web/{passenger,driver,admin}` the apps |
| `geo/` | Road graph, tiles and places per city, built by `scripts/geo` |

## Trip states
`searching → offered → assigned → driver_arriving → driver_arrived → in_progress → completed`; ends also in `cancelled` / `expired`. A driver cancel returns the trip to `searching`. Every change writes `trip_events` in the same transaction.

**Acceptance:** `accept` locks the trip row, checks the offer is live and the driver is free, reserves commission, assigns, and closes the other offers in one transaction. A partial unique index stops a driver or customer holding two live trips.

## Money
Integer SDG. Journals must balance (checked in code and by the database). Wallet rows are locked and cannot go negative. Money endpoints take an idempotency key. Cash trip: the driver keeps the cash, commission is held on accept and captured on completion. Wallet trip: the customer's total is held on accept.

## Security
Hashed one-time codes and session tokens, scrypt passwords, optional TOTP, HttpOnly SameSite cookies plus a required custom header, strict CSP with nothing loaded from other sites, per-route rate limits, permission and city scope checked on the server, private files served only after an ownership check, audit log for sensitive actions. Demo mode, console codes and disabled rate limits are refused in production.

## Scaling
One instance with an in-process job runner. Live events travel through PostgreSQL LISTEN/NOTIFY, and jobs claim rows with locks. Files are on local disk: running several instances first needs shared file storage and shared rate-limit counters.
