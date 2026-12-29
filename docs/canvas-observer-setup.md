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
- `CRON_SECRET`: a long random secret used to authenticate the scheduled daily job. Generate locally with `openssl rand -hex 32`.

Do not reuse `CANVAS_ENCRYPTION_KEY`; the Observer pairing-code storage uses its own key. Do not put secret values in source control or chat. Redeploy after setting the variables.

To authorize an existing account, add its email to `ADMIN_EMAILS` (or its Supabase Auth user UUID to `ADMIN_USER_IDS`) in Vercel. The requested owner email `hghayagrivag@gmail.com` is also included in the server-side allowlist. The account must already exist in Supabase Authentication → Users and must sign in with its existing credentials. Redeploy after changing environment variables. Do not add a public sign-up flow for administrators.

## Current workflow

1. A signed-in student submits their school name and optional Canvas domain.
2. The server creates or finds the school and records the student's pending request.
3. An administrator reviews and approves or rejects the request.
4. After approval, the student can submit a Canvas Observer pairing code with an explicit authorization checkbox.
5. The code is encrypted at rest and is only revealed through the administrator-only API.
6. The administrator completes the pairing in Canvas and marks the student paired. That action clears the stored pairing code.
7. The administrator can mark a school active or paused.

Pairing codes are sensitive. Reveal them only when completing the approved pairing, and do not copy them into logs, issues, or chat.

## Daily scheduler status

Vercel Cron is configured to call `/api/canvas-sync` once per day. It requires `CRON_SECRET`.

**The scheduler is currently a safe placeholder, not a working Canvas importer.** For active schools it records a `blocked` sync log stating that the authorized Observer browser worker is not connected. It does not log into Canvas, read student data, or claim that assignments were synced.

Actual daily assignment syncing still requires a separately hosted, school-approved browser worker, a secure session lifecycle, and a verified method to map each Observer account's permitted student data to the correct 4.0 user. Do not mark this integration production-ready until that worker is implemented and tested with explicit school authorization.

## Routes

- Student: `/canvas`
- Administrator sign-in: `/admin/login`
- Administrator dashboard: `/admin/schools`

Opening `/admin/schools` checks the signed-in account against the server-side admin allowlist and redirects unauthorized users to `/admin/login`. The admin sign-in page has no account-creation option. The API independently verifies admin status for every privileged action; merely knowing the URL or signing into a normal student account does not grant admin access.
