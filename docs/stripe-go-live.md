# Stripe go-live runbook

The owner's checklist for taking real payments through Stripe on admiterepoli.com. Do the parts in order.

- **LIVE** marks a step that touches the live Stripe account, the production Firebase project, Gumroad or the public site. It has not been rehearsed. Every other command was run against Stripe test mode or the local bench.
- Run commands from the repository root, on the commit you are about to deploy, after `./setup`.
- `npx firebase` commands act on the production project `admiterepoli-715cb` (`.firebaserc`). Run `npx firebase login` first.

## Decided

- **Seller**: the owner's own company, on plain Stripe. Do not turn on Managed Payments.
- **VAT**: the company is a VAT payer, so prices include VAT and the "TVA inclus" and "includ TVA" wording stays. Stripe Tax stays off.
- **Refunds**: only the owner makes them, in the Stripe Dashboard ([ADR 0002](adr/0002-no-self-service-refunds.md)). A full refund ends the access it paid for; a partial refund changes no access.

## 1. At least 8 days before

### Ask the accountant

Get both answers before the first live sale:

- [ ] Does each online card sale to a consumer need an e-Factura, a fiscal receipt or another document, and who issues it? Stripe invoices are off, so the site issues none.
- [ ] How are Stripe payouts booked? A payout is the sales minus Stripe's fees and refunds, so it does not match any single sale.

### Announce the new terms

Section 10 of the terms promises that significant changes are announced on the site at least 7 days before they take effect.

- [ ] Choose the go-live day and the wording of the notice. Suggestion: "Din [data], plățile se fac prin Stripe, iar Termenii și Politica de confidențialitate se actualizează."
- [ ] **LIVE** Publish the notice on the current site at least 7 full days before the go-live day.

### Activate Stripe

