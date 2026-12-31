# Qanun ⚖ قانون

**The Arabic-first law office manager. Cases, hearings and deadlines — nothing slips.**

[![CI](https://github.com/futuremind-ps/qanun/actions/workflows/ci.yml/badge.svg)](https://github.com/futuremind-ps/qanun/actions/workflows/ci.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-c9a227.svg)
![Node](https://img.shields.io/badge/node-%3E%3D22.5-0e1e3a.svg)
![Tests](https://img.shields.io/badge/tests-40%20passing-1e7d4f.svg)
![RTL](https://img.shields.io/badge/Arabic--first-RTL-c9a227.svg)

Arab law offices still track cases, court hearings, appeal deadlines and client
fees in paper diaries and spreadsheets — and a missed appeal window can kill a
case. Qanun gives a small firm one calm, Arabic-first (RTL) system: clients,
cases, a conflict-aware hearings calendar, a court-day deadline calculator,
tasks, document checklists, time tracking, fee installments and a client
portal — self-hosted, so confidential client data never leaves the office.

> ⚠️ **Disclaimer — not legal advice.** Qanun is an office-organization tool.
> Deadline and limitation rules vary by jurisdiction, court and case type, and
> change over time. Every computed date is guidance based on *your firm's own
> configuration* (weekend days, holidays, appeal presets). **Always verify
> deadlines officially** against the applicable law and court before relying
> on them.

## Features

- **Deadline engine** — add N *court days* excluding a configurable weekend
  (default Fri/Sat) and firm holidays, or *calendar days* with roll-forward to
  the next court day when a deadline lands on a weekend/holiday. Urgency bands:
  overdue / critical (≤3 days) / soon (≤7) / ok.
- **Appeal windows** — record a judgment date and Qanun auto-creates the appeal
  deadline task from your presets (default 15/30/60 days, fully editable).
- **Hearings without clashes** — scheduling rejects lawyer or courtroom
  overlaps with an Arabic 409 message and suggests free alternative slots;
  week calendar, outcome recording with next-hearing quick-create, printable
  hearing sheet.
- **Statute of limitations countdown** — per-case limitation date with
  180/90/30-day alert windows and an expired flag on the dashboard.
- **Cases end to end** — 6 types (civil, criminal, family, commercial, labor,
  real-estate), 7 stages (intake → filed → hearings → judgment → appeal →
  execution → closed), stage durations, case age, outcome analytics
  (win/loss/settled, average days to close by type), confidential notes.
- **Document checklists** — per-type templates with required documents,
  completeness % and a missing-required list.
- **Time tracking → invoices** — entries × lawyer hourly rate, 6-minute
  rounding, unbilled time rolls into an invoice in one click.
- **Fees** — fixed / hourly / fixed + success-fee % agreements, installment
  schedules (remainder minor units, month-end clamp), payments allocated
  oldest-first, arrears aging buckets, printable QR receipts.
- **Client portal** — `/client/:slug` + phone + client code shows only that
  client's cases, upcoming hearings and balance. Wrong slug/code/phone all
  return the identical generic 404; rate-limited to 30/min/IP.
- **Confidentiality first** — national/company IDs stored masked (last 4 only,
  the full number is never saved), strict firm isolation on every query,
  audit log, anonymized statistics export with no client names.
- **Arabic throughout** — RTL UI, Arabic-normalized search (ة/ه، ي/ى، إ/أ,
  diacritics, Arabic-Indic digits), +970 phone normalization, CSV exports with
  UTF-8 BOM so Excel opens them correctly.
- **PWA** — installable, offline shell; money in integer minor units;
  notifications log with a channel abstraction (see Limitations).

## How the deadline engine works

```text
Court-day mode:     judgment Thu 2026-01-01 + 1 court day
                    Fri/Sat are weekend → deadline Sun 2026-01-04
Calendar mode:      judgment Thu 2026-01-01 + 15 days = Fri 2026-01-16
                    lands on weekend → rolls to Sun 2026-01-18
Firm holidays:      any date in your holiday list is not a court day and
                    is skipped / rolled over the same way.
```

Weekend days, holidays and appeal presets are per-firm settings. The engine is
a pure, heavily unit-tested module (`server/src/domain.ts`) — but it only knows
the rules *you* configure. See the disclaimer above.

## Quickstart

```bash
npm install
npm run dev          # API on :4000, web on :5173
```

Production:

```bash
npm run build
JWT_SECRET=change-me DATABASE_PATH=data/qanun.db npm start   # :4000
```

Or Docker:

```bash
docker compose up --build
```

### Demo (fictional data)

On first run with an empty database, Qanun seeds a fictional firm
**مكتب العدالة للمحاماة** (slug `adala`): 3 lawyers, 8 clients, 10 cases across
types/stages — including a critical appeal deadline, a case nearing limitation
and an overdue installment. **Every person, case and amount is invented.**

- Login: `demo@qanun.app` / `demo1234`
- Client portal: `/client/adala` — e.g. phone `0599111222`, code `CL-DEMO01`
- Disable seeding with `SEED_DEMO=0`; seed manually with `npm run seed`
  (idempotent, empty database only).

## API overview

All endpoints are JSON under `/api`; authenticated routes need
`Authorization: Bearer <token>` and are firm-isolated.

| Area | Endpoints |
|---|---|
| Auth & firm | `POST /auth/register`, `POST /auth/login`, `GET/PUT /me` |
| Deadline calc | `POST /deadline/calc` `{from, days, mode: court\|calendar}` |
| Lawyers | `GET/POST /lawyers`, `PUT/DELETE /lawyers/:id` |
| Clients | `GET/POST /clients?q=`, `GET/PUT/DELETE /clients/:id` |
| Cases | `GET/POST /cases`, `GET/PUT/DELETE /cases/:id`, `POST /cases/:id/judgment` (auto appeal deadline) |
| Hearings | `GET/POST /hearings` (409 + suggestions on conflict), `PUT/DELETE /hearings/:id`, `POST /hearings/:id/outcome` |
| Tasks | `GET/POST /tasks`, `PATCH/DELETE /tasks/:id` (complete/snooze) |
| Documents | `POST /cases/:id/documents`, `PATCH/DELETE /documents/:id` |
| Time & invoices | `POST /cases/:id/time`, `DELETE /time/:id`, `POST /cases/:id/invoice` |
| Fees | `GET /fees`, `POST /cases/:id/fees`, `PUT /fees/:id`, `POST /fees/:id/payments`, `GET /receipts/:code` |
| Dashboard & logs | `GET /dashboard`, `GET /audit`, `GET /notifications` |
| Reports (CSV+BOM) | `GET /reports/cases.csv`, `/reports/collections.csv`, `/reports/stats.csv` (anonymized) |
| Client portal | `POST /portal/:slug` `{phone, code}` (generic 404, rate-limited) |
| Health | `GET /health` |

## Architecture

```text
client/   React 19 + Vite + TypeScript (strict), Arabic-first RTL, PWA
server/   Express 4 + TypeScript (strict)
  src/domain.ts   pure engine: deadlines, conflicts, fees, time, limitation,
                  checklists, analytics, Arabic normalization, CSV
  src/app.ts      REST API, firm isolation, portal, reports
  src/db.ts       SQLite (node:sqlite, WAL, FK, versioned migrations)
  src/auth.ts     scrypt password hashing + HS256 tokens
  src/seed.ts     fictional demo firm (idempotent)
  tests/          node:test — 25 domain + 15 API integration tests
```

Minimal dependencies: `react`, `react-dom`, `express`, `qrcode`
(dev: `vite`, `typescript`, `tsx`, `concurrently`, `@types/*`).

## Tests

```bash
npm run typecheck   # strict, server + client
npm test            # 40 tests
npm run build
```

## Roadmap

- WhatsApp/SMS/email notification channels (pluggable abstraction exists;
  only the `log` channel is wired today — honestly not connected yet)
- Jurisdiction rule packs (per-country weekend/holiday/appeal presets)
- Document file uploads with encrypted storage
- Multi-user firm accounts with roles (partner / associate / secretary)
- Calendar sync (iCal export) for hearings and deadlines
- Conflict-of-interest check across clients and opponents

## Limitations (v0.1.0)

- **Not legal advice** — deadline rules are firm-configured guidance; verify
  officially (see disclaimer).
- One login per firm (the firm account); no per-lawyer logins or roles yet.
- Documents are checklists only — no file uploads yet.
- Notifications are recorded to a log table only; WhatsApp/SMS/email are
  documented as pluggable but **not wired**.
- Client portal access is phone + client code (no OTP yet) — treat codes as
  secrets and rotate by recreating the client if one leaks.
- Single-node SQLite; back up the database file (see SECURITY.md).

## License

MIT © FutureMind Technologies. See [LICENSE](LICENSE).
