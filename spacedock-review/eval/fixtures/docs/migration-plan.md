# Plan: move the demo notes service to Postgres 16

A made-up plan used only to test agents.

1. Take a snapshot of the current database.
2. Restore it into a Postgres 16 staging instance and run the test suite.
3. Switch reads to staging for one hour; compare error rates.
4. Switch writes; keep the old instance read-only for a week.

## Risks

- Extension versions differ between 14 and 16.
- The switch of writes needs a short pause (under one minute).
