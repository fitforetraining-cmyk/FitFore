// Stripe calls this when a checkout finishes or a subscription changes (trial starts, converts,
// renews, fails to charge, is canceled). It keeps the subscriptions table in step with Stripe.
// Uses the web-standard handler so the raw body is available to check Stripe's signature.
import { stripe, db, getRow, upsertRow, isPro, verifySignature } from './_lib/billing.js';

const ts = (t) => (t ? new Date(t * 1000).toISOString() : null);

export async function saveSubscription(userId, customer, sub) {
  const existing = await getRow(userId);
  // Don't let an old, ended subscription overwrite a newer active one.
  if (existing && existing.stripe_subscription_id && existing.stripe_subscription_id !== sub.id &&
      isPro(existing.status) && !isPro(sub.status)) return;
  const item = sub.items && sub.items.data && sub.items.data[0];
  const row = {
    user_id: userId,
    stripe_customer_id: typeof customer === 'string' ? customer : customer && customer.id,
    stripe_subscription_id: sub.id,
    status: sub.status,
    price_id: (item && item.price && item.price.id) || null,
    current_period_end: ts((item && item.current_period_end) || sub.current_period_end),
    trial_end: ts(sub.trial_end),
    cancel_at_period_end: !!sub.cancel_at_period_end,
    updated_at: new Date().toISOString(),
  };
  if (sub.trial_start || sub.trial_end) row.trial_used = true;
  await upsertRow(row);
}

async function userForCustomer(customer) {
  const rows = await db('GET', `subscriptions?stripe_customer_id=eq.${encodeURIComponent(customer)}&select=user_id`);
  return rows && rows[0] && rows[0].user_id;
}

export async function handleEvent(ev) {
  const o = ev && ev.data && ev.data.object;
  if (!o) return;
  if (ev.type === 'checkout.session.completed') {
    if (o.mode !== 'subscription' || !o.client_reference_id || !o.subscription) return;
    const sub = await stripe('GET', 'subscriptions/' + o.subscription);
    await saveSubscription(o.client_reference_id, o.customer, sub);
  } else if (ev.type === 'customer.subscription.created' || ev.type === 'customer.subscription.updated' ||
             ev.type === 'customer.subscription.deleted' || ev.type === 'customer.subscription.paused' ||
             ev.type === 'customer.subscription.resumed') {
    // Re-read the subscription so events that arrive out of order still leave the latest state.
    const sub = ev.type === 'customer.subscription.deleted' ? o : await stripe('GET', 'subscriptions/' + o.id);
    const customer = typeof sub.customer === 'string' ? sub.customer : sub.customer && sub.customer.id;
    const userId = (sub.metadata && sub.metadata.user_id) || (await userForCustomer(customer));
    if (!userId) return;
    await saveSubscription(userId, customer, sub);
  }
}

export async function POST(request) {
  const payload = await request.text();
  if (!verifySignature(payload, request.headers.get('stripe-signature'), process.env.STRIPE_WEBHOOK_SECRET))
    return new Response('Invalid signature', { status: 400 });
  let ev;
  try { ev = JSON.parse(payload); } catch { return new Response('Bad payload', { status: 400 }); }
  try {
    await handleEvent(ev);
  } catch (e) {
    console.error('webhook failed', ev.type, e);
    return new Response('Error', { status: 500 }); // Stripe retries
  }
  return Response.json({ received: true });
}
