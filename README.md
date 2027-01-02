# admiterepoli.com

Free and paid preparation material for the admission exams at Politehnica University of
Bucharest (UPB): past exam papers with answer keys and worked solutions, timed online
simulations, video exercises and general admission information. All content is in Romanian.

Live site: https://admiterepoli.com

## Stack

- **Site**: [Astro](https://astro.build) (static output) + strict TypeScript. Every page is
  pre-rendered to plain HTML in `dist/`; the browser scripts are small TypeScript modules.
- **Accounts and data**: Firebase Auth + Firestore (named database `admiterepoli`), used from
  the npm Firebase SDK.
- **Payments**: Stripe Checkout and Customer Portal. Cloud Functions (`functions/`, Node 24,
  TypeScript) open them and receive the Stripe webhook, which updates the user's status in
  Firestore; a scheduled function ends access after its last day.
- **Other services**: Google Analytics 4 (only after cookie consent), Web3Forms (contact form),
  Google Apps Script (simulation results sheet), YouTube (video exercises).

## Run it

Node 24.12 or a later 24 (`nvm install` reads `.nvmrc`; see
[`docs/adr/0005-node-24.md`](docs/adr/0005-node-24.md)).

```bash
npm ci
npm run dev        # dev server with reload
npm run build      # static site in dist/
npm run preview    # serve dist/ locally
```

## Checks

All of these run in CI on every pull request (`.github/workflows/port-ci.yml`):

```bash
npm run check      # astro check + tsc (strict)
npm run lint       # eslint + prettier; `npm run format` fixes formatting
npm test           # unit tests (Vitest)
npm run seo:check  # after a build: compares dist/ with seo-baseline.json
npm --prefix functions run build && npm --prefix functions run lint && npm --prefix functions test
```

`npm run visual -- <slug>` (or `-- --all`) compares screenshots of the built pages with the
pre-port site at desktop and mobile width. It needs `npx playwright install chromium` once and
does not run in CI.

### The SEO baseline

`seo-baseline.json` records what search engines read from each page (title, description,
headings, links, images, a hash of the visible text) plus hashes of `sitemap.xml`,
`robots.txt`, PDFs and images. `seo:check` fails on any difference, including a new page.

When a change to what Google sees is intended (new page, new text, new PDF), regenerate the
baseline from the build and commit it with the change, so the diff shows exactly what changed:

```bash
npm run build && node scripts/seo-snapshot.ts dist > seo-baseline.json
git diff seo-baseline.json
```

Never regenerate it just to make an unexpected failure go away.

## Layout of the repository

```
src/
  pages/             one .astro file per page; [slug].astro renders the PDF-template pages
  layouts/           BaseLayout (head, header, footer, popup, auth), ExamLayout, PdfPageLayout, LegalLayout
  components/        shared markup (header, footer, popup, KaTeX, PDF viewer, landing sections, …)
  data/
    pdf-pages/       one data file per barem / subiect / rezolvare page
    simulations/     one data file per timed simulation
    exercitii-video.ts, sitemap.ts
  lib/
    firebase/        auth, gates, plans and prices (offers.ts), simulation locks, results
    exam/            the exam engine: rendering, timer, scoring, results
  scripts/           browser scripts of single pages (profile, exercitii-video, countdown, …)
  styles/            the global stylesheet, split into ordered partials (order matters)
shared/              Firestore document types shared by the site and the Cloud Functions
functions/           Cloud Functions (Stripe checkout, portal and webhook, scheduled expiry)
public/              files served as they are: images/, pdfs/, robots.txt, CNAME, .nojekyll
scripts/             seo-check, seo-snapshot, visual
```

## Common tasks

### Add a barem, subiect or rezolvare page with a PDF

1. Put the PDF in `public/pdfs/`.
2. Add `src/data/pdf-pages/<slug>.ts`; copy an existing file such as
   `admitere-2025-matematica-barem.ts`. The fields are documented in
   `src/data/pdf-pages/_schema.ts`. A page whose PDF is not published yet uses
   `pendingMessage` instead of `pdf`.
3. `src/pages/[slug].astro` picks the file up; the page is served at `/<slug>`.
4. Link it from `subiecte.astro` (and the related pages), add it to `src/data/sitemap.ts` if it
   should be indexed, then update the SEO baseline as described above.

### Add a timed simulation

1. Add `src/data/simulations/<YYYY-MM-DD>.ts` with `defineSimulation({...})`; copy
   `2026-07-21.ts` for a paid simulation with the Informatică / Fizică choice, or
   `2026-03-21.ts` for a free one. `_schema.ts` documents and validates every field (a broken
   file fails the build). For a paid simulation, first add its entry to `PAID_SIMULATION_OFFERS`
   in `src/data/offers.ts` (label, price, Stripe lookup key, start) and its id to
   `PaidSimulationId`; add the price, lookup key and page to `SimulationSales` in
   `shared/checkout.d.ts` and `PAID_SIMULATIONS` in `functions/src/paid-simulations.ts`. If it has
   a price, also add it to the catalog in `scripts/stripe-setup.ts` and run `npm run stripe:setup`.
   Then read `startsAt` / `startsAtLabel` / `access` from the offer as `2026-07-21.ts` does: the
   gate opens at that moment and has no default. Never write a price or date in the page itself.
2. Add `src/pages/simulare-<YYYY-MM-DD>.astro` on `ExamLayout`; copy the page of the simulation
   you started from.
3. For a paid simulation, list it in `PAID_SIMULATIONS` (`src/lib/firebase/simulari-lock.ts`,
   header and dropdown ids only; label and price come from `offers.ts`), give its id to
   `access.simulationId` and add it to the archive on `simulari.astro`.

### Change a price or a simulation date

Edit commercial values in `src/data/offers.ts`. A simulation price also changes in the function files
named above, and the type check fails until they agree:

- `STUDENT_PLUS_OFFERS`: Student Plus prices (landing page, plan picker, profile page).
- `PAID_SIMULATION_OFFERS`: for each paid simulation its label, price, Stripe lookup key and start
  time (simulation gate, archive lock and countdown on `/simulari`).

## Deployment

The first live Stripe release follows [`docs/stripe-go-live.md`](docs/stripe-go-live.md).

- **Site**: `.github/workflows/deploy.yml` builds and publishes `dist/` to GitHub Pages on every
  push to `main` (after the repository's Pages source is set to "GitHub Actions").
  `firebase.json` can also serve `dist/` from Firebase Hosting (`firebase deploy --only hosting`
  runs the build first).
- **Cloud Functions**: `firebase deploy --only functions`. They need the
  `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` secrets (`firebase functions:secrets:set`); logs:
  `firebase functions:log --only stripeWebhook`.
- **Firestore rules**: `firebase deploy --only firestore:rules` publishes `firestore.rules`.

Changes reach `main` through pull requests; CI must be green.
