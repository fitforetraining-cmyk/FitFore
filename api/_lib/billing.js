// Shared helpers for FitFore billing (Stripe + Supabase). Files in api/_lib are not routes.
import crypto from 'node:crypto';

export const PRO_STATUSES = ['active', 'trialing', 'past_due', 'comped'];
export const isPro = (status) => PRO_STATUSES.includes(status || 'none');

export const fail = (res, status, code, error) => res.status(status).json({ code, error });

const supa = () => String(process.env.SUPABASE_URL || '').replace(/\/$/, '');

export function origin(req) {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, '');
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return 'https://' + host;
}

export function parseBody(req) {
  let b = req.body;
  if (typeof b === 'string') {
    try { b = JSON.parse(b); } catch { b = {}; }
  }
  return b && typeof b === 'object' ? b : {};
}

// Stripe's API takes form-encoded bodies with nested keys like line_items[0][price].
export function encode(obj, prefix) {
  const out = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) {
      v.forEach((x, i) => {
        if (x && typeof x === 'object') out.push(encode(x, `${key}[${i}]`));
        else out.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(x)}`);
      });
    } else if (typeof v === 'object') out.push(encode(v, key));
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(v)}`);
  }
  return out.filter(Boolean).join('&');
}

export async function stripe(method, path, params, idempotencyKey) {
  const body = params ? encode(params) : '';
  const url = 'https://api.stripe.com/v1/' + path + (method === 'GET' && body ? '?' + body : '');
  const headers = {
    Authorization: 'Bearer ' + process.env.STRIPE_SECRET_KEY,
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const r = await fetch(url, { method, headers, body: method === 'GET' ? undefined : body });
  const j = await r.json();
  if (!r.ok) {
    const e = new Error((j && j.error && j.error.message) || 'Stripe request failed');
    e.status = r.status;
    throw e;
  }
  return j;
}

// The signed-in user, checked with Supabase using the token the app sends.
export async function getUser(req) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const r = await fetch(supa() + '/auth/v1/user', {
    headers: { apikey: process.env.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + token },
  });
  if (!r.ok) return null;
  const u = await r.json();
  return u && u.id ? { id: u.id, email: u.email || '' } : null;
}

// Server-only database access with the service role key (bypasses row level security).
export async function db(method, path, body, prefer) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  // Legacy service_role keys are JWTs and go in Authorization too; new sb_secret_ keys don't.
  if (!String(key).startsWith('sb_')) headers.Authorization = 'Bearer ' + key;
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(supa() + '/rest/v1/' + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) {
    const e = new Error('Database request failed: ' + r.status + ' ' + (await r.text()).slice(0, 200));
    e.status = r.status;
    throw e;
  }
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

export async function getRow(userId) {
  const rows = await db('GET', `subscriptions?user_id=eq.${encodeURIComponent(userId)}&select=*`);
  return (rows && rows[0]) || null;
}

export async function upsertRow(row) {
  await db('POST', 'subscriptions?on_conflict=user_id', row, 'resolution=merge-duplicates,return=minimal');
}

// Stripe-Signature: t=timestamp,v1=hmac[,v1=...]. HMAC-SHA256 of "t.payload" with the endpoint secret.
export function verifySignature(payload, header, secret, toleranceSec = 300, nowSec = Date.now() / 1000) {
  if (!payload || !header || !secret) return false;
  const parts = String(header).split(',').map((p) => p.split('='));
  const t = (parts.find(([k]) => k === 't') || [])[1];
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!t || !sigs.length) return false;
  if (Math.abs(nowSec - Number(t)) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${payload}`, 'utf8').digest('hex');
  const a = Buffer.from(expected, 'hex');
  return sigs.some((s) => {
    const b = Buffer.from(s, 'hex');
    return b.length === a.length && crypto.timingSafeEqual(a, b);
  });
}

export function missingEnv(names) {
  return names.filter((n) => !process.env[n]);
}
