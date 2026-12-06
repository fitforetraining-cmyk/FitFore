import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'a', SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test',
  STRIPE_PRICE_MONTHLY: 'price_m', STRIPE_PRICE_YEARLY: 'price_y', STRIPE_TRIAL_DAYS: '7', APP_URL: 'https://fitfore.app',
  AI_DAILY_LIMIT: '30', AI_DAILY_LIMIT_TRIAL: '2',
});
const billing = await import('../api/_lib/billing.js');
const { default: checkout } = await import('../api/checkout.js');
const { default: portal } = await import('../api/portal.js');
const webhook = await import('../api/stripe-webhook.js');
const { default: ai } = await import('../api/ai.js');

const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
function call(handler, req) {
  return new Promise((resolve) => {
    const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { resolve({ code: this.code, body: b }); return this; } };
    handler(req, res);
  });
}
// A tiny fake of Supabase auth + the subscriptions table + Stripe.
function fakeWorld({ row = null, user = { id: 'u1', email: 'm@x.com' } } = {}) {
  const w = { row, calls: [], stripeBodies: {} };
  globalThis.fetch = async (url, opts = {}) => {
    w.calls.push({ url, opts });
    if (url.endsWith('/auth/v1/user')) return user ? reply(200, user) : reply(401, {});
    if (url.includes('/rest/v1/subscriptions')) {
      if (opts.method === 'GET') return reply(200, w.row ? [w.row] : []);
      w.row = { ...(w.row || {}), ...JSON.parse(opts.body) }; return reply(201);
    }
    if (url.includes('/rest/v1/rpc/use_ai_credit')) return reply(200, w.credit);
    if (url.startsWith('https://api.stripe.com/v1/')) {
      const path = url.slice(26).split('?')[0];
      w.stripeBodies[path] = new URLSearchParams(opts.body || '');
      if (path === 'customers') return reply(200, { id: 'cus_1' });
      if (path === 'checkout/sessions') return reply(200, { url: 'https://checkout.stripe.com/c/pay/1' });
      if (path === 'billing_portal/sessions') return reply(200, { url: 'https://billing.stripe.com/p/1' });
      if (path.startsWith('subscriptions/')) return reply(200, w.sub);
    }
    if (url.startsWith('https://api.anthropic.com')) return reply(200, { content: [{ type: 'text', text: '{"items":[]}' }] });
    throw new Error('unexpected fetch ' + url);
  };
  return w;
}
const post = (body) => ({ method: 'POST', headers: { authorization: 'Bearer jwt', host: 'x' }, body });

test('form encoding handles nested Stripe params', () => {
  assert.equal(billing.encode({ a: 1, line_items: [{ price: 'p', quantity: 1 }], m: { k: 'v w' } }),
    'a=1&line_items%5B0%5D%5Bprice%5D=p&line_items%5B0%5D%5Bquantity%5D=1&m%5Bk%5D=v%20w');
});

test('checkout: new user gets a customer, a 7-day trial and the right price', async () => {
  const w = fakeWorld();
  const r = await call(checkout, post({ plan: 'yearly' }));
  assert.equal(r.code, 200);
  assert.equal(r.body.url, 'https://checkout.stripe.com/c/pay/1');
  const s = w.stripeBodies['checkout/sessions'];
  assert.equal(s.get('line_items[0][price]'), 'price_y');
  assert.equal(s.get('customer'), 'cus_1');
  assert.equal(s.get('client_reference_id'), 'u1');
  assert.equal(s.get('subscription_data[trial_period_days]'), '7');
  assert.equal(s.get('success_url'), 'https://fitfore.app/app?checkout=success#setup');
  assert.equal(w.row.stripe_customer_id, 'cus_1');
});

test('checkout: no second trial, reuses the customer', async () => {
  const w = fakeWorld({ row: { user_id: 'u1', stripe_customer_id: 'cus_9', status: 'canceled', trial_used: true } });
  const r = await call(checkout, post({ plan: 'monthly' }));
  assert.equal(r.code, 200);
  const s = w.stripeBodies['checkout/sessions'];
  assert.equal(s.get('customer'), 'cus_9');
  assert.equal(s.get('subscription_data[trial_period_days]'), null);
  assert.equal(w.stripeBodies.customers, undefined);
});

