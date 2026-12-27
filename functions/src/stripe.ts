import { defineSecret } from 'firebase-functions/params';
import Stripe from 'stripe';

export const stripeSecretKey = defineSecret('STRIPE_SECRET_KEY');
export const stripeWebhookSecret = defineSecret('STRIPE_WEBHOOK_SECRET');

/** Only callable inside a function that lists `stripeSecretKey` in its `secrets`. */
export function stripeClient(): Stripe {
  return new Stripe(stripeSecretKey.value());
}
