# Contributing to Qanun

Thanks for helping Arab law offices never miss a deadline.

## Golden rule: never commit real client or case data

Qanun handles some of the most sensitive data there is — client identities,
case facts, confidential notes. **Never** commit real client names, case
numbers, phone numbers, IDs, screenshots with real data, database files, or
`.env` files. All seed/demo/test data must be clearly fictional (like the
bundled "مكتب العدالة للمحاماة" demo). If you accidentally commit real data,
tell the maintainers immediately so history can be scrubbed.

## Development

```bash
npm install
npm run dev          # API :4000 + web :5173
npm run typecheck    # strict TypeScript, server + client
npm test             # node:test (domain + API integration)
npm run build
```

- Keep the domain engine (`server/src/domain.ts`) pure and unit-tested —
  deadline/conflict/fee logic changes need tests first.
- Money is always integer minor units; dates are ISO `yyyy-mm-dd`.
- Every query must be firm-isolated (`firm_id = ?`). No exceptions.
- Arabic-first UI strings; keep the not-legal-advice disclaimer intact.
- Minimal dependencies — justify any new one in your PR.

## Pull requests

Small, focused PRs with tests. Describe the legal-workflow problem, not just
the code change. Deadline-rule changes must state which jurisdiction/rule they
reflect and keep them configurable, never hard-coded as universal law.
