// FitFore course lookup: searches OpenGolfAPI for signed-in users and returns
// a trimmed, normalized shape the app can drop straight into a scorecard.
// Course data © OpenStreetMap contributors (ODbL 1.0), via OpenGolfAPI.

const BASE = 'https://api.opengolfapi.org/api/v1';
const DAY = 24 * 60 * 60 * 1000;
const cache = new Map(); // url -> { at, data }, per server instance

const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);
const str = (v, max = 120) => (v == null ? '' : String(v).slice(0, max));
const fail = (res, status, code, error) => res.status(status).json({ code, error });

export function normSearch(j) {
  const list = Array.isArray(j && j.courses) ? j.courses : [];
  return list.slice(0, 25).map((c) => ({
    id: str(c.id, 64),
    name: str(c.course_name || c.name, 100),
    city: str(c.city, 60),
    state: str(c.state, 20),
    par: num(c.par ?? c.par_total),
    holes: num(c.holes),
    dist: num(c.distance_mi),
  })).filter((c) => c.id && c.name);
}

export function normCourse(j) {
  const holesRaw = Array.isArray(j && j.holes_data) ? j.holes_data : Array.isArray(j && j.holes) ? j.holes : [];
  const holes = holesRaw
    .map((h) => ({
      n: num(h.number),
      par: num(h.par),
      hcp: num(h.handicap_index ?? h.handicap),
      yds: Object.fromEntries(
        Object.entries(h.yardages && typeof h.yardages === 'object' ? h.yardages : {})
          .map(([k, v]) => [str(k, 20).toLowerCase(), num(v)])
          .filter(([, v]) => v)
      ),
    }))
    .filter((h) => h.n >= 1 && h.n <= 18)
    .sort((a, b) => a.n - b.n);
  const tees = (Array.isArray(j && j.tees) ? j.tees : [])
    .map((t) => ({
      key: str(t.tee_key || t.tee_color || t.tee_name, 30).toLowerCase(),
      name: str(t.tee_name || t.tee_color, 30),
      color: str(t.tee_color, 30).toLowerCase(),
      gender: str(t.gender, 10),
      rating: num(t.course_rating),
      slope: num(t.slope),
      par: num(t.par),
      yardage: num(t.yardage),
    }))
    .filter((t) => t.name);
  return {
    id: str(j && j.id, 64),
    name: str(j && (j.course_name || j.name), 100),
    city: str(j && j.city, 60),
    state: str(j && j.state, 20),
    par: num(j && (j.par ?? j.par_total)),
    holeCount: num(j && (typeof j.holes === 'number' ? j.holes : null)) || holes.length || null,
    holes,
    tees,
  };
}

async function upstream(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < DAY) return hit.data;
  const headers = { Accept: 'application/json' };
  if (process.env.OPENGOLF_API_KEY) headers.Authorization = 'Bearer ' + process.env.OPENGOLF_API_KEY;
  const r = await fetch(url, { headers });
  if (r.status === 404) return null;
  if (r.status === 429) { const e = new Error('busy'); e.code = 'rate_limited'; throw e; }
  if (!r.ok) { const e = new Error('upstream ' + r.status); e.code = 'failed'; throw e; }
  const data = await r.json();
  if (cache.size > 500) cache.clear();
  cache.set(url, { at: Date.now(), data });
  return data;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, max-age=3600');
  if (req.method !== 'GET') return fail(res, 405, 'method', 'Use GET.');

  const { SUPABASE_URL, SUPABASE_ANON_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return fail(res, 500, 'config', 'The server is missing its settings.');
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return fail(res, 401, 'auth', 'Sign in first.');

  // Only signed-in FitFore users can use the lookup.
  try {
    const r = await fetch(SUPABASE_URL.replace(/\/$/, '') + '/auth/v1/user', {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + token },
    });
    if (!r.ok) return fail(res, 401, 'auth', 'Your sign-in expired.');
  } catch {
    return fail(res, 500, 'failed', 'Could not check your account.');
  }

  const q = req.query || {};
  try {
    if (q.id) {
      const id = String(q.id);
      if (!/^[\w-]{1,64}$/.test(id)) return fail(res, 400, 'input', 'Unknown course.');
      const j = await upstream(BASE + '/courses/' + encodeURIComponent(id));
      if (!j) return fail(res, 404, 'notfound', 'Course not found.');
      return res.status(200).json({ course: normCourse(j) });
    }
    const p = new URLSearchParams({ limit: '20' });
    const lat = num(q.lat), lng = num(q.lng);
    if (lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      p.set('lat', lat.toFixed(3)); p.set('lng', lng.toFixed(3)); p.set('radius_mi', '25');
    } else {
      const text = str(q.q, 80).trim();
      if (text.length < 2) return fail(res, 400, 'input', 'Type at least 2 letters.');
      p.set('q', text);
    }
    const j = await upstream(BASE + '/courses/search?' + p.toString());
    return res.status(200).json({ courses: normSearch(j || {}) });
  } catch (e) {
    if (e.code === 'rate_limited') return fail(res, 429, 'rate_limited', 'Course search is busy. Try again in a minute.');
    console.error('Course lookup failed', e);
    return fail(res, 502, 'failed', 'Course search is unavailable right now.');
  }
}
