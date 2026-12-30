# School-based Canvas Observer setup

This feature adds school connection requests and a manual Observer pairing workflow.

## What is included

- Student page: `/canvas`
- Admin page: `/admin/schools`
- Server API: `/api/canvas-schools`
- Worker configuration endpoint: `/api/canvas-observer-worker`
- Signed ingestion endpoint: `/api/canvas-observer-ingest`
- GitHub Actions worker: `.github/workflows/canvas-observer-daily-sync.yml`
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
- `OBSERVER_WORKER_SECRET`: a separate long random secret used by the worker configuration endpoint and to sign short-lived, student-specific ingestion leases. Generate locally with `openssl rand -hex 32`. Store the same value as a Vercel environment variable and as a GitHub Actions repository secret named `OBSERVER_WORKER_SECRET`. Never put it in frontend code or source control.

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

## Observer worker status

The GitHub Actions workflow `.github/workflows/canvas-observer-daily-sync.yml` is scheduled daily at 11:00 UTC and can also be started manually from the Actions tab. It runs a read-only Playwright worker in an ephemeral GitHub-hosted runner.

Before enabling it, add the same `OBSERVER_WORKER_SECRET` value to:
- Vercel project environment variables (Production and Preview only if required).
- GitHub repository Settings → Secrets and variables → Actions → New repository secret.

The worker configuration endpoint returns only active schools with stored Observer credentials. It decrypts each school's credentials server-side and returns them over HTTPS to the ephemeral runner. The runner keeps them in memory and does not print them. Each verified student receives a short-lived signed lease bound to that school's ID, the 4.0 user ID, and the verified numeric Canvas user ID. The ingestion endpoint rejects requests without a valid lease and independently rechecks the current pairing and school status.

The worker uses the saved Observer account, selects the Parent sign-in path only, confirms the selected student ID through the Observer selector, reads that student's dashboard courses, assignments, quizzes, and available course pages, and sends normalized learning items to the signed ingestion endpoint. The importer stores assignments, assessments, homework tasks, study topics, and class activities in the student's own `canvas_learning_items` records. Assignments, assessments, and homework tasks are linked to Smart Schedule events using `events.end_time`.

**Safety stops:** the worker does not choose Staff or Student sign-in. It stops when the Parent login form is unavailable, login redirects to an external SSO flow, MFA/CAPTCHA/verification is detected, the student selector or numeric identity cannot be confirmed, or the selected student's data cannot be read. It does not attempt to bypass those conditions.

**Important limitations before production use:**
- The worker has not been tested against a live Observer account in this repository's CI. CI can validate code/build, but cannot prove that the school's live login form and student selector match the supported DOM.
- Canvas course pages and teacher weekly agenda layouts vary. The first pass parses explicit homework/study headings from accessible course pages; some layouts will need additional parser coverage.
- The Canvas API endpoints available to an Observer account depend on the institution's Canvas configuration and Observer permissions. A denied endpoint is not bypassed.
- GitHub Actions receives the decrypted Observer credentials in runner memory. Use only a private repository with restricted Actions access, rotate the worker secret if exposure is suspected, and do not enable debug logging.
- The workflow requires the Supabase migrations from the school foundation and Canvas learning items to have been applied, plus valid encrypted Observer credentials and verified student identities.
- The legacy `/api/canvas-sync` placeholder is no longer scheduled by Vercel. GitHub Actions is the sole daily scheduler.

## Routes

- Student: `/canvas`
- Administrator sign-in: `/admin/login`
- Administrator dashboard: `/admin/schools`

Opening `/admin/schools` checks the signed-in account against the server-side admin allowlist and redirects unauthorized users to `/admin/login`. The admin sign-in page has no account-creation option. The API independently verifies admin status for every privileged action; merely knowing the URL or signing into a normal student account does not grant admin access.


## Per-school Canvas Parent login route

The migration `202612290004_canvas_login_path.sql` adds `schools.canvas_login_path`, defaulting to `/login/canvas`. The administrator dashboard lets an authorized 4.0 operator set a relative login path separately for each school. The worker opens that path on the school's configured Canvas domain, then still searches only for a visible Parent option. It never selects Staff or Student and never accepts an external hostname from this setting.

FISD's confirmed Parent route is `https://fisd.instructure.com/login/canvas`, so its stored path should be `/login/canvas`. Other schools should have their own Parent route verified before enabling unattended sync. The default is a starting point, not a guarantee that every institution uses the same route.
