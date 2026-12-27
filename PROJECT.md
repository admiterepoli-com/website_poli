# admiterepoli.com

Preparation site for the Politehnica Bucharest admission exam: PDFs, video exercises and timed simulations, with a free Standard plan and a paid Student Plus plan. Romanian-speaking high-school students use it. This branch (`feature/stripe-payments`, from `typescript-port`) moves every payment from Gumroad to Stripe, in test mode, with the plans and prices unchanged.

Out of scope here: live-mode payments, Stripe Tax, invoices, changing prices, and anything a logged-out visitor or Google sees (except the terms and privacy text, ADR 0004).

## Stack

- Site: Astro 7 + strict TypeScript, static output (`dist/`), npm. Client code in `src/lib` and `src/scripts`.
- Backend: Firebase Auth, Firestore (named database `admiterepoli`), Cloud Functions v2 on Node 22 in `functions/` (own `package.json`).
- Payments: Stripe Checkout, Customer Portal and webhooks; the Stripe Node SDK runs in `functions/` and `scripts/`, never in client code.
- Tests: Vitest (`src/**/*.test.ts`), `node --test` (`functions/src/**/*.test.ts`), Playwright (`tests/e2e/`).

## Run it

- `./setup` once per worktree: dependencies, the Stripe CLI, the Stripe test key into `functions/.secret.local`.
- `./check` before every push: lint, types, format, Vitest, build, `seo:check`, functions lint/types/format/tests, gitleaks, Firestore rules tests.
- The secret scan reads the commits of the checked-out branch only. Values that look like secrets but aren't (Stripe lookup keys, fake test keys) are allowlisted by regex in `.gitleaks.toml`; `.gitleaksignore` lists old findings by fingerprint.
- `npm run dev` for the site. `npm run visual -- <slug>` when a ticket changes visible markup (`npx playwright install chromium` once).
- Stripe CLI: `export PATH="$HOME/.stripe/bin:$PATH"`, then `set -a; . ~/.config/admiterepoli/stripe-test.env; set +a; export STRIPE_API_KEY=$STRIPE_SECRET_KEY`. `stripe docs <path>` reads Stripe's docs; the `stripe-best-practices` skill covers integration choices.
- `npm run stripe:setup` makes the Stripe test account match `src/data/offers.ts` (safe to re-run); add `-- --check` to only compare. The script takes a live key only with `--live`.
- Test bench: `npm run bench` starts the Auth, Firestore and Functions emulators (project `demo-admiterepoli`, ports in `firebase.json`), `stripe listen` forwarding to the emulated `stripeWebhook`, and the site on http://127.0.0.1:4321, built into `.astro/bench` with `astro build --config astro.bench.config.ts --mode bench`, which adds the test simulation at `/simulare-test`. It needs Java 21+ and downloads the Firestore emulator on the first run. Wait for `bench: ready`, then run `npm run test:bench` (`tests/bench/`) in another terminal; Ctrl+C stops everything. One bench runs per machine, because the ports are fixed. The specs run one at a time (`workers: 1`) and share `tests/bench/fixtures.ts` (user documents), `tests/bench/accounts.ts` (sign-up) and `tests/bench/stripe.ts` (Checkout, the test Stripe client).
- `npm run test:rules` tests `firestore.rules` in its own Firestore emulator (needs Java 21+; ports in `firebase.rules-test.json`, so it can run next to the bench). The bench loads the same rules.
- Going live: the owner follows `docs/stripe-go-live.md`.

## Module map

- `src/data/offers.ts`: the single source of prices, Stripe lookup keys, plan end dates and paid simulations. Client-safe; no Firebase imports.
- `src/lib/firebase/plans.ts`, `modal.ts`: the plan picker and pricing buttons; they start checkout.
- `src/scripts/profile/`: the profile page: current plan, manage link, return from checkout.
- `src/lib/firebase/access.ts`, `simulari-lock.ts`, `exam-gate.ts`, `src/scripts/exercitii-video/`: who can open what, and the buy buttons on locked content.
- `shared/firestore.d.ts`: the `users/{uid}` document, shared by the site and the functions. Owner: whichever ticket changes it lists the change in its PR; don't change a field another open ticket also changes.
- `firestore.rules`: who can read and write each Firestore document (database `admiterepoli`). In `users/{uid}` the browser may change only the listed fields; every other field is written by the Cloud Functions. Merging does not publish them: the owner deploys them with `firebase deploy --only firestore:rules`.
- `functions/src/`: Cloud Functions. Stripe code goes in its own modules (checkout, webhook, refunds, portal), each with a handler that takes the Stripe client and Firestore as parameters so tests can pass fakes. `index.ts` only re-exports.
- `src/lib/firebase/bench.ts`: the emulator connection, compiled only into bench builds.
- `src/bench/`: the test simulation sold only on the bench (`/simulare-test`, lookup key `simulation_test`).
- `functions/src/paid-simulations.ts`: price, lookup key and page of each simulation the functions sell; `shared/checkout.d.ts` keeps it equal to `offers.ts`.
- `scripts/`: Node 22 scripts (`stripe-setup.ts` creates the Stripe products and portal; `bench.ts` runs the test bench; `migrate-gumroad-users.ts` moves Gumroad buyers onto the Stripe-era fields: the emulator by default, `--dry-run` to only print, `--project <id>` for a real project).

## Where tests go

- Webhook: a pure function from a verified Stripe event and the current user document to the Firestore write, tested with `node --test` next to it (see `functions/src/stripe-webhook-plan.test.ts` for the style). `functions/src/stripe-webhook.test.ts` covers only the handler, and the fakes and event builders are shared in `functions/src/stripe-test-helpers.ts`.
- Checkout and portal functions: test the handler with a fake Stripe client.
- Firestore rules: `tests/rules/`, one `describe` per collection and operation.
- Client code: Vitest next to the module (`plans.test.ts`, `access.test.ts`).
- Whole flows: Playwright against the test bench.