test('checkout: already subscribed and bad plan are refused; signed-out is 401', async () => {
  fakeWorld({ row: { user_id: 'u1', stripe_customer_id: 'c', stripe_subscription_id: 'sub', status: 'active' } });
  assert.equal((await call(checkout, post({ plan: 'monthly' }))).code, 409);
  fakeWorld();
  assert.equal((await call(checkout, post({ plan: 'lifetime' }))).code, 400);
  fakeWorld({ user: null });
  assert.equal((await call(checkout, post({ plan: 'monthly' }))).code, 401);
});

test('portal opens for a customer', async () => {
  const w = fakeWorld({ row: { user_id: 'u1', stripe_customer_id: 'cus_1', status: 'active' } });
  const r = await call(portal, post({}));
  assert.equal(r.body.url, 'https://billing.stripe.com/p/1');
  assert.equal(w.stripeBodies['billing_portal/sessions'].get('return_url'), 'https://fitfore.app/app#setup');
});

function signed(payload, secret = 'whsec_test', t = Math.floor(Date.now() / 1000)) {
  const sig = crypto.createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex');
  return `t=${t},v1=${sig}`;
}

test('webhook signature: valid passes, tampered / old / wrong secret fail', () => {
  const p = '{"a":1}';
  assert.equal(billing.verifySignature(p, signed(p), 'whsec_test'), true);
  assert.equal(billing.verifySignature(p + ' ', signed(p), 'whsec_test'), false);
  assert.equal(billing.verifySignature(p, signed(p, 'whsec_other'), 'whsec_test'), false);
  assert.equal(billing.verifySignature(p, signed(p, 'whsec_test', 1000), 'whsec_test'), false);
});

test('webhook: checkout completed saves a trialing subscription', async () => {
  const w = fakeWorld({ row: { user_id: 'u1', stripe_customer_id: 'cus_1', status: 'none' } });
  w.sub = { id: 'sub_1', customer: 'cus_1', status: 'trialing', trial_start: 1, trial_end: 1767225600, cancel_at_period_end: false,
    items: { data: [{ price: { id: 'price_m' }, current_period_end: 1767225600 }] } };
  const ev = { type: 'checkout.session.completed', data: { object: { mode: 'subscription', client_reference_id: 'u1', customer: 'cus_1', subscription: 'sub_1' } } };
  const payload = JSON.stringify(ev);
  const r = await webhook.POST(new Request('https://x/api/stripe-webhook', { method: 'POST', body: payload, headers: { 'stripe-signature': signed(payload) } }));
  assert.equal(r.status, 200);
  assert.equal(w.row.status, 'trialing');
  assert.equal(w.row.trial_used, true);
  assert.equal(w.row.price_id, 'price_m');
  assert.equal(w.row.current_period_end, '2026-01-01T00:00:00.000Z');
});

test('webhook: bad signature is rejected', async () => {
  fakeWorld();
  const r = await webhook.POST(new Request('https://x', { method: 'POST', body: '{}', headers: { 'stripe-signature': 't=1,v1=00' } }));
  assert.equal(r.status, 400);
});

test('webhook: cancellation finds the user by customer and ends Pro', async () => {
  const w = fakeWorld({ row: { user_id: 'u1', stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1', status: 'active' } });
  await webhook.handleEvent({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', customer: 'cus_1', status: 'canceled', metadata: {}, items: { data: [] } } } });
  assert.equal(w.row.status, 'canceled');
});

test('webhook: an old ended subscription does not overwrite a newer active one', async () => {
  const w = fakeWorld({ row: { user_id: 'u1', stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_new', status: 'active' } });
  await webhook.handleEvent({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_old', customer: 'cus_1', status: 'canceled', metadata: { user_id: 'u1' }, items: { data: [] } } } });
  assert.equal(w.row.status, 'active');
});

test('AI: free users get 402, trial users get the lower limit', async () => {
  const w = fakeWorld();
  w.credit = { pro: false, status: 'none', count: 0 };
  let r = await call(ai, post({ task: 'estimate', input: { text: 'egg' } }));
  assert.equal(r.code, 402); assert.equal(r.body.code, 'pro');
  w.credit = { pro: true, status: 'trialing', count: 3 };
  r = await call(ai, post({ task: 'estimate', input: { text: 'egg' } }));
  assert.equal(r.code, 429);
  w.credit = { pro: true, status: 'active', count: 3 };
  r = await call(ai, post({ task: 'estimate', input: { text: 'egg' } }));
  assert.equal(r.code, 200);
});
