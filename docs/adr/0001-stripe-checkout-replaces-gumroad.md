# Stripe Checkout replaces Gumroad, and buyers are matched by account

Every payment moves from Gumroad to Stripe-hosted Checkout, and Gumroad is removed completely (webhook, `gumroad*` fields, links). A Cloud Function creates each Checkout Session for the signed-in account and puts its uid in `client_reference_id`, so the webhook finds the account directly instead of matching the buyer's email, which breaks when someone pays with a different address.

## Consequences

- Gumroad monthly subscribers can't be moved, because their cards stay with Gumroad: at cutover their Gumroad subscriptions are cancelled by hand, a migration script copies their access onto the new fields, and they keep access until their paid month ends.
- Buying needs a signed-in account; the site already requires one before the plan picker.
