# admiterepoli.com

Preparation site for the Politehnica Bucharest admission exam: PDFs, video exercises and timed simulations, with a free Standard plan and a paid Student Plus plan. Romanian-speaking high-school students use it. This branch (`feature/stripe-payments`, from `typescript-port`) moves every payment from Gumroad to Stripe, in test mode, with the plans and prices unchanged.

Out of scope here: live-mode payments, Stripe Tax, invoices, changing prices, and anything a logged-out visitor or Google sees (except the terms and privacy text, ADR 0004).

## Stack

- Site: Astro 7 + strict TypeScript, static output (`dist/`), npm. Client code in `src/lib` and `src/scripts`.
- Backend: Firebase Auth, Firestore (named database `admiterepoli`), Cloud Functions v2 on Node 20 in `functions/` (own `package.json`).
- Payments: Stripe Checkout, Customer Portal and webhooks; the Stripe Node SDK runs in `functions/` only.
- Tests: Vitest (`src/**/*.test.ts`), `node --test` (`functions/src/**/*.test.ts`), Playwright (`tests/e2e/`).

## Run it

- `./setup` once per worktree: dependencies, the Stripe CLI, the Stripe test key into `functions/.secret.local`.
- `./check` before every push: lint, types, format, Vitest, build, `seo:check`, functions lint/types/format/tests, gitleaks.
- `npm run dev` for the site. `npm run visual -- <slug>` when a ticket changes visible markup (`npx playwright install chromium` once).
- Stripe CLI: `export PATH="$HOME/.stripe/bin:$PATH"`, then `set -a; . ~/.config/admiterepoli/stripe-test.env; set +a; export STRIPE_API_KEY=$STRIPE_SECRET_KEY`. `stripe docs <path>` reads Stripe's docs; the `stripe-best-practices` skill covers integration choices.
- The local Stripe test bench (Firebase emulators on project `demo-admiterepoli`, `stripe listen`, Playwright) is built by the first `stripe` ticket and documented here when it lands.

## Module map

- `src/data/offers.ts`: the single source of prices, Stripe lookup keys, plan end dates and paid simulations. Client-safe; no Firebase imports.
- `src/lib/firebase/plans.ts`, `modal.ts`: the plan picker and pricing buttons; they start checkout.
- `src/scripts/profile/`: the profile page: current plan, manage link, return from checkout.
- `src/lib/firebase/access.ts`, `simulari-lock.ts`, `exam-gate.ts`, `src/scripts/exercitii-video/`: who can open what, and the buy buttons on locked content.
- `shared/firestore.d.ts`: the `users/{uid}` document, shared by the site and the functions. Owner: whichever ticket changes it lists the change in its PR; don't change a field another open ticket also changes.
- `functions/src/`: Cloud Functions. Stripe code goes in its own modules (checkout, webhook, portal), each with a handler that takes the Stripe client and Firestore as parameters so tests can pass fakes. `index.ts` only re-exports.
- `scripts/`: Node 22 scripts (`stripe-setup.ts` creates the Stripe products and portal; the Gumroad migration).

## Where tests go

- Webhook: a pure function from a verified Stripe event and the current user document to the Firestore write, tested with `node --test` next to it (see `functions/src/gumroad.test.ts` for the style).
- Checkout and portal functions: test the handler with a fake Stripe client.
- Client code: Vitest next to the module (`plans.test.ts`, `access.test.ts`).
- Whole flows: Playwright against the test bench.
