# admiterepoli.com — TypeScript port branch

This branch ports the site to Astro + strict TypeScript. Before doing any work, read `PORTING.md` and follow its workflow exactly. Tickets labelled `stripe` follow the "Stripe feature branch" section below instead.

- Work is tracked as GitHub issues labelled `typescript-port` in `admiterepoli-com/website_poli`.
- SEO and visual parity with the legacy site are hard requirements, enforced by `npm run seo:check` and `npm run visual`.
- Land changes only through a PR into `typescript-port`; never push to `typescript-port` or `main` directly.
- The agent definition for this work is `.claude/agents/typescript-port-worker.md`.

## Stripe feature branch (`feature/stripe-payments`)

This branch replaces Gumroad with Stripe. Its tickets carry the GitHub label `stripe` and follow the factory workflow, not the `PORTING.md` workflow:

- Read `PROJECT.md`, `GLOSSARY.md` and `docs/adr/` first.
- A ticket's PR targets `feature/stripe-payments`. Never open a PR into, merge into or push to `typescript-port` or `main`; the human merges `feature/stripe-payments` into `typescript-port` at the end.
- `PORTING.md`'s parity rules still apply: nothing Google or a logged-out visitor sees may change. The one exception is the terms and privacy text, see `docs/adr/0004-legal-text-names-stripe.md`.
- Stripe runs in test mode only. Never commit a Stripe key; `./setup` copies the machine's test key into `functions/.secret.local`, which git ignores.

## Repo type

Production code. Must be maintainable.

The project context is in `PROJECT.md`.

<!-- theblueprint:start -->
## Commits

- Split changes into as many small commits as make sense.
- Write titles and descriptions in plain English.
- Keep each commit message under 250 characters.
- Write messages as plain text, with no banner separators.
- Commit only your own changes; leave someone else's uncommitted work as it is.

## Comments

Code explains itself, so a comment is rare:

- Names say _what_ the code does. When code needs a comment to be understood, rename or refactor it.
- Tests show _how_ it behaves.
- Lint rules enforce _never do X_, with an error message that says how to fix the root cause.
- A comment records only an outside constraint that code, types, tests or lint cannot express, and links its source (spec, upstream bug, API doc).

A comment that justifies a workaround teaches every later agent that the workaround is the convention, so fix the cause instead.

## Tools

When a tool would let you test or run the project better (a browser driver, a profiler, a database in a container), ask the planner for it: name the tool, what it would let you check, and how to install it. Keep working with what you have while you wait.

## Merging

The planner merges a ticket's PR into its feature branch, once its reviewer approves and the review gate passes. Anything that lands on `main` needs the human's yes: they merge it themselves, or they ask an agent to, and that agent names the PR and its target, asks for approval, and merges only after the human says yes.

## Agent skills

### Issue tracker

GitHub Issues through `gh`. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the root. See `docs/agents/domain.md`.

### Factory

Models and merge target are in `factory.yml`. The planner uses `/factory-plan`, workers `/factory-work`, reviewers `/factory-review`. Every change passes `./check`.
<!-- theblueprint:end -->