- [ ] **LIVE** Activate the account with the company's details, tax ID and bank account: <https://dashboard.stripe.com/account/onboarding>. If onboarding asks how to use Stripe, choose "Pick what you need", not Managed Payments.
- [ ] **LIVE** In [public details](https://dashboard.stripe.com/settings/public), set the business name, support email, statement descriptor, and:
  - Terms of service: `https://admiterepoli.com/termeni-si-conditii`
  - Privacy policy: `https://admiterepoli.com/politica-confidentialitate`

  The terms URL is required: every Checkout asks for consent to the terms, and Stripe refuses to create one without the URL.

- [ ] **LIVE** In the [failed payment settings](https://dashboard.stripe.com/settings/billing/automatic#manage-failed-payments), choose **Cancel the subscription** for when all retries fail. With "Leave the subscription past-due", an account that stopped paying keeps Student Plus.
- [ ] **LIVE** In [payment methods](https://dashboard.stripe.com/settings/payment_methods), keep cards and wallets, and turn off methods that confirm later, such as bank debits and bank transfers. The site gives access only when the payment is complete as Checkout ends.
- [ ] **LIVE** Optional, in [branding](https://dashboard.stripe.com/settings/branding): the icon, brand color `#111218` and accent color `#4a72a8`.

## 2. The day before

- [ ] Merge `feature/stripe-payments` into `typescript-port`.
- [ ] In both `src/pages/termeni-si-conditii.astro` and `src/pages/politica-confidentialitate.astro`, set "Ultima actualizare" to the go-live day. Then update the SEO baseline, which otherwise blocks the deploy:

  ```sh
  npm run build && node scripts/seo-snapshot.ts dist > seo-baseline.json
  npm run seo:check
  git diff --stat seo-baseline.json
  ```

  Only the `textHash` of those two pages may differ. Merge this through a PR into `typescript-port`.

- [ ] Run `./check`. It must end with `./check is green`.
- [ ] Rehearse in test mode. The last line must be `stripe-setup: Stripe matches offers.ts.`

  ```sh
  npm run stripe:setup
  npm run stripe:setup -- --check
  ```

- [ ] Run the full bench: `npm run bench` in one terminal and, after `bench: ready`, `npm run test:bench` in another. Stop the bench with Ctrl+C.

  If a spec fails with "Întâmpinăm probleme de conectare" or `ERR_NETWORK_CHANGED`, Chrome dropped a Stripe request because the computer's network changed. Docker containers that keep restarting cause this: stop them and run again.

## 3. Prepare live Stripe

Nothing in this part is visible to buyers.

- [ ] **LIVE** In [API keys](https://dashboard.stripe.com/apikeys), with test mode off, get the live secret key. Load it into this terminal only. Never write it to a file in the repository:

  ```sh
  read -rs STRIPE_SECRET_KEY && export STRIPE_SECRET_KEY
  ```

- [ ] **LIVE** Create the products, prices and Customer Portal. The key in the terminal takes precedence over the test key in `functions/.secret.local`. Without `--live`, the script refuses a live key.

  ```sh
  npm run stripe:setup -- --live
  npm run stripe:setup -- --live --check
  unset STRIPE_SECRET_KEY
  ```

  The first run prints `no product` and `no active price` for the three Student Plus options, then `Stripe updated.` The check must print `Stripe matches offers.ts.`

- [ ] **LIVE** In [webhooks](https://dashboard.stripe.com/webhooks), add an endpoint for events on your account:
  - URL: `https://us-central1-admiterepoli-715cb.cloudfunctions.net/stripeWebhook`
  - API version: `2026-12-16.endive`, the one the installed Stripe SDK uses. If the Dashboard no longer offers it, choose another `endive` version.
  - Payload style: snapshot
  - Events, exactly these four:
    - `checkout.session.completed`
    - `customer.subscription.updated`
    - `customer.subscription.deleted`
    - `charge.refunded` (without it, refunds remove no access)

- [ ] **LIVE** Store the live key and that endpoint's signing secret. Each command asks for the value:

  ```sh
  npx firebase functions:secrets:set STRIPE_SECRET_KEY
  npx firebase functions:secrets:set STRIPE_WEBHOOK_SECRET
  ```

## 4. Deploy

Do parts 4 and 5 in one sitting, at a quiet hour.

- [ ] **LIVE** Back up the database: Google Cloud console, Firestore, database `admiterepoli`, Import/Export, Export. The migration deletes the Gumroad fields, so this is the only way back.
- [ ] **LIVE** In Gumroad, unpublish every product, so nobody buys there during the switch.
- [ ] **LIVE** Deploy the Cloud Functions:

  ```sh
  npx firebase deploy --only functions
  ```

  - If it asks for `SITE_ORIGIN` or `ALLOW_TEST_SIMULATION`, accept the defaults: `https://admiterepoli.com` and `false`.
  - If it asks to delete functions that are no longer in the source, answer **No**. The old site still needs `gumroadWebhook`; part 5 deletes them.
  - Compare the `stripeWebhook` URL it prints with the endpoint's URL in Stripe. If they differ, correct the endpoint.

- [ ] **LIVE** Deploy the site: merge `typescript-port` into `main`, which runs `.github/workflows/deploy.yml`. The first deploy of the TypeScript site also needs the steps in [#94](https://github.com/admiterepoli-com/website_poli/issues/94). Wait until <https://admiterepoli.com/termeni-si-conditii> shows the new date.
- [ ] **LIVE** Publish the Firestore rules right after the site, not before. The old site writes `emailLower` at sign-up, which the new rules refuse.

  ```sh
  npx firebase deploy --only firestore:rules
  ```

- [ ] **LIVE** In the Firebase console, open Firestore, database `admiterepoli`, Rules, Rules Playground. Simulate these as a signed-in user, using a real uid:

  | Request on `/users/{uid}`       | Expected |
  | ------------------------------- | -------- |
  | `get` with the same uid         | allowed  |
  | `get` with another uid          | denied   |
  | `update` setting `status: paid` | denied   |

## 5. Move the Gumroad buyers

- [ ] **LIVE** Delete the functions of the old site, so Gumroad can't write its fields again after the migration:

  ```sh
  npx firebase functions:delete gumroadWebhook expireTrialUsers
  npx firebase functions:list
  ```

  The list must show only the functions exported by `functions/src/index.ts`. Delete any other the same way.

- [ ] **LIVE** Give the migration script access to production. Install the [gcloud CLI](https://cloud.google.com/sdk/docs/install), then:

  ```sh
  gcloud auth application-default login
  unset FIRESTORE_EMULATOR_HOST
  ```

- [ ] Rehearse on a running bench. Without `--project`, the script uses the local emulator:

  ```sh
  node scripts/migrate-gumroad-users.ts --dry-run
  node scripts/migrate-gumroad-users.ts
  ```

- [ ] **LIVE** Dry run on production, which writes nothing:

  ```sh
  node scripts/migrate-gumroad-users.ts --project admiterepoli-715cb --dry-run
  ```

  Read every line. An account listed as `not migrated` has no known access end: correct its `paidAt` or `accessUntil` in the Firebase console, then repeat the dry run.

- [ ] **LIVE** Migrate. The script is safe to run again if it stops halfway:

  ```sh
  node scripts/migrate-gumroad-users.ts --project admiterepoli-715cb
  ```

- [ ] **LIVE** Cancel every active subscription in Gumroad the same day. Gumroad would otherwise keep charging buyers whose access no longer renews. They keep Student Plus until the month they paid for ends, then subscribe again on the site.
- [ ] **LIVE** In Gumroad, look for payments made since the old webhook was deleted, and refund them there or correct the account by hand.

## 6. Prove it with real money

- [ ] **LIVE** With a new account and a real card, buy Lunar (92 RON, the cheapest live item). Check that:
  - Checkout can't be paid without ticking the consent.
  - `/profil` shows "Student Plus · Lunar" with the renewal date.
  - "Gestionează abonamentul" opens the Customer Portal.
  - The endpoint's page in the Stripe Dashboard shows `checkout.session.completed` answered with 200.
- [ ] **LIVE** Refund the full amount from the payment's page in the Dashboard. Check that `/profil` shows "Standard", the subscription is canceled in Stripe, and `charge.refunded` was answered with 200. Stripe keeps its fee on the original payment.
- [ ] **LIVE** If something is wrong, read the function logs:

  ```sh
  npx firebase functions:log --only stripeWebhook
  npx firebase functions:log --only createCheckoutSession
  ```

  After a fix, resend the failed events from the endpoint's page in the Dashboard.

## 7. Afterwards

- [ ] Rotate the test key that was shared during development: in [test API keys](https://dashboard.stripe.com/test/apikeys), choose **Rotate key** and expire the old one now. Put the new key in `~/.config/admiterepoli/stripe-test.env` as `STRIPE_SECRET_KEY`. Then, in each worktree, replace the old copy:

  ```sh
  rm functions/.secret.local && ./setup
  npm run stripe:setup -- --check
  ```

- [ ] **LIVE** For the first week, check daily that the live webhook endpoint has no failed deliveries.

## If you have to go back

- **Before part 5**: put the old site back as described in [#94](https://github.com/admiterepoli-com/website_poli/issues/94), republish the previous Firestore rules from the console's rules history, and publish the Gumroad products again. `gumroadWebhook` is still running.
- **After part 5**: the Gumroad fields are gone, so fix the problem and deploy again. To stop sales meanwhile, archive the three Student Plus prices in Stripe; buyers then see an error instead of Checkout. `npm run stripe:setup -- --live` puts them back.

## Known and not blocking

- `/profil` scrolls sideways on a 360 px screen ([#244](https://github.com/admiterepoli-com/website_poli/issues/244)).
