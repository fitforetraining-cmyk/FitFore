// Public price list for the upgrade screen, read from Stripe so the app always shows real prices.
import { fail, stripe, missingEnv } from './_lib/billing.js';

let cache = null; // { at, data }

async function load() {
  const out = { trialDays: Number(process.env.STRIPE_TRIAL_DAYS ?? 7) };
  for (const [k, id] of [['monthly', process.env.STRIPE_PRICE_MONTHLY], ['yearly', process.env.STRIPE_PRICE_YEARLY]]) {
    if (!id) continue;
    const p = await stripe('GET', 'prices/' + encodeURIComponent(id));
    out[k] = { amount: p.unit_amount, currency: p.currency, interval: p.recurring && p.recurring.interval };
  }
  return out;
}

export default async function handler(req, res) {
  if (missingEnv(['STRIPE_SECRET_KEY']).length) return fail(res, 500, 'config', 'Payments are not set up yet.');
  try {
    if (!cache || Date.now() - cache.at > 10 * 60 * 1000) cache = { at: Date.now(), data: await load() };
    res.setHeader('Cache-Control', 'public, s-maxage=600');
    return res.status(200).json(cache.data);
  } catch (e) {
    console.error('prices failed', e);
    return fail(res, 502, 'failed', 'Could not load prices.');
  }
}
