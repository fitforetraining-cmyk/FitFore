// Opens Stripe's customer portal so subscribers can cancel, switch plans or update their card.
import { fail, origin, stripe, getUser, getRow, missingEnv } from './_lib/billing.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return fail(res, 405, 'method', 'Use POST.');
  if (missingEnv(['STRIPE_SECRET_KEY', 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY']).length)
    return fail(res, 500, 'config', 'Payments are not set up yet.');

  const user = await getUser(req).catch(() => null);
  if (!user) return fail(res, 401, 'auth', 'Sign in first.');

  try {
    const row = await getRow(user.id);
    if (!row || !row.stripe_customer_id) return fail(res, 404, 'none', 'No subscription found.');
    const s = await stripe('POST', 'billing_portal/sessions', { customer: row.stripe_customer_id, return_url: origin(req) + '/app#setup' });
    return res.status(200).json({ url: s.url });
  } catch (e) {
    console.error('portal failed', e);
    return fail(res, 502, 'failed', 'Could not open subscription settings. Try again.');
  }
}
