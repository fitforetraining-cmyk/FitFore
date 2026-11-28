import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_ANON_KEY = 'anon';
const { default: handler, normCourse, normSearch } = await import('../api/courses.js');

function run(req, fetchImpl) {
  globalThis.fetch = fetchImpl;
  return new Promise((resolve) => {
    const res = {
      code: 0,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.code = c; return this; },
      json(b) { resolve({ code: this.code, body: b }); return this; },
    };
    handler(req, res);
  });
}
const get = (query, auth = 'Bearer user-jwt') => ({ method: 'GET', headers: { authorization: auth }, query });
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

const DETAIL = {
  id: 'abc-1', course_name: 'Test Links', city: 'Austin', state: 'TX', par: 72, holes: 18,
  tees: [
    { tee_key: 'blue', tee_name: 'Blue', tee_color: 'Blue', gender: 'Male', course_rating: 72.1, slope: 131, par: 72, yardage: 6650 },
    { tee_key: 'white', tee_name: 'White', tee_color: 'White', gender: 'Male', course_rating: 70.2, slope: 125, par: 72, yardage: 6200 },
  ],
  holes_data: Array.from({ length: 18 }, (_, i) => ({ number: i + 1, par: [4, 5, 3][i % 3], handicap_index: ((i * 7) % 18) + 1, yardages: { Blue: 400 + i, white: 380 + i } })),
};

test('requires sign-in', async () => {
  const r = await run(get({ q: 'test' }, ''), async () => { throw new Error('should not fetch'); });
  assert.equal(r.code, 401);
});

test('search: checks sign-in, then returns trimmed results', async () => {
  const urls = [];
  const r = await run(get({ q: 'pebble' }), async (url) => {
    urls.push(url);
    if (url.includes('/auth/v1/user')) return reply(200, { id: 'u1' });
    return reply(200, { courses: [{ id: 'x1', course_name: 'Pebble Beach Golf Links', city: 'Pebble Beach', state: 'CA', par: 72, holes: 18 }], total: 1 });
  });
  assert.equal(r.code, 200);
  assert.equal(r.body.courses[0].name, 'Pebble Beach Golf Links');
  assert.ok(urls[1].includes('/courses/search?') && urls[1].includes('q=pebble'));
});

test('search: expired sign-in is rejected', async () => {
  const r = await run(get({ q: 'pebble' }), async () => reply(401, {}));
  assert.equal(r.code, 401);
});

test('near me uses lat/lng', async () => {
  let seen = '';
  await run(get({ lat: '30.2672', lng: '-97.7431' }), async (url) => {
    if (url.includes('/auth/v1/user')) return reply(200, {});
    seen = url; return reply(200, { courses: [] });
  });
  assert.ok(seen.includes('lat=30.267') && seen.includes('lng=-97.743') && seen.includes('radius_mi=25'));
});

test('detail: normalizes tees and holes', async () => {
  const r = await run(get({ id: 'abc-1' }), async (url) => (url.includes('/auth/v1/user') ? reply(200, {}) : reply(200, DETAIL)));
  assert.equal(r.code, 200);
  const c = r.body.course;
  assert.equal(c.tees.length, 2);
  assert.deepEqual([c.tees[0].rating, c.tees[0].slope], [72.1, 131]);
  assert.equal(c.holes.length, 18);
  assert.equal(c.holes[0].yds.blue, 400);
  assert.equal(c.holes[2].par, 3);
});

test('detail: rejects odd ids', async () => {
  const r = await run(get({ id: '../etc' }), async (url) => reply(200, {}));
  assert.equal(r.code, 400);
});

test('normalizers tolerate missing data', () => {
  assert.deepEqual(normSearch({}), []);
  const c = normCourse({ id: 'z', course_name: 'Bare' });
  assert.deepEqual([c.tees, c.holes], [[], []]);
});
