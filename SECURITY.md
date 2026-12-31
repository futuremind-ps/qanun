# Security & Confidentiality

Qanun stores law-office data: client identities, case facts, deadlines and
fees. Treat a Qanun database with the same care as the firm's paper files —
because legally and ethically, it is the same thing.

> ⚠️ **Not legal advice.** Qanun's deadline calculations are guidance based on
> your firm's configuration. Rules vary by jurisdiction; verify every
> deadline officially. A misconfigured weekend/holiday list produces wrong
> dates — review settings after setup and after any legal change.

## Built-in protections

- **Masked IDs**: national/company IDs are stored as last-4 only; the full
  number is never persisted.
- **Firm isolation**: every query is scoped by `firm_id`; one firm can never
  read another firm's clients, cases, fees or reports.
- **Passwords**: scrypt-hashed; sessions are HS256 tokens (7-day expiry).
- **Client portal**: phone + client code, identical generic 404 for wrong
  slug/code/phone (no enumeration), 30 requests/min/IP rate limit, and only
  the client's own cases/hearings/balance — confidential notes never leave
  the firm side.
- **Audit log**: key actions (case/hearing/judgment/payment/invoice/settings)
  are recorded per firm.
- **Anonymized export**: the statistics CSV contains aggregates only.

## Deployment guidance

- Set a strong `JWT_SECRET` in production; never use the dev default.
- Serve behind HTTPS (reverse proxy) — tokens and portal codes are secrets.
- Disable the demo seed in production: `SEED_DEMO=0`. If the fictional demo
  was seeded, change or delete the demo account before real use.
- Back up `DATABASE_PATH` (SQLite file + `-wal`) regularly, encrypted, off-site.
  Test restores. Client data loss can be a professional-liability event.
- Restrict filesystem access to the database; run as a non-root user
  (the Docker image already does).
- Keep Node and dependencies updated; review `npm audit` output.

## Reporting vulnerabilities

Email futuremind.ps@gmail.com with details. Please do not open public issues
for security reports, and never include real client/case data in a report —
use fictional examples.
