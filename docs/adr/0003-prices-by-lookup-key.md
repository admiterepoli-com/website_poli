# Stripe prices are found by lookup key, created by a script

`scripts/stripe-setup.ts` creates the Stripe products, prices and Customer Portal configuration, and is safe to run again. Each price has a fixed lookup key (for example `student_plus_monthly`) that the code uses; no Stripe price or product id is written in the code. The same code then runs in test mode and live mode, and switching to live means running the script with the live key. `src/data/offers.ts` still holds the displayed prices, and a test checks they match the Stripe prices.
