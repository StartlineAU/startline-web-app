# Startline

Next.js 15 (App Router) fitness event discovery platform. Three portals:

| Route | Domain | Purpose |
|---|---|---|
| `(user)/` | startlineau.com | Public event browsing |
| `organiser/` | organiser.startlineau.com | Event management |
| `admin/` | admin.startlineau.com | Approvals, org management |

## Comments

- Treat comments as tech debt. If code needs a comment to explain it, rename,
  restructure, type it or add a test instead.
- Do not add narrative comments or commented-out code.
- Keep comments only for tool directives, licence notices, generated-file
  markers and externally consumed API documentation. Applied Prisma migrations
  are immutable: never edit their comments.

## Development

- **Package manager:** pnpm 11.11.0
- **Dev:** `pnpm dev` (Turbopack). **Build:** `pnpm build` (standalone `next.config.ts`). `@/*` → root.
- **Docker:** PostgreSQL 15 on :5432 + Mailpit (SMTP :1025, UI :8026). Start: `docker compose up -d` on main checkout only.
- **Worktree?** `git worktree list`. If worktree, Docker infra runs on main checkout — just `pnpm dev`, never `docker compose up`.
- **Per-worktree DB:** run `./scripts/dev-db.sh` on first use of a new worktree (creates an isolated `startline_<branch>` DB, applies migrations, points `.env.local` at it). Then **always run `pnpm prisma:seed`** — skip only if you specifically need an empty DB.
- **Env vars:** Loaded from `.env.local` (gitignored). See `.env.example` and `StartlineAU/startline-infra` for setup steps.

## Environment variables

Secrets in AWS Secrets Manager. `.env.local` at repo root (gitignored).

| Secret | Contents |
|---|---|
| `startline/automation` | Trusted CI/Terraform credentials: provider tokens (Cloudflare, Neon, Amplify, DigitalOcean) and the Cognito social sign-in secrets Terraform configures. Not app runtime config |
| `startline/prod/app` | Prod runtime config: Cognito, Stripe live keys, Postgres, S3/CDN, Resend, ABR |
| `startline/staging/app` | Staging runtime config: non-prod Cognito, Stripe test keys, Postgres, S3/CDN, Resend, ABR |
| `startline/docs` | Outline documentation server only |

**Which workflow may read what.** PR checks read no secret at all: anything a PR
workflow can read, unmerged PR code can read, and Secrets Manager grants a whole
JSON secret rather than single fields. `startline/automation` and the app secrets
belong to workflows on protected branches (`deploy.yml`, `terraform-apply.yml`).
The one PR-time credential, the Gitleaks license, is a repository secret.

**Setup:** `cp main-checkout/.env.local .env.local` in each worktree. Override `DATABASE_URL` to local Docker (`postgresql://postgres:postgres@localhost:5432/startline?schema=public`). Deployed environments run Postgres on **Neon** (two projects, `startline-prod` + `startline-staging`, Sydney), managed by Terraform (`startline-infra/startline-web-app/neon.tf`, provider `kislerdm/neon`). The Neon connection strings are the `DATABASE_URL` branch variables; `neon_api_key`/`neon_org_id` live in `startline/automation`. Org plan is Free — 6 h PITR only.

### Runtime vs build-time variables

The running server reads its environment from `.env.production`. preBuild
writes that file from the `startline/<env>/app` secret, and because
`next.config.ts` sets `output: "standalone"`, `pnpm build` copies it into
`.next/standalone`, which is inside the artefact Amplify ships.

