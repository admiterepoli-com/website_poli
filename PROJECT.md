# admiterepoli.com

Preparation site for the Politehnica Bucharest admission exam: PDFs, video exercises and timed simulations, with a free Standard plan and a paid Student Plus plan. Romanian-speaking high-school students use it. This branch (`feature/stripe-payments`, from `typescript-port`) moves every payment from Gumroad to Stripe, in test mode, with the plans and prices unchanged.

Out of scope here: live-mode payments, Stripe Tax, invoices, changing prices, and anything a logged-out visitor or Google sees (except the terms and privacy text, ADR 0004).

## Stack

- Site: Astro 7 + strict TypeScript, static output (`dist/`), npm. Client code in `src/lib` and `src/scripts`.
- Backend: Firebase Auth, Firestore (named database `admiterepoli`), Cloud Functions v2 on Node 20 in `functions/` (own `package.json`).
- Payments: Stripe Checkout, Customer Portal and webhooks; the Stripe Node SDK runs in `functions/` and `scripts/`, never in client code.
- Tests: Vitest (`src/**/*.test.ts`), `node --test` (`functions/src/**/*.test.ts`), Playwright (`tests/e2e/`).

## Run it

- `./setup` once per worktree: dependencies, the Stripe CLI, the Stripe test key into `functions/.secret.local`.
- `./check` before every push: lint, types, format, Vitest, build, `seo:check`, functions lint/types/format/tests, gitleaks, Firestore rules tests.
- The secret scan reads the commits of the checked-out branch only. Values that look like secrets but aren't (Stripe lookup keys, fake test keys) are allowlisted by regex in `.gitleaks.toml`; `.gitleaksignore` lists old findings by fingerprint.
- `npm run dev` for the site. `npm run visual -- <slug>` when a ticket changes visible markup (`npx playwright install chromium` once).
- Stripe CLI: `export PATH="$HOME/.stripe/bin:$PATH"`, then `set -a; . ~/.config/admiterepoli/stripe-test.env; set +a; export STRIPE_API_KEY=$STRIPE_SECRET_KEY`. `stripe docs <path>` reads Stripe's docs; the `stripe-best-practices` skill covers integration choices.
- `npm run stripe:setup` makes the Stripe test account match `src/data/offers.ts` (safe to re-run); add `-- --check` to only compare. The script takes a live key only with `--live`.
- Test bench: `npm run bench` starts the Auth, Firestore and Functions emulators (project `demo-admiterepoli`), `stripe listen` forwarding to the emulated `stripeWebhook`, and the site, built into `.astro/bench` with `astro build --config astro.bench.config.ts --mode bench`, which adds the test simulation at `/simulare-test`. It needs Java 21+ and downloads the Firestore emulator on the first run. Wait for `bench: ready`, then run `npm run test:bench` (`tests/bench/`) in another terminal of the same worktree; Ctrl+C stops everything.
- Several benches run at once, one per worktree, each on its own port set. The first takes the default ports (site 4321, Auth 9099, Firestore 8080, Functions 5001); the next ones add 100, 200, … to every port. The bench picks the first free set and prints its ports and URL. To choose one, set `BENCH_PORT_OFFSET` (a multiple of 100, up to 1900): `BENCH_PORT_OFFSET=100 npm run bench` serves the site on 4421. `npm run test:bench` finds the bench of its own worktree; set the same variable only to test another worktree's bench. All ports are in `scripts/bench-ports.ts`.
- Every bench receives all events of the shared Stripe test account, so each stamps its Checkout Sessions and subscriptions with a `bench_id` and its webhook ignores the others (`functions/src/bench.ts`). Events made with `stripe trigger` carry no `bench_id` and are ignored too.
- `npm run test:rules` tests `firestore.rules` in its own Firestore emulator (needs Java 21+; ports in `firebase.rules-test.json`, so it can run next to any bench). The bench loads the same rules.

## Module map

- `src/data/offers.ts`: the single source of prices, Stripe lookup keys, plan end dates and paid simulations. Client-safe; no Firebase imports.
- `src/lib/firebase/plans.ts`, `modal.ts`: the plan picker and pricing buttons; they start checkout.
- `src/scripts/profile/`: the profile page: current plan, manage link, return from checkout.
- `src/lib/firebase/access.ts`, `simulari-lock.ts`, `exam-gate.ts`, `src/scripts/exercitii-video/`: who can open what, and the buy buttons on locked content.
- `shared/firestore.d.ts`: the `users/{uid}` document, shared by the site and the functions. Owner: whichever ticket changes it lists the change in its PR; don't change a field another open ticket also changes.
- `firestore.rules`: who can read and write each Firestore document (database `admiterepoli`). In `users/{uid}` the browser may change only the listed fields; every other field is written by the Cloud Functions. Merging does not publish them: the owner deploys them with `firebase deploy --only firestore:rules`.
- `functions/src/`: Cloud Functions. Stripe code goes in its own modules (checkout, webhook, portal), each with a handler that takes the Stripe client and Firestore as parameters so tests can pass fakes. `index.ts` only re-exports.
- `src/lib/firebase/bench.ts`: the emulator connection, compiled only into bench builds.
- `src/bench/`: the test simulation sold only on the bench (`/simulare-test`, lookup key `simulation_test`).
- `functions/src/paid-simulations.ts`: price, lookup key and page of each simulation the functions sell; `shared/checkout.d.ts` keeps it equal to `offers.ts`.
- `scripts/`: Node 22 scripts (`stripe-setup.ts` creates the Stripe products and portal; `bench.ts` runs the test bench on the ports of `bench-ports.ts`; the Gumroad migration).

## Where tests go

- Webhook: a pure function from a verified Stripe event and the current user document to the Firestore write, tested with `node --test` next to it (see `functions/src/gumroad.test.ts` for the style).
- Checkout and portal functions: test the handler with a fake Stripe client.
- Firestore rules: `tests/rules/`, one `describe` per collection and operation.
- Client code: Vitest next to the module (`plans.test.ts`, `access.test.ts`).
- Whole flows: Playwright against the test bench.
