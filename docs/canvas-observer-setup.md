# School-based Canvas Observer setup

This feature adds school connection requests and a manual Observer pairing workflow.

## What is included

- Student page: `/canvas`
- Admin page: `/admin/schools`
- Server API: `/api/canvas-schools`
- Daily scheduler endpoint: `/api/canvas-sync`
- Supabase migration: `supabase/migrations/202612280002_school_observer_onboarding.sql`

The existing personal Canvas API-token integration is left in place.

## Supabase migration

Run the migration file in the Supabase SQL Editor before using the new pages. The new tables intentionally have no direct client policies. Authenticated requests go through server routes that verify the Supabase session; privileged database operations use the service-role key.

## Vercel environment variables

Keep the existing `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.

Add these variables:

- `ADMIN_EMAILS`: comma-separated email addresses of pre-registered Supabase Auth accounts allowed to use `/admin/schools`.
- `ADMIN_USER_IDS`: optional comma-separated Supabase Auth user UUIDs allowed to use `/admin/schools`. Either allowlist can be used; the server checks both.
- `OBSERVER_PAIRING_ENCRYPTION_KEY`: a dedicated 32-byte key encoded as 64 hexadecimal characters. Generate locally with `openssl rand -hex 32`.
- `OBSERVER_CREDENTIALS_ENCRYPTION_KEY`: a separate dedicated 32-byte key encoded as 64 hexadecimal characters for each school’s Observer username/password encryption. Generate locally with `openssl rand -hex 32`. Never reuse the pairing-code or Canvas API-token key.
- `CRON_SECRET`: a long random secret used to authenticate the scheduled daily job. Generate locally with `openssl rand -hex 32`.
- `OBSERVER_WORKER_SECRET`: a separate long random secret required by `/api/canvas-observer-ingest`. Generate locally with `openssl rand -hex 32`. Keep it only in the future worker's secret store and Vercel; never put it in frontend code.

Do not reuse `CANVAS_ENCRYPTION_KEY`; the Observer pairing-code storage uses its own key. Do not put secret values in source control or chat. Redeploy after setting the variables.

To authorize an existing account, add its email to `ADMIN_EMAILS` (or its Supabase Auth user UUID to `ADMIN_USER_IDS`) in Vercel. The account must already exist in Supabase Authentication → Users and must sign in with its existing credentials. Redeploy after changing environment variables. Do not add a public sign-up flow for administrators.

## Current workflow

1. A signed-in student submits their school name and optional Canvas domain.
2. The server creates or finds the school and records the student's pending request.
3. An administrator reviews and approves or rejects the request.
4. After approval, the student can submit a Canvas Observer pairing code with an explicit authorization checkbox.
5. The code is encrypted at rest and is only revealed through the administrator-only API.
6. The administrator completes the pairing in Canvas and marks the student paired. That action clears the stored pairing code.
7. The administrator can mark a school active or paused.

Pairing codes are sensitive. Reveal them only when completing the approved pairing, and do not copy them into logs, issues, or chat.

## Multi-school security foundation

The migration `202612290001_multi_school_observer_foundation.sql` adds:

- A separate `observer_connections` record for each school. Observer usernames and passwords are stored only as AES-256-GCM ciphertext by server-side code; the dashboard overview never returns the encrypted fields.
- School-scoped Canvas identity fields on `observer_students`: numeric Canvas user ID, displayed name, verification timestamp, and the administrator who verified the mapping.
- A school-scoped uniqueness rule for Canvas user IDs and student membership. This allows one 4.0 account to have a separate Observer relationship at more than one school without mixing school records.

The server action `save_observer_credentials` is restricted to the server-side administrator allowlist and encrypts credentials before storage. The dedicated key `OBSERVER_CREDENTIALS_ENCRYPTION_KEY` must be configured before that action can be used. Do not send credentials through chat, email, or issue comments. The admin dashboard now includes a credential-entry form and Canvas identity verification fields. Credential status only is returned to the dashboard; encrypted username/password values are never returned. Access is still limited by the global `ADMIN_USER_IDS` / `ADMIN_EMAILS` allowlist. School-scoped school-administrator roles are not implemented yet, so do not give global admin access to school representatives as a workaround. Only trusted 4.0 operators should use this interim credential-entry screen until delegated school-admin roles are added.

The server action `verify_student_identity` records a Canvas numeric user ID and displayed name for a paired student. The admin dashboard provides fields to record that mapping after an authorized school administrator checks the student profile against the correct 4.0 account. Assignment ingestion now rejects data unless the worker supplies that exact Canvas user ID and the mapping has been verified for the same school. Display names alone are not treated as unique identifiers.

Run both SQL migrations in timestamp order in Supabase before deploying this branch. Existing paired student records will need identity verification before they can import assignments.

## Daily scheduler status

Vercel Cron is configured to call `/api/canvas-sync` once per day. It requires `CRON_SECRET`.

**The scheduler is still a placeholder, not a working Canvas importer.** For active schools it records a `blocked` sync log. It does not log into Canvas or read student data.

The new `/api/canvas-observer-ingest` endpoint is the secure import receiver. It accepts normalized assignment records only from a worker holding `OBSERVER_WORKER_SECRET`, and it independently checks that the school is active and the target student has a `paired` Observer record for that school. It imports assignments into that student's `events` and `canvas_imports` records, preserving existing event completion status. The endpoint does not sign in to Canvas or collect assignments itself.

**The browser worker is not implemented yet.** It still needs an approved, secure hosting and session-authentication design, plus testing that confirms the Observer account is viewing the intended student before sending data. Do not share an Observer password or browser session with the frontend, put credentials in source control, bypass Canvas login protections, or mark this integration production-ready until the worker has been implemented and tested with appropriate authorization.

## Routes

- Student: `/canvas`
- Administrator sign-in: `/admin/login`
- Administrator dashboard: `/admin/schools`

Opening `/admin/schools` checks the signed-in account against the server-side admin allowlist and redirects unauthorized users to `/admin/login`. The admin sign-in page has no account-creation option. The API independently verifies admin status for every privileged action; merely knowing the URL or signing into a normal student account does not grant admin access.