An Amplify **branch** environment variable is visible to the build and not to
the route handlers. `STRIPE_SECRET_KEY` sat on the staging branch, listed in
the console, and was still undefined at runtime (#363).

So anything the server reads at runtime (`STRIPE_SECRET_KEY`,
`STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_WEBHOOK_SECRET`, `STRIPE_ACCOUNT_EVENTS_SECRET`, `RESEND_API_KEY`, `RESEND_FROM`,
`TURNSTILE_SECRET_KEY`, `ABR_GUID`, `ENTRY_CLAIM_SECRET`, `EDGE_SHARED_SECRET`,
`DATABASE_URL`) has to be in the app secret. Terraform puts the runtime
secrets in both places from one list, `runtime_secrets` in
`startline-infra/startline-web-app/modules/environment/main.tf`; add a new one there.

Terraform owns only the *generated* half of the app secret (Cognito ids, Neon
URL, bucket, CDN, site URL, `GUEST_EMAIL_VERIFICATION_SECRET`,
`TURNSTILE_SECRET_KEY`, `ENTRY_CLAIM_SECRET`) plus the whole branch variable map.
`ENTRY_CLAIM_SECRET` signs the "Add to my profile" link in entry confirmation
emails (`lib/entry-claim-token.ts`). Without it the emails go out with no link;
rotating it voids every link already sent. The third-party
credentials are owned by the app secret itself: Terraform reads the secret and
merges the generated keys over the top, so `startline/automation` is no longer
their source. A prod apply fails its precondition rather than silently clearing
a missing key.

**Rotating a runtime credential:** set it on the app secret that owns it —
`startline/prod/app` or `startline/staging/app` — and rebuild that branch. No
Terraform change and no apply needed. The keys an environment owns are
`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_WEBHOOK_SECRET`, `STRIPE_ACCOUNT_EVENTS_SECRET`,
`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `RESEND_API_KEY`, `RESEND_FROM` and
`ABR_GUID`. Anything the app needs that Terraform generates still goes through
`startline-infra/startline-web-app/modules/environment/main.tf`.

A branch variable or app secret set by hand in the Amplify console is still
deleted on the next apply: Terraform owns the branch variable map.

To check an environment without credentials, POST an empty body to
`/api/stripe/webhook`: `400` means the server has `STRIPE_SECRET_KEY`, `500`
means it does not.

### Cloudflare edge secret

Behind Cloudflare and CloudFront, the nearest `X-Forwarded-For` hop is a
Cloudflare edge shared by a whole region, so rate limits need the visitor's
own address instead. A Cloudflare Transform Rule sends `x-startline-edge:
<EDGE_SHARED_SECRET>` on every forwarded request (`lib/edge-proof.ts`). With the
secret set, `getClientIp` believes `CF-Connecting-IP` only on requests carrying
it, and middleware answers 403 to anything without it (bar `/api/internal/*`),
so the app is served only through Cloudflare. Without
the secret nothing is trusted and nothing is refused, which is local dev.

**Order matters:** deploy the Transform Rule first, then set the secret on the
app secret and rebuild. The other way round refuses every request.

## Stripe Connect (Accounts v2)

Organiser accounts are created with Accounts v2 (`POST /v2/core/accounts`),
not v1 `stripe.accounts.create` (#379). Stripe turns v1 off by default on new
platforms, so the "Accounts v1 support" API policy is no longer needed. All of
it lives in `lib/stripe-connect.ts`:

| Concern | v2 shape |
|---|---|
| Account | `dashboard: "express"`, AU individual, `fees_collector`/`losses_collector` `application`, `merchant.card_payments` + `recipient.stripe_balance.stripe_transfers` |
| Onboarding link | `v2.core.accountLinks`, `configurations: ["merchant", "recipient"]` |
| Manual payouts | v2 accounts have no payout schedule; `/v1/balance_settings` with `Stripe-Account` sets `manual`. The connect route does it on every call |
| Onboarded | `charges_enabled`/`payouts_enabled` are gone. `connectStatusFromAccount`: card payments, transfers and payouts capabilities all `active` |

Accounts created on v1 stay on v1 with no migration. The v2 API reads and
links them, and the v1 endpoints the rest of the app uses (destination charges,
`reverse_transfer` refunds, `payouts.create`) take either kind of id.

**v2 account events do not reach `/api/stripe/webhook`.** They are thin events
delivered by a separate Stripe *event destination* to
`/api/stripe/account-events`, signed with its own secret
(`STRIPE_ACCOUNT_EVENTS_SECRET`). The v1 `account.updated` handler stays for v1
accounts. Per Stripe mode, once:

1. `STRIPE_SECRET_KEY=sk_... pnpm stripe:account-events https://<host>`
   creates the destination and prints its signing secret (the Dashboard can reveal it again later).
2. Store it on the environment's own app secret as
   `STRIPE_ACCOUNT_EVENTS_SECRET` (`startline/prod/app` for live,
   `startline/staging/app` for test), then rebuild that branch.

Locally, `pnpm stripe:listen:accounts` forwards the same events. Without the
secret the route answers 503 and onboarding only completes when the organiser
returns from Stripe to `/organiser/payments/return`. The secret is not in the
prod precondition list yet, so a missing one does not fail an apply.

**v1 accounts' `account.updated` needs a Connect-scope endpoint (#607).**
Stripe sends a connected account's events only to an endpoint that listens
to *connected accounts*, never to the platform endpoint that carries
`payment_intent.succeeded`. Add a second endpoint at the same
`/api/stripe/webhook` URL, scoped to connected accounts, subscribed to
`account.updated`, and store its signing secret as
`STRIPE_CONNECT_WEBHOOK_SECRET` on the environment's app secret. The route
tries the platform secret first, then this one, and only accepts
connected-account events under it. Without it, v1 organisers who close the tab
mid-onboarding stay "not ready to accept payments". `pnpm stripe:listen` sends
both kinds under one secret, so local dev does not need it.
### Webhook event subscriptions

`/api/stripe/webhook` is configured by hand in the Dashboard, so adding an event
type in code means adding it there too, in **both** Stripe modes:
`payment_intent.amount_capturable_updated`, `payment_intent.succeeded`,
`payment_intent.payment_failed`, `account.updated`, `charge.refunded`,
`charge.dispute.created` and `charge.dispute.closed`. Subscribe a new type
*before* deploying the code that needs it: the current handler acknowledges
types it does not know.

### Paid checkout: authorise, then capture

A paid checkout's PaymentIntent is created with `capture_method: "manual"`
(#569). The capacity check when checkout starts does not hold a place, so an
event can fill while the athlete is at the card form.

- The card is only authorised when the athlete pays. The entry is written by
  `confirmPaidOrder` in `lib/paid-order-confirm.ts`, which captures the card
  inside the same transaction, under the event lock, before it commits. A
  failed capture rolls the entries back for Stripe's retry.
- A refused order (sold out, closed, price or team changed, blocked) has its
  hold released with `paymentIntents.cancel`, so it is never charged, and the
  buyer gets the "entry not confirmed" email. An intent that was already
  captured is refunded instead (`undoRefusedPayment`).
- It runs on `payment_intent.amount_capturable_updated`, and on
  `payment_intent.succeeded` for intents captured another way. The pay step and
  the 3-D Secure return page poll `/api/checkout/status`. That route runs the
  same confirm itself if the webhook has not, but only once the authorisation
  is 10 s old, so a late delivery does not strand the athlete. Confirming on the
  first poll would race every webhook, creating guest accounts twice and
  doubling contention for the event lock.
- The capture is sent with `maxNetworkRetries: 0`. stripe-node retries twice
  by default, which would let a slow capture outlast the 20 s transaction. The
  webhook retry plus the capture's idempotency key do the retrying.
- An uncaptured authorisation lapses after about 7 days. The lifecycle worker's
  sweep (`lib/authorisation-sweep.ts`, #638) backs up the webhook: it searches
  Stripe for checkout intents still `requires_capture` more than an hour after
  they were created, re-reads each one (the search index lags) and runs
  `confirmPaidOrder` on those still uncaptured: at most 5 per run, and none
  started after 10 s. It runs before the pending-order purge, which would
  delete the details it needs.
- A capture that Stripe refuses because the intent is already `canceled` (the
  hold lapsed or was released in the Dashboard) is a refusal, not an error: the
  claim is written and the athlete gets the "not charged" email. Throwing there
  would leave Stripe retrying a capture that can never succeed for 3 days.

### Refunds and disputes made in Stripe

A refund issued from the Stripe dashboard, or a card dispute, reaches the
database through `/api/stripe/webhook` (#550), handled in
`lib/payment-adjustments.ts`. The webhook endpoint must be subscribed to
`charge.refunded`, `charge.refund.updated`, `charge.dispute.created` and
`charge.dispute.closed` as well as `payment_intent.succeeded` and
`account.updated`, in **both** Stripe modes.
The endpoint is configured by hand in the Dashboard, so adding an event type
here means adding it there too.
Releasing an uncaptured hold also reports
`charge.refunded`; it is skipped because no money moved.

- Each refund or dispute is one `PaymentAdjustment` row, keyed on the Stripe id,
  so a redelivery is a no-op. Startline's own refunds carry `metadata.reason`
  (`entry_refund`, `event_cancelled`, `registration_refused`) and are skipped;
  any new refund path must set one too, or its refunds are counted twice.
- A refund that matches particular entries marks them `REFUNDED`. One that does
  not (a part refund on a group payment) leaves the entries alone and comes off
  the payout as `unallocatedCents`, and admins are emailed.
- An open dispute holds the event's payout (`DISPUTE_OPEN`). Lost, the entries
  become `REFUNDED` and Stripe's dispute fee comes off the payout. Won, the hold
  lifts.
- Anything that lands after the payout is flagged `afterPayout` and emailed to
  admins: the money has to be recovered from the organiser by hand (terms 5.6).
  `/admin/payouts` lists what each event still owes (`lib/organiser-recovery.ts`)
  until an admin marks each amount recovered (`PaymentAdjustment.recoveredAt`).
  Refunds Startline issues itself reverse the transfer, so they are not counted.
- A refund can fail after Stripe accepted it (a closed card).
  `charge.refund.updated` with `failed` sets `Registration.refundFailedAt` on the
  entries carrying that refund id and emails admins (`lib/refund-failures.ts`).
  The entry stays `REFUNDED`, is not retried automatically, and is listed under
  Failed refunds on `/admin/payouts` until an admin resolves it with a note.

## Uploads

**File bytes must never pass through a route handler on a deployed
environment.** Amplify runs on `platform = "WEB_COMPUTE"`, which is Lambda
backed, and a multipart request body is base64-encoded into the invocation
payload. The 6 MB payload ceiling therefore lands just under **4.5 MB of actual
file**, well below the 25 MB `lib/upload-limits.ts` allows for images. Anything in between
is rejected by the platform before the handler runs, and the reply is a **413
with a zero-length body**, so the client cannot even read a reason off it.

`pnpm upload:probe <base-url>` measures this against a deployed environment,
and the URL is required: this repo is public, so no environment is committed as
a default. It needs no credentials: an unauthenticated POST that reaches the
handler answers `401` with JSON, so the status says which layer replied.
Measured on staging:

```
 4.30 MB -> 401  reached our handler
 4.50 MB -> 413  killed by the platform, empty body
```

The probe also checks that `/api/upload/presign` exists, which is the real
regression test. **A 404 there means the environment is proxying uploads again
and anything over ~4.5 MB will fail.** Only the route's own `401` passes: a
`405` is the waitlist gate answering in its place, which used to pass. It exits
non-zero on either failure, so it can gate a deploy.

The browser uploads straight to S3 instead:

| Step | Endpoint | Does |
|---|---|---|
| 1 | `POST /api/upload/presign` | Authenticates for the type (`lib/upload-access.ts`), checks type/MIME/size, signs a POST scoped to `pending/{owner}/{type}/{uuid}.{ext}`. Returns no URL |
| 2 | `POST` to the S3 URL | Browser sends the bytes. No size ceiling |
| 3 | `POST /api/upload/complete` | Ranged GET of the first 16 bytes, magic-byte check, then copies the object to `uploads/…` (PDFs as `Content-Disposition: attachment`) and deletes the pending one. Only this returns the CDN URL |

Avatars are any signed-in user's; every other type needs an organiser session
(not suspended) or an admin. The CDN can only read `uploads/*`, so an object
that never passes step 3 is never served. `pending/` should also get a short
S3 lifecycle expiry in `startline-infra` so abandoned uploads are removed.

Each upload type carries its own MIME allowlist and size cap in
`lib/upload-limits.ts`, and both upload routes read them, so adding a type is
enough to enforce it everywhere. Every image type takes JPEG, PNG or WebP —
**no GIF anywhere** — and a file picker's `accept` must come from `TYPE_MIMES`
rather than `image/*`, or the dialog offers files the routes then refuse.

`lib/upload-client.ts` (`uploadFile`) drives all three and is the only thing
UI should call. `/api/upload` still exists and still reads bytes itself, but
only serves local dev and the Docker image, where there is no bucket — presign
answers `{mode:"proxy"}` and the client falls back to it.

Two things break this silently if forgotten:

- **CSP.** `connect-src` in `next.config.ts` must list the S3 origin. Without
  it the browser blocks the upload and nothing reaches the server logs.
- **Bucket CORS.** `bucket_cors_allowed_origins` in
  `startline-infra/web-app/main.tf` must cover the portal origins. Prod lists the
  three domains; staging is `*`.

Step 3 is not optional, and cannot be skipped: until it runs the object sits in
`pending/`, which nothing serves. Direct-to-S3 means the server never sees the
bytes in flight, so it is the only check that a file matching an image
Content-Type is actually an image.

## Error reporting

Every unhandled error, server or browser, is one `STARTLINE_ERROR env=<env> {json}` line
on stderr, built by `lib/error-reporting.ts`. Server errors arrive through
`onRequestError` in `instrumentation.ts`; browser errors through `app/error.tsx`,
`app/global-error.tsx` and `components/ClientErrorReporter.tsx`, which POST to
`/api/client-errors` (rate limited, 8 KB cap). Amplify sends stderr to
CloudWatch, where `startline-infra` (`monitoring.tf`) counts
`"STARTLINE_ERROR env=prod"` and alarms on it. `ENV` reaches the server through
the app secret. Keep the line's prefix unchanged or the filter stops matching. Query strings are stripped from
reported paths; never add request bodies or headers to a report.

## Portals and hostnames

Production splits the three portals across `startlineau.com`,
`organiser.startlineau.com` and `admin.startlineau.com`. Every other deployment
(Amplify branch domain, PR previews, local dev) serves all three from one host.
Cross-portal links must go through `lib/portal-domains.ts` so they stay relative
on single-host deployments and absolute in production; hardcoding either shape
breaks one of the two (issue #302).

Staging is the Amplify branch domain (`<branch>.<app-id>.amplifyapp.com`). No
`staging.` subdomain has ever been delegated, so do not add one to code, tests
or docs. Terraform resolves the staging `site_url` from the branch domain.
Tests never name a deployed host: use `localhost` so a unit test cannot depend
on, or point at, a real environment. Treating a `staging.` host as production is
what silently disabled bot checks there.

This repository is public, so the staging host is never committed: the upload
probe requires its base URL, and the deploy workflow publishes an environment
URL only for prod. Staging and PR previews answer with
`X-Robots-Tag: noindex, nofollow` and a `Disallow: /` robots.txt
(`middleware.ts`, `app/robots.ts`), because a branch deployment serves a
crawlable copy of the product against the staging database.

Cognito cookies are scoped to `.startlineau.com` in `components/AmplifyProvider.tsx`
so a single sign-in covers all three portals. Host-only cookies left the
organiser portal permanently signed out in production.

### Public site visibility (waitlist)

`PUBLIC_SITE_MODE` decides what production shows the public. It covers all
three portals: `startlineau.com` (and `www.`), `organiser.startlineau.com` and
`admin.startlineau.com`. Staging, PR previews and local dev serve the real site
whatever it says. Unset or unrecognised means `waitlist`, so a missing value on
the production app secret cannot open the site by accident.

| Value | Production hosts |
|---|---|
| `waitlist` (default) | Anonymous visitors get `/waitlist` on every production host; `/terms`, `/privacy`, `/cookies` get their `app/waitlist/(legal)` copies. Signed-in organisers keep their portal. `admin.startlineau.com/admin/login`, auth and API paths stay reachable so staff can sign in |
| `live` | The real site, with the usual organiser/admin portal protection |

The gate is in `middleware.ts`; the apex allowlist of paths that stay reachable
while waitlisted (waitlist API, Stripe webhooks, the lifecycle worker, the
organiser sign-up door, provider callbacks, check-in, assets) is
`lib/site-mode.ts`. The organiser and admin hosts additionally keep `/auth`,
`/api` and build assets reachable, plus `/admin/login`. Adding to either list
widens what the public can reach without signing in, so each entry needs a
reason.

**Reviewing a production deploy before launch.** Sign in to the production admin
portal (`admin.startlineau.com/admin/login`) and open `startlineau.com` in the
same browser. Middleware verifies the Cognito access token and lets requests
through only for members of the `admins` group; the response is marked
`private, no-store` so a shared cache cannot serve the staff view to anyone else.
An ordinary athlete session, a stale token or a tampered one gets the waitlist.
The shared `.startlineau.com` cookie is what carries the session across.

**Launching.** `PUBLIC_SITE_MODE` is owned by the infra stack, not set by hand:
it is `generated_app_config` in `startline-infra`, per environment, under
`local.environments` in `startline-web-app/main.tf` (`prod` starts on `waitlist`,
`staging` on `live`). Flip prod to `live`, apply, then rebuild the `prod` branch.
An apply alone is not enough — the value is inlined at build time.

It is listed under `env` in `next.config.ts`, so Next inlines it at build time
(middleware's Edge runtime cannot be trusted to see an arbitrary runtime
`process.env` read). The preBuild writes `.env.production` from the app secret
before `next build`, so the deploy's value is the one that is baked in. It is not
`NEXT_PUBLIC_*` and nothing in the client reads it. Setting the key by hand on
`startline/prod/app` is reverted on the next apply: Terraform owns that key.

`PUBLIC_SITE_MODE` is not a deployment switch. Environments stay separate:
`main` deploys to the staging Amplify branch with staging configuration, `prod`
deploys to production. To put tested `main` code on production, PR `main` into
`prod`; do not point the production environment at `main`.

## Auth (Cognito)

JWT verification in `middleware.ts` via `jose`. Tokens in Cognito-managed cookies. Only Cognito group: `admins`. Authorisation at DB level (Prisma).

### Account model

Every user has a **User** record (created on first login). Users can create an **Organiser** profile (1:1). Organiser records can be verified (auto-publish events) or unverified (admin approval needed). See `lib/amplify-server.ts` for session helpers (`ServerSession`, `UserSession`, `OrganiserSession`, `AdminSession`).

Admin alerts (new event to review, review reported) go to every deliverable
address in the Cognito `admins` group at send time, through
`lib/admin-notification-recipients.ts`. Group membership is the source of truth,
so a new admin is reached before their first admin-portal sign-in. The `Admin`
row is still created on that first visit and kept for audit and review
attribution; do not use it to choose notification recipients.

Organiser notifications belong to the organisation, not to a person. Event
approved/rejected emails go to the list built by
`lib/organiser-notification-recipients.ts`: the account email, the onboarding
contact email and every OWNER, plus MANAGERs while `Organiser.notifyManagers`
is on. The same flag decides whether a MANAGER sees the in-app feed. Only an
OWNER can change it (`PATCH /api/organiser/profile`).

Each kind of notification also has its own switch on the organisation
(`notifyEventApproved`, `notifyEventRejected`, `notifyNewRegistration`,
`notifyEventFinished`), owner only as well. Off means no feed entry and no email: anything that sends one must
check `wantsNotification` from `lib/organiser-notification-preferences.ts`.

The "event finished" notice (`lib/notify-event-finished.ts`) is sent by the
lifecycle worker, not by the bulk archive itself: each sweep claims archived
events whose `Event.finishedNotifiedAt` is still null, so it goes out once.
Events archived before it existed were backfilled as already told.

A finished race opens the athlete's summary at `/races/[registrationId]`
(`lib/race-summary.ts`). It is visible exactly where the race is listed on a
profile: to its owner always, to anyone while that profile is public.

The seed creates these users in Cognito, and sets one shared password for them,
only in a pool listed in `SEED_COGNITO_WRITE_POOLS` (your own development pool,
never staging or prod). The password is `SEED_PASSWORD` if set, otherwise a new
random one printed at the end of the run. Against any other pool the seed only
reads the existing users' subs. The seed refuses to run with `ENV=prod` or
`NODE_ENV=production`. The admin seed user has to set up an authenticator app
at first admin sign-in: admin access requires one (`lib/admin-mfa.ts`).

| Email | Notes |
|---|---|
| `marcus.stirling@startline.test` | Admin (`admins` group), MFA enabled in seed |
| `sarah.mitchell@startline.test` | User + Organiser (Apex Endurance Events, verified) |
| `jade.nguyen@startline.test` | User + Organiser (Coastal Fitness Collective) |
| `harper.jones@startline.test` | User only — the seed's one account with no organisation |

Old Cognito users from previous seeds not auto-removed — delete manually or via Terraform reset.

`middleware.ts` routes by hostname in production. Dev mode (`NODE_ENV=development`) skips all domain checks — everything at `localhost:3000`. Protects path lists: `ORGANISER_PROTECTED`, `ADMIN_PROTECTED`.

### Getting into the organiser portal

"Organiser Login" (`/organiser`) and "Become an organiser" (`/organiser-setup`)
are two doors to one journey. Neither asks the visitor which they are; both
resolve it server-side from what they already have (#338):

| Visitor | `/organiser` | `/organiser-setup` |
|---|---|---|
| Owns or belongs to an organisation | `/organiser/dashboard` | `/organiser/dashboard` |
| Signed in, no organisation | `/organiser-setup` | the setup form |
| Signed out | the landing page | sign-in prompt, then the form |

`getOrganiserSession()` is what "has an organisation" means, so a MANAGER on
someone else's organisation counts and is never offered a second one. Keep both
gates server-side: `AuthContext` only learns about memberships after a fetch, so
a client-side check flashes the wrong page first. The athlete header dropdown
lists each organisation the visitor belongs to. It does not offer to set one
up: that door is the footer and the organiser landing page.

### Admin-created organisations

Startline lists events for organisers who are not on the platform yet. An admin
creates the organisation in Organisers → Add organisation
(`POST /api/admin/organisers`), posts its events through `/admin/events/create`
as usual, then sends a claim invite. All of it lives in `lib/organiser-claim.ts`.

| Piece | How |
|---|---|
| Unclaimed | `Organiser.pendingClaim`, no members. Verified by default, so admin-posted events publish at once |
| Claim invite | An `OrganiserInvite` with `role: OWNER`, 14 days, sent from the card or at creation. Same token hashing, accept page (`/organiser/invite`) and verified-email check as an Owner's manager invite |
| Accepting | `/api/organiser/invites/accept` clears `pendingClaim` in the same transaction that adds the OWNER, so only one acceptance wins and none once it is owned |
| Emails | `organiserNotificationRecipients` returns nobody while `pendingClaim` is set: the addresses were typed by Startline. Any new caller must select `pendingClaim` (it is required in the type) |
| `/organiser-setup` | The organiser email is unique. Signing up with an address an unclaimed organisation uses answers 409 `CLAIM_AVAILABLE` and emails that account the claim link |

Paid Startline events for an unclaimed organisation stay Pending: approval
still needs the organiser's own ABN and Stripe onboarding, which they do after
claiming. Free and external-link events need neither.

### Google and Apple sign-in

Both go through Cognito's hosted endpoint, never straight to the provider:
the browser goes to `NEXT_PUBLIC_COGNITO_DOMAIN`, the provider returns to
Cognito's `/oauth2/idpresponse`, and Cognito returns to `/auth/callback` on the
host that started it. Amplify's OAuth listener (imported in
`components/AmplifyProvider.tsx`) swaps the code for tokens there.

| Piece | Where |
|---|---|
| Domain, providers, callback URLs, pre sign-up trigger | `startline-infra`, `startline-web-app/modules/environment` |
| Keys | `startline/ci-bootstrap`: `google_client_id_<env>`, `google_client_secret_<env>`, `apple_client_id_<env>`, `apple_team_id`, `apple_key_id`, `apple_private_key` |
| Buttons, return path, error copy | `components/SocialSignInButtons.tsx`, `lib/social-sign-in.ts` |
| Callback | `app/(user)/auth/callback/` |
| Manage linked accounts | `components/settings/SignInMethodsCard.tsx`, `app/api/user/sign-in-methods/`, `app/(user)/auth/link/callback/` |

- **The Cognito hosts are `auth.startlineau.com` (prod) and
  `auth-staging.startlineau.com` (staging).** Each one's `/oauth2/idpresponse`
  is registered by hand in Google Cloud and in the matching Apple Services ID
  (`com.startlineau.auth`, `com.startlineau.auth.staging`). Change a host and
  both consoles must change too. Both environments use their own domain so
  Google can brand-verify the consent screen as Startline, and each is a
  DNS-only CNAME in Cloudflare that must stay unproxied. `startline-infra`'s
  README owns the DNS and certificate setup. The `sl-staging` prefix stays in
  Terraform as the fallback if the staging custom domain is removed, but is not
  the host users sign in through. Local dev shares the staging pool, so
  `.env.local` must use `auth-staging.startlineau.com` too.
- **Callback origins are a fixed list** (`oauth_origins` in the infra root
  module): the three prod hosts minus admin, the staging branch domain and
  `http://localhost:3000`. PR previews get no social sign-in, since Cognito
  takes no wildcards.
- **One person, one Cognito user.** The pre sign-up trigger links a Google or
  Apple sign-in to the existing user with the same verified email. Cognito
  fails that first linked attempt with "Already found an entry for username";
  the callback retries once and it goes through. Accounts with an authenticator
  app or in `admins` are refused, because provider sign-in skips Cognito's TOTP
  check. A password sign-up for an email that only has a Google or Apple user
  is refused too.
- **Managing links.** Settings → Login & security lists the Google and Apple
  identities on the account and can connect or disconnect either. Linking has
  its own callback, `/auth/link/callback`, because the provider authorization
  must not become a sign-in as the provider's own Cognito user. The browser
  holds the state and PKCE verifier in httpOnly cookies; the server exchanges
  the code, deletes the throwaway external profile Cognito created, then calls
  `AdminLinkProviderForUser`. An identity already attached to another local
  account is refused rather than merged.
- **Set a password before disconnecting.** A provider-only account can add a
  password to the existing Cognito profile, but cannot disconnect a provider
  until that password exists. TOTP does not count, since provider sign-in skips
  it. The password keeps the same Cognito subject, so the app account and its
  data stay put. The password route is `/api/user/password`.
- **Provider-managed email.** An in-app email change is only offered once every
  Google/Apple identity is disconnected; until then the provider owns the
  address and can write it back on the next sign-in.
- **Recovery codes.** Setting up the authenticator app issues ten one-time
  codes and shows them once; only their SHA-256 is stored (`RecoveryCode`).
  `/auth/recovery` proves the password with Cognito, spends a code, and turns
  TOTP off so it can be set up again. Codes are replaced on every setup and
  cleared when TOTP is turned off. There is no email fallback: email is the
  account's root identity, and for provider accounts the provider owns it.
- **TOTP is password-only.** The authenticator app is a Cognito challenge on the
  password flow. A linked Google/Apple sign-in may bypass it, so the settings
  copy says so and setup needs a password. On the sign-in path the pre sign-up
  trigger refuses an account with TOTP enabled. Settings is the exception:
  connecting or disconnecting Google/Apple on such an account needs the password
  and a code (`verifyAuthenticatorStepUp` in `lib/cognito-sign-in-methods.ts`),
  and the link callback only links it with the signed grant that check issues.
  Admins are refused on every path. Turning TOTP off takes the same password and
  code, so a session cannot switch it off and then link without one.
- **Infra must allow the link flow.** Both environments' `callback_urls` need
  `${origin}/auth/link/callback` on the link client
  (`NEXT_PUBLIC_COGNITO_LINK_CLIENT_ID`). The Amplify role needs
  `cognito-idp:AdminLinkProviderForUser`, `cognito-idp:AdminDisableProviderForUser`,
  `cognito-idp:AdminInitiateAuth`, `cognito-idp:AdminRespondToAuthChallenge` and
  `cognito-idp:AdminSetUserMFAPreference` (recovery).
  `AdministratorAccess-Amplify` does not include these. `LINK_GRANT_SECRET` signs
  the grant between the password check and the callback; it is server-only.
- `NEXT_PUBLIC_SOCIAL_SIGN_IN` lists the providers whose keys exist, and the
  buttons render only for those. Without `NEXT_PUBLIC_COGNITO_DOMAIN` there are
  none, which is local dev unless `.env.local` sets it.
- `connect-src` must keep `https://*.auth.ap-southeast-2.amazoncognito.com`,
  or the browser blocks the token exchange and the callback hangs.

### MFA

- **TOTP authenticator app** via Cognito (OPTIONAL, software token MFA). Admin seed user has MFA preference enabled. Set up, turned off and password changes go through `app/api/user/mfa/route.ts`; turning it off must tell Cognito, not only flip `User.mfaEnabled`.
- **No passkeys.** They are out of scope for the MVP: sign-in is password (`USER_SRP_AUTH`) plus the optional authenticator app, or Google / Apple (below).
- **Sign out everywhere** in Login & security revokes every session for the account (`signOut({ global: true })`), not just this browser's.
- The setup QR code is drawn in the browser with `qrcode`. Never put the TOTP secret in a URL sent to another service.

### Account menu

`components/AccountMenu.tsx` is the one account menu, rendered by both
`NavBar` and `OrganiserNavBar` as the desktop avatar dropdown and inside the
phone menu. Rows and order are fixed: Home, Athlete profile, the visitor's
organisations, Settings, Sign Out. Change it there, never in a navbar.

### Settings menu

One menu for the whole account, `components/settings/SettingsModal.tsx`, mounted in both the athlete and organiser layouts and opened with `useSettings().open(section?)`. It sits directly above Sign Out in every account dropdown.

| Group | Sections | Shown to |
|---|---|---|
| My account | `profile`, `details`, `alerts`, `security` | Everyone signed in |
| Organisation | `organisation`, `members`, `notifications`, `payments` | Owners and managers, for the active organisation |
| Privacy | `cookies` | Everyone signed in. Site-wide, so it belongs to neither group above |

- `?settings=<section>` on any page opens the menu on that section. `/settings/security` redirects to it.
- "Edit Profile" on the athlete and organiser profile pages opens the matching section. There is no separate edit-profile modal.
- Organisation images save on their own through `PATCH /api/organiser/profile`. The text fields save only on Save (`PUT`).
- Login & security also holds changing the sign-in email (`/api/user/email`,
  a code to the new address first) and deleting the account (`/api/user/account`).
  Email changes are refused while a Google/Apple identity is linked; disconnect
  it first so the provider cannot overwrite the new address.
- Deleting an account keeps the person's entries, detached, because they are
  the organiser's records. It is refused while they are the only owner of an
  organisation; they transfer ownership or delete it. An organisation can only
  be deleted while it has never taken an entry (`lib/account-deletion.ts`).
- Athletes can turn off "new event from an organiser you follow"
  (`User.notifyFollowedOrganiserEvents`) and review reminders
  (`User.notifyReviewReminders`). Entry emails are always sent.

### Review reminders

The morning after an event finishes (09:00 in the event's timezone), the
lifecycle sweep asks each athlete who raced it to review the organiser, once,
by email and feed notice (`lib/review-reminders.ts`). "Who raced it" is the
own-entry rule from `lib/own-entry.ts`, the same one the review route checks
(`lib/review-eligibility.ts`): a teammate entered by email is asked and can
review, the buyer of their place is not. Each athlete is claimed by stamping
`Registration.reviewReminderSentAt` conditionally; `Event.reviewRemindersSentAt`
only marks the event as done. Links go to `/organisers/<id>?review=<eventId>`
(`reviewFormPath`), which opens the form, or sign-in first.
- Section fetches must ignore a reply that arrives after cleanup: in development the effect runs twice, and the late reply overwrites what was typed or toggled.

## Editing events

Organisers can edit an event while it is DRAFT, PENDING, REJECTED or live
(APPROVED). Once it is underway or archived it is locked
(`lib/event-edit-policy.ts`). A verified organiser's edit of a live event keeps
it live: it is not sent back to review, and followers are not notified again.

An unverified organiser's edit of a published event does not change the listing.
It is stored as a pending `EventRevision` and an admin has to approve it
(`lib/event-revision.ts`). The current offer stays on sale until then. A
rejection leaves the live event untouched. Refund entitlements are written only
when the revision is approved, not when the organiser saves.

**Change log.** `EventChange` is an append-only record of what each event said
and when, kept so that a dispute about the original details can be settled
from the record. The rules live in `lib/event-change-log.ts`:

| When | Row |
|---|---|
| An event first leaves DRAFT (at creation or by a later edit) | `BASELINE`: every populated field |
| Any later edit, by the organiser or an admin | `EDIT`: each changed field with its from and to values |
| The first edit to an event published before the log existed | a `SYSTEM` `BASELINE`, written before that edit's own row |

Each row is written in the same transaction as the edit it describes. No route
updates or deletes a row, and the rows outlive the event (`eventId` is set to
null and `eventTitle` is kept). Organisers and admins see the log in the Change
history panel on the event page (`/api/{organiser,admin}/events/[id]/changes`).

**Refund policy: an organisation default, with a per-event override (#580).**
Settings → Refunds (`OrganisationRefundsSection`, owner only) holds
`Organiser.refundTiers` and `refundPolicy`. Saving copies them to every event
with `Event.refundFollowsOrg` true. The listing editor's refund card shows the
organisation's policy and can set one for that event alone
(`refundFollowsOrg: false`, a preset plus notes); "Use my organisation's
policy" switches it back. Organiser and admin edits resolve the policy through
`resolveEventRefundPolicy`, and both create routes through
`newEventRefundPolicy` (`lib/organisation-refund-policy.ts`), so an admin follows
the same rules. Whenever an event's tiers change, by any route,
the tiers each existing entry was sold under are frozen first into
`Registration.soldRefundTiers` (`freezeEventRefundTiers`,
`saveOrganisationRefundPolicy`), so a change, stricter or not, only reaches
athletes who enter after it. That is why a stricter policy is allowed after
sales start. A PATCH that leaves `refundFollowsOrg` out does not change a
following event's tiers. Athletes see the policy as dates
(`describeTiersWithDates`) on the event page, at checkout and in the
confirmation email. The `none` preset is "No change-of-mind refunds", never
"No refunds": the Australian Consumer Law rows (`ACL_REFUND_NOTE`) apply
whatever the preset says.

Change-of-mind refunds owe nothing inside 24 hours of the start
(`refundWithinCutoff`, applied by `changeOfMindQuote` when the athlete asks).
The athlete can still ask: a material change or an event not delivered is owed
at any time, and the organiser may choose goodwill. Nothing blocks issuing a
refund inside 24 hours.

**Paid refunds are a support ticket about one entry.** Activity has no refund
button for a paid entry; it links to `/refunds?registration=<id>`, which opens a
`SupportTicket` linked to that entry (`registrationId`), takes the policy quote
and moves the entry to `REFUND_REQUESTED`. `/support` redirects there for links
in old emails, keeping `registration` and `event`. Either the athlete whose
place it is or the buyer who paid for it can ask (`canRequestRefund` in
`lib/own-entry.ts`); the refund goes back to the paying card either way. A
request that names no entry is refused. One open request per entry.

**No requests once the event is over.** `eventHasEnded` (`lib/refund-policy.ts`)
uses the payout's own rule: `endDate ?? eventDate` before today's Sydney date.
From then on the organiser may already be paid out, so `/api/support` answers
409 and points to Contact, the form does not list the entry, and Activity hides
its "Request a refund" link (`eventEnded` on `/api/user/registrations`). A late
claim (an event not delivered as advertised) is handled by Startline staff. A
cancelled event never needs a request: it refunds itself.

A paid entry's confirmation email also carries a "Request a refund" link
(`/refunds?event=…&t=…`), for an athlete entered under an address they don't
sign in with. The token is signed like the "Add to my profile" link
(`ENTRY_CLAIM_SECRET`, `lib/entry-claim-token.ts`) under its own purpose, so
neither link works as the other. It counts as ownership without signing in,
stops working once the entry's address changes, and the ticket is recorded
against the entry's address (`lib/entry-refund-link.ts`). A genuine link to an
entry that cannot be refunded (already requested or refunded, cancelled,
finished, free) says why (`refundLinkProblem`) instead of calling the link
expired or asking for a sign-in; the link is useless after the event, which is
its effective expiry. Without the secret
the email goes out with no link. `POST /api/user/registrations/[id]/refund-request`
answers 409 for a paid entry and still cancels a free one. Issuing the money
stays with staff on the admin registrations page.

**Material changes.** A change to the date, times, venue, address, city, state,
discipline or format is material. Material text is compared ignoring case and
spacing. A material change is recorded in the change log and the athletes
already confirmed are told in-app and by email. There is no automatic refund:
anyone affected asks on the Refunds page. That happens when the change becomes the
public offer: immediately for a verified organiser, and only after an admin
approves a revision for an unverified one.

**The organiser decides; Startline issues (#570).** A refund request is a
`SupportTicket`. The organiser approves or declines it at `/organiser/refunds`,
and that is the decision. Startline issues the Stripe refund for an approved
request from the admin registrations page (`lib/issue-entry-refund.ts`: the
policy amount frozen onto the entry, booking fee retained, transfer reversed
proportionally) and marks the ticket refunded at `/admin/refunds`. The rules are
in `lib/refund-ticket-rules.ts`:

- The organiser has 3 business days (Mon–Fri, no public holidays) to respond.
  After that an admin may decide it, recorded as `NO_RESPONSE`.
- Any other admin decision is an **override**: it needs a note, is written to
  the audit log as `REFUND_TICKET_OVERRIDE`, and the organisation gets an
  in-app notice and an email (always sent, no preference switch). The admin
  route answers 409 to a plain decision on a ticket the organiser decided.
- The organiser's decision (`organiserDecision`, `organiserNote`, …) and
  Startline's (`adminDecisionKind`, `adminNote`, …) are separate columns, so an
  override never erases what the organiser said. `status` is the effective one.
- Change-of-mind refunds stop 24 hours before the start (`refundWithinCutoff`).

**Cancelling an event refunds everyone, in full.** Once an event has entries it
can't be deleted (Registration→Event is RESTRICT); it is cancelled instead, by
an organisation OWNER (`POST /api/organiser/events/[id]/cancel`) or an admin
(`POST /api/admin/events/[id]/cancel`, audited as `CANCEL_EVENT`). There is no
policy, cut-off or review step: `lib/event-cancellation.ts` refunds every paid
entry everything it paid at checkout (`entryCancellationOwedCents`: ticket
price, plus the booking fee under the athlete fee structure, less anything
already refunded under the policy), and releases free entries.

- Startline returns its booking fee on a cancellation
  (`refund_application_fee: true` with `reverse_transfer`), so the organiser's
  transfer comes back in full and it pays no fee on sales it had to give back.
  Ordinary refunds keep the fee (`REFUND_APPLICATION_FEE = false`).
- The event flips to `CANCELLED` under the per-event entry lock checkout uses.
  A payment that lands afterwards is refused and refunded in full, fee
  included, by the Stripe webhook.
- Each paid entry gets `cancelRefundStatus`: `PENDING`, then `DONE` or `FAILED`
  with the reason. The cancel request refunds the first 10; the lifecycle
  worker's one-minute sweep (`event_lifecycle_reconcile` in `startline-infra`)
  does the rest and retries a `FAILED` entry every 15 minutes until it goes
  through. The admin event page lists the refunds and "Retry now" retries
  failures immediately. Refunds carry an idempotency key and
  `metadata.registrationId`, so a retry after Stripe forgets the key finds the
  earlier refund rather than making a second one.
- A cancelled event is never paid out (`lib/payout.ts`) and can't be edited,
  by the organiser or an admin.
- A cancelled event's open refund tickets are closed as refunded, the
  organiser's registrations PATCH and new refund tickets are refused, and the
  event page stays reachable with a notice.
- If the organiser has already been paid out, the reversal can leave the
  connected account negative and Stripe debits the platform. That is accepted:
  the athlete is refunded regardless.

## Mobile app

The iOS and Android apps (`StartlineAU/startline-mobile-app`) are a Capacitor
shell that loads this site, so product changes ship with a web deploy. Native
behaviour lives here, behind `isNative()` in `lib/capacitor.ts`, and a browser
never runs it.

A separate Expo app (`StartlineAU/startline-native-mobile-app`) is being built
as the native replacement. It calls the JSON APIs directly rather than loading
the website. Native requests may authenticate with
`Authorization: Bearer <Cognito access token>` plus `X-Id-Token: <Cognito ID
token>`. `lib/amplify-server.ts` verifies both, requires the same `sub`, and
checks the access token's `client_id` and ID token's audience. Cookie auth is
unchanged. `getRequestAccessToken()` returns the bearer token for routes that
call Cognito as the signed-in user, falling back to the Amplify cookie.

The native app cannot render Cloudflare Turnstile itself. On production it opens
`/mobile/challenge` in the system browser, which returns a short-lived token to
`com.startlineau.app://turnstile`; the app retries the protected request with
`turnstileToken`. `assertTurnstile()` returns `BOT_CHECK_REQUIRED` or
`BOT_CHECK_FAILED` so the app knows when to start that flow. Never add a static
mobile bypass header.

| Concern | Where |
|---|---|
| Status bar, splash screen, Android back button, deep links | `setUpNativeShell()` in `lib/capacitor.ts`, called by `components/NativeLinkHandler.tsx` |
| Other sites open in the system browser, not the webview | `NativeLinkHandler` |
| Google and Apple sign-in | `lib/native-oauth.ts` |
| App-link verification files | `app/.well-known/*`, values in `lib/mobile-app.ts` |

- **Social sign-in can't use Amplify's redirect in the app.**
  - Google refuses OAuth in embedded webviews, so the hosted page opens in the
    system browser.
  - It returns to `com.startlineau.app://auth/callback`.
  - Amplify's listener would swap the code with a same-origin redirect URI that
    doesn't match, so `lib/native-oauth.ts` runs the PKCE flow itself and
    stores the tokens through `cognitoUserPoolsTokenProvider.tokenOrchestrator`,
    exactly as Amplify's code flow does.
  - The scheme must be in both Cognito app clients' callback and logout URLs
    (`startline-infra`) and in the app's manifest and `Info.plist`.
- **App links.** `/.well-known/apple-app-site-association` and
  `/.well-known/assetlinks.json` answer 404 until `APPLE_TEAM_ID` (build-time
  env) and `ANDROID_CERT_SHA256` in `lib/mobile-app.ts` are filled in. The
  paths in `APP_LINK_PATHS` must each have a native screen; organiser pages
  stay on the web. Both files are on the waitlist gate's allow-list because
  the OS fetches them from the apex and from `www`.
- **Sign-out in the app is local.** It clears the tokens without visiting
  Cognito's logout page. The system browser keeps its own Cognito session, so
  the next Google sign-in may not ask which account to use.

## Emails

Every transactional email is a React Email template in `emails/`, built on
`emails/components/shell.tsx` (logo header, card, footer, legal line) and
rendered through `emails/render.ts`, which also produces the plain-text part.
`lib/email.ts` holds the `build*` (subject + html + text) and `send*` pairs;
the contact, feedback and waitlist routes render their own templates. Do not
write HTML strings by hand: templates escape their values.

- **Tokens** come from `design/design.md` via `emails/components/tokens.ts`.
- **No SVG images.** Gmail and Outlook drop them. The logo and icons are PNGs in
  `public/email`, generated by `pnpm email:icons`.
- **No gradients** on the CTA: Outlook paints nothing. Solid `#B3E153`, ink text.
- **Dates and places** go through `lib/email-format.ts` (`Sat, 21 Nov 2026`,
  `7:00 AM`, `Melbourne VIC`), never the stored `yyyy-mm-dd` / `HH:mm`.
- `pnpm email:preview` renders every email to `.email-preview/` for a look in a
  browser.

## Listing editor

Organisers (and admins) create and edit events on the event page itself
(#528), not in a step wizard. `components/event/EventPageEditor.tsx` renders
`EventDetailView`, the same component as `/events/[id]`, with `mode="edit"`
and `slots` swapping regions for their controls
(`components/event/event-form/regions.tsx`), so the form is its own preview.
Change the public layout in `EventDetailView` and the editor follows; never
copy the layout into the editor.

What is still required comes from `missingRequirements` in
`event-form/shared.tsx`; each entry names a region (`region-<id>` on the page),
which the header checklist scrolls to and opens. Publish opens the checklist
while anything is missing, and otherwise a dialog where the organiser agrees to
the terms; a live event saves without it. Date, format and intensity open the
next unfinished row by themselves once answered (date waits while its picker is
open). Time, location and divisions wait for Next, because each is complete
before its optional fields are filled in.
Motion lives in `event-form/motion.ts` (anime.js, reduced-motion safe).

Guidance on what to enter goes in an info bubble (`InfoTip`,
`event-form/info-tip.tsx`) beside the label, not as small print under the
field. It opens on hover, keyboard focus or tap, and is portalled to `<body>`
so an animating panel cannot clip it. It is a button, so never put one inside
another button or a `<label>`; headings take one through `info` on
`SectionHeading` and `SidebarCard`. Short status tags ("Optional") stay on the
page.

## Design system

**`design/design.md`** is authoritative.

Non-negotiables:
- **Dark only.** `color-scheme: dark`. Signal green `#B3E153` (`--color-primary`) only brand hue.
- **Chakra Petch for structure, Inter for prose.** Structural chrome = uppercase + wide tracking.
- **No emoji. Lucide line icons only.**
- **Text on `#B3E153` is always `#141414` (dark ink).**
- **"Machined" shadow** `box-shadow: 2px 2px 0 #B3E153` on single primary CTA per view.
- **Status labels:** `APPROVED` renders as "Published" and `ARCHIVED` (a finished event) as "Completed" to organisers. A finished event keeps its dashboard so results can still be entered.

shadcn/ui components via `npx shadcn@latest add <component>`. Use `cn()` from `lib/utils.ts`.

## Testing

```
pnpm lint              # ESLint — 0 errors, 0 warnings
pnpm test              # Vitest unit tests (77 tests, 8 files)
pnpm test:watch        # Vitest watch mode
pnpm test:e2e          # Playwright (needs Docker PostgreSQL + dev server)
```

- Unit tests: `src/__tests__/`. E2E: `e2e/`.
- **Every new feature MUST include E2E tests.**
- **Do not run the full E2E suite unless explicitly asked.** Run only the
  specs covering the areas changed. The full suite is slow and can exhaust the
  local dev server; CI owns the complete run.
- Playwright config: auto-starts dev server, `reuseExistingServer: true`, 1 retry, Chromium only.

### E2E auth bypass

Admin and organiser E2E tests use a `__e2e_bypass` cookie instead of real Cognito login. The cookie is set by `adminLogin()` and `organiserLogin()` helpers in `e2e/helpers.ts`. This avoids TOTP challenges and Cognito dependency.

| Test file | Auth method | Needs Cognito? |
|---|---|---|
| `admin.spec.ts` | Cookie bypass | No |
| `organiser.spec.ts` | Cookie bypass | No |
| `auth.spec.ts` (signup) | Real Cognito (`hasCognito` guard) | Yes |
| `auth.spec.ts` (modal UI) | None | No |
| `mfa.spec.ts`, `checkout.spec.ts`, etc. | None | No |

The bypass works in middleware, `getServerSession()`, and `AuthContext` via `document.cookie.includes("__e2e_bypass=1")`. No env var needed.

The cookie's **value** picks the identity, from the table in `lib/amplify-server.ts`:

| Value | Who | Organisations |
|---|---|---|
| `organiser` | Sarah Mitchell | Owns Apex Endurance Events |
| `member` | Tom Whitfield | Manages Apex Endurance Events |
| `avery` | Avery Quinn | Manages two |
| `user` | Jade Nguyen | Owns Coastal Fitness Collective |
| `admin` | Marcus Stirling | None, in the `admins` group |
| `athlete` | Harper Jones | **None** |

Only `athlete` has no organisation, so it is the one for "become an organiser"
paths: every other identity is now redirected to its portal instead of being
offered the setup form. A spec that creates an organisation for it must delete
it again (see `organiser.spec.ts`), or the next run is redirected too.

Specs that read or clean up the database directly call `ensureDatabaseUrl()`
from `e2e/helpers.ts` first. `DATABASE_URL` lives in `.env.local` in a worktree
and in `.env` in a plain checkout, and dotenv allows it to be quoted, so
reading one file without stripping quotes leaves Prisma with no password.

Avoid `waitForLoadState("networkidle")` on organiser portal pages: the navbar
polls for notifications every 30 seconds, so the network never goes idle and
the wait burns the whole test timeout. Wait for an element instead.

**Run E2E without Cognito:** `npx playwright test` — 93+ tests pass, 2 auth signup tests skip.

### Pre-commit gate

```bash
npx prisma generate            # required before typecheck
pnpm lint        # 0 errors
pnpm typecheck   # 0 errors
pnpm test        # all pass
pnpm test:e2e e2e/<affected>.spec.ts  # impacted specs only (needs Docker PostgreSQL)
```

Run the full E2E suite only when explicitly requested.

## GitHub

Use `gh` CLI — **not** GitHub MCP (fails for this org repo).

**This repository is public.** Never put credentials, real passwords or exploit
detail for an unreleased security fix in code, commits, issues or PR text.

**`main` and `prod` are protected.** Always PR, never push directly.

PR conventions: scan open issues, link with `Closes #N`. Follow `.github/PULL_REQUEST_TEMPLATE.md`. CI runs are informational, non-blocking.

Security reports follow `SECURITY.md`: GitHub private vulnerability reporting
(already enabled on the repo) or `admin@startlineau.com`. Never open a public
issue or PR for one. The policy's supported-versions table tracks the deploy
model, so update it if staging or prod stops being the only supported targets.

### Commit authorship

**Every commit must be authored by a person, not by an agent or automation.**
Commit with the identity already configured in this repo (`git config user.name`
/ `user.email`) and never invent one.

- No `git -c user.name=… -c user.email=…`, no `GIT_AUTHOR_*`/`GIT_COMMITTER_*`,
  no commits as `opencode`, `agent`, or a bot address. Agents: this applies to
  you, and it applies to merge commits too.
- Check before pushing, not after:
  `git log --format='%h %an <%ae>' origin/main..HEAD` must list only real
  authors.
- A wrong author is one local `--amend` if it has not been pushed. Once pushed
  it needs a force-push that invalidates every review and CI run on the PR, so
  only rewrite a pushed branch when its author says so. Then rewrite with
  `git filter-branch -f --env-filter '…' origin/main..HEAD` (match the wrong
  `GIT_AUTHOR_NAME`/`GIT_COMMITTER_NAME` and export the right ones) and push
  with `--force-with-lease`.

### Issue fields (Priority / Effort)

Issues use GitHub's Task-type custom fields (`Priority`, `Effort`). They are
**not** labels and are **not** in `gh issue list/view --json` output (REST).
Read them via GraphQL `issueFieldValues`:

```bash
gh api graphql -f query='query { repository(owner:"StartlineAU", name:"startline-web-app") { issues(states:OPEN, first:100){ nodes { number title milestone { title } issueFieldValues(first:20){ nodes { ... on IssueFieldSingleSelectValue { value field { ... on IssueFieldSingleSelect { name } } } } } } } } }'
```

`issueFieldValues` is a union of `IssueFieldSingleSelectValue` (has `name`/`value`/
`field`), `IssueFieldTextValue`, `IssueFieldNumberValue`, `IssueFieldDateValue`,
`IssueFieldMultiSelectValue` (all expose `value` + `field`). `field` is another
union exposing `name` (e.g. `Priority`, `Effort`).

**When creating a new issue, set `Priority` + `Effort` immediately** (they don't
default). They're single-select fields; set via `setIssueFieldValue` with the
field's `singleSelectOptionId`. Field/option IDs:

```
Priority:  IFSS_kgDOAnp8Qg   Urgent=IFSSO_kgDOBFZBjQ High=IFSSO_kgDOBFZBjg Medium=IFSSO_kgDOBFZBjw Low=IFSSO_kgDOBFZBkA
Effort:    IFSS_kgDOAnp8RQ   High=IFSSO_kgDOBFZBkQ Medium=IFSSO_kgDOBFZBkg Low=IFSSO_kgDOBFZBkw
```

```bash
gh api graphql -f query='mutation { setIssueFieldValue(input: { issueId: "ISSUE_NODE_ID", issueFields: [ { fieldId: "IFSS_kgDOAnp8Qg", singleSelectOptionId: "IFSSO_kgDOBFZBjg" }, { fieldId: "IFSS_kgDOAnp8RQ", singleSelectOptionId: "IFSSO_kgDOBFZBkg" } ] }) { issue { number } } }'
```

Get `issueId` (node ID) and re-verify all issues via the read query above.

## Terraform + CI/CD

Infra lives in `StartlineAU/startline-infra`, stack at `web-app/`. Same unified
state as before (S3 key `startline/terraform.tfstate`), so applying from the new
repo does not recreate anything.

| Workflow | Repo | Trigger | Scope |
|---|---|---|---|
| `terraform-plan.yml` | `startline-infra` | PR touching `web-app/**` | Plan + Infracost |
| `terraform-apply.yml` | `startline-infra` | Manual, or `main` once `TF_AUTO_APPLY=true` | Apply the saved plan |
| `deploy.yml` | this repo | Push to `main`/`prod` | Amplify build + deploy |

Terraform apply is manual until the first apply has been reviewed. Auto-apply
on `main` resumes by setting the `TF_AUTO_APPLY` repo variable to `true` in
`startline-infra`.

Environments:

| Env | Branch | Build |
|---|---|---|
| `prod` | `prod` | Migrate, no seed |
| `staging` | `main` | Migrate, no seed |

Neither environment seeds on deploy. `prisma db seed` truncates every table
and resets the shared Cognito seed passwords, so it is gated behind the
`SEED_DATABASE` branch variable (set it to `"true"` in the Amplify console
for a deliberate reseed, then set it back). The seed itself also refuses any
non-local `DATABASE_URL` unless `ALLOW_REMOTE_SEED=true`. A failed migration
now fails the build rather than falling back to `migrate reset --force`,
which used to drop the database.

`SEED_DATABASE` is Terraform-managed and pinned to `"false"`, so a console
flip lasts only until the next `terraform apply` resets it. Do the reseed and
flip it back in the same sitting.

`ci.yml` runs lint/typecheck/build/test/e2e on PRs (non-blocking). Deploys via `deploy.yml` to Amplify.

## README accuracy

`README.md` has known inaccuracies. Cross-reference with AGENTS.md and codebase:
- **License:** README says MIT, actual is All Rights Reserved.
- **`.envrc`:** README says it exists at root — it's gitignored, devs use direnv + local config.
- **Scripts:** README table missing `typecheck`, `prisma:generate`, `test:watch`, `stripe:*`, `start`, `test:registration`.
- **Site state:** README describes live platform; site is in waitlist mode.
- **Admin domain:** README implies shared domain; admin is now `admin.startlineau.com`.

## Documentation

Recurring documentation lives at the root of the `StartlineAU/startline-docs`
repo (start at `quickstart.md` there), not in this repo. PRs that change
behaviour documented there should update it in the same sitting.
