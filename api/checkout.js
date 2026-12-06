// Starts Stripe Checkout for FitFore Pro. New subscribers get a free trial once.
import { fail, parseBody, origin, stripe, getUser, getRow, upsertRow, isPro, missingEnv } from './_lib/billing.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return fail(res, 405, 'method', 'Use POST.');
  if (missingEnv(['STRIPE_SECRET_KEY', 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY']).length)
    return fail(res, 500, 'config', 'Payments are not set up yet.');

  const user = await getUser(req).catch(() => null);
  if (!user) return fail(res, 401, 'auth', 'Sign in first.');

  const { plan } = parseBody(req);
  const price = { monthly: process.env.STRIPE_PRICE_MONTHLY, yearly: process.env.STRIPE_PRICE_YEARLY }[plan];
  if (!price) return fail(res, 400, 'plan', 'Pick monthly or yearly.');

  try {
    let row = await getRow(user.id);
    if (row && isPro(row.status) && row.status !== 'comped' && row.stripe_subscription_id)
      return fail(res, 409, 'already', 'You already have FitFore Pro.');

    let customer = row && row.stripe_customer_id;
    if (!customer) {
      const c = await stripe('POST', 'customers', { email: user.email, metadata: { user_id: user.id } }, 'customer-' + user.id);
      customer = c.id;
      await upsertRow({ user_id: user.id, stripe_customer_id: customer, updated_at: new Date().toISOString() });
    }

    const base = origin(req);
    const params = {
      mode: 'subscription',
      customer,
      client_reference_id: user.id,
      line_items: [{ price, quantity: 1 }],
      success_url: base + '/app?checkout=success#setup',
      cancel_url: base + '/app?checkout=cancel#setup',
      allow_promotion_codes: true,
      subscription_data: { metadata: { user_id: user.id } },
    };
    const trialDays = Number(process.env.STRIPE_TRIAL_DAYS ?? 7);
    if (trialDays > 0 && !(row && row.trial_used)) {
      params.subscription_data.trial_period_days = trialDays;
      params.payment_method_collection = 'always';
    }
    const session = await stripe('POST', 'checkout/sessions', params);
    return res.status(200).json({ url: session.url });
  } catch (e) {
    console.error('checkout failed', e);
    return fail(res, 502, 'failed', 'Could not start checkout. Try again.');
  }
}
