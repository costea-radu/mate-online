// Audit R3.3 (PAY-03): un singur abonament plătitor pe cont. create-checkout verifică
// în Stripe abonamentul legat (activ → refuz și profilul reparat; restant → plata
// restanței sau închiderea lui) și folosește chei de idempotență. Fără rețea.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_x';
process.env.SITE_URL = 'https://examenmate.test';

// ── Stripe simulat ──
const sesiuni = [];          // { params, cheie }
const anulate = [];
let abonamente = {};
const urlDupaCheie = new Map(); // Stripe: aceeași cheie de idempotență → același răspuns
const stripePath = require.resolve('stripe');
require.cache[stripePath] = {
  id: stripePath, filename: stripePath, loaded: true,
  exports: () => ({
    checkout: { sessions: { create: async (params, opts = {}) => {
      sesiuni.push({ params, cheie: opts.idempotencyKey });
      if (!urlDupaCheie.has(opts.idempotencyKey)) urlDupaCheie.set(opts.idempotencyKey, `https://checkout.stripe.test/s${urlDupaCheie.size + 1}`);
      return { url: urlDupaCheie.get(opts.idempotencyKey) };
    } } },
    subscriptions: {
      retrieve: async (id) => {
        if (abonamente[id]) return JSON.parse(JSON.stringify(abonamente[id]));
        throw Object.assign(new Error(`No such subscription: '${id}'`), { code: 'resource_missing' });
      },
      cancel: async (id) => { anulate.push(id); abonamente[id].status = 'canceled'; return abonamente[id]; },
    },
    customers: { retrieve: async (id) => ({ id, object: 'customer' }) },
  }),
};

// ── Supabase simulat: profiles și mentor_students în memorie ──
let tabele = { profiles: [], mentor_students: [] };
function supabaseFals() {
  return {
    from(table) {
      const q = { op: 'select', filtre: [] };
      const exec = () => {
        const rs = (tabele[table] || []).filter((r) => q.filtre.every(([c, v]) => r[c] === v));
        if (q.op === 'update') { rs.forEach((r) => Object.assign(r, q.values)); return { data: null, error: null }; }
        return { data: rs, error: null };
      };
      const unul = async () => { const r = exec(); return { data: Array.isArray(r.data) ? (r.data[0] || null) : r.data, error: null }; };
      const b = {
        select() { return b; },
        update(v) { q.op = 'update'; q.values = v; return b; },
        eq(c, v) { q.filtre.push([c, v]); return b; },
        single: unul,
        maybeSingle: unul,
        then(ok, ko) { return Promise.resolve(exec()).then(ok, ko); },
      };
      return b;
    },
  };
}
const supabasePath = require.resolve('@supabase/supabase-js');
require.cache[supabasePath] = { id: supabasePath, filename: supabasePath, loaded: true, exports: { createClient: () => supabaseFals() } };

// ── Autentificarea stub-uită (înainte de require-ul handlerului) ──
const http = require('../api/_lib/http');
let utilizator = null;
http.authUser = async () => utilizator;
http.admin = () => supabaseFals();
const checkout = require('../api/create-checkout.js');

function fakeRes() {
  const r = { statusCode: 200, body: null, headers: {} };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.send = (b) => { r.body = b; return r; };
  r.end = () => r;
  return r;
}
async function cere(uid, body) {
  utilizator = uid;
  const res = fakeRes();
  await checkout({ method: 'POST', headers: { authorization: 'Bearer x' }, body }, res);
  return res;
}
const profil = (id, extra = {}) => ({ id, email: `${id}@test.ro`, full_name: `Cont ${id}`, is_admin: false, subscription_status: 'inactive', stripe_customer_id: null, subscription_id: null, ...extra });
const abonament = (id, status, extra = {}) => ({
  id, status, customer: `cus_${id}`, metadata: {},
  latest_invoice: { id: `in_${id}`, status: status === 'active' ? 'paid' : 'open', hosted_invoice_url: `https://invoice.stripe.test/${id}` },
  ...extra,
});
const COPIL = '11111111-1111-4111-8111-111111111111';

test('dublu clic: aceeași sesiune Stripe (aceeași cheie de idempotență); alt plan → altă sesiune', async () => {
  tabele = { profiles: [profil('u1')], mentor_students: [] };
  abonamente = {}; sesiuni.length = 0;
  const real = Date.now;
  Date.now = () => 120000 * 14708000 + 5000;
  let r1, r2, r3;
  try {
    r1 = await cere('u1', { plan: 'lunar' });
    r2 = await cere('u1', { plan: 'lunar' });
    r3 = await cere('u1', { plan: 'anual' });
  } finally { Date.now = real; }
  assert.deepStrictEqual([r1.statusCode, r2.statusCode, r3.statusCode], [200, 200, 200]);
  assert.strictEqual(r1.body.url, r2.body.url);
  assert.notStrictEqual(r1.body.url, r3.body.url);
  assert.strictEqual(sesiuni[0].cheie, sesiuni[1].cheie);
  assert.match(sesiuni[0].cheie, /^checkout-u1-[0-9a-f]{32}-\d+$/);
});

test('cheia de idempotență: aceeași în fereastra de 2 minute, alta după ea, la alți parametri sau alt cont', () => {
  const { cheieIdempotenta } = checkout;
  const p = { mode: 'subscription', metadata: { plan: 'lunar' } };
  const t0 = 120000 * 14708000;
  assert.strictEqual(cheieIdempotenta('u1', p, t0 + 1000), cheieIdempotenta('u1', p, t0 + 119000));
  assert.notStrictEqual(cheieIdempotenta('u1', p, t0 + 1000), cheieIdempotenta('u1', p, t0 + 121000));
  assert.notStrictEqual(cheieIdempotenta('u1', p, t0), cheieIdempotenta('u1', { ...p, metadata: { plan: 'anual' } }, t0));
  assert.notStrictEqual(cheieIdempotenta('u1', p, t0), cheieIdempotenta('u2', p, t0));
});

test('profil rămas în urmă: abonamentul legat e activ în Stripe → refuz, profilul se repară, nicio sesiune', async () => {
  tabele = { profiles: [profil('u2', { subscription_id: 'sub_a', stripe_customer_id: 'cus_sub_a' })], mentor_students: [] };
  abonamente = { sub_a: abonament('sub_a', 'active') };
  sesiuni.length = 0;
  const r = await cere('u2', { plan: 'lunar' });
  assert.strictEqual(r.statusCode, 400);
  assert.strictEqual(r.body.code, 'ABONAMENT_ACTIV');
  assert.strictEqual(tabele.profiles[0].subscription_status, 'active');
  assert.strictEqual(sesiuni.length, 0);
});

test('abonament restant → 409 cu plata restanței și închiderea; după închidere pornește abonamentul nou', async () => {
  tabele = { profiles: [profil('u3', { subscription_id: 'sub_r' })], mentor_students: [] };
  abonamente = { sub_r: abonament('sub_r', 'unpaid') };
  sesiuni.length = 0; anulate.length = 0;
  const r1 = await cere('u3', { plan: 'lunar' });
  assert.strictEqual(r1.statusCode, 409);
  assert.strictEqual(r1.body.code, 'ABONAMENT_RESTANT');
  assert.strictEqual(r1.body.poateInchide, true);
  assert.strictEqual(r1.body.plataUrl, 'https://invoice.stripe.test/sub_r');
  assert.strictEqual(sesiuni.length, 0);
  const r2 = await cere('u3', { type: 'inchide-restant' });
  assert.strictEqual(r2.statusCode, 200);
  assert.deepStrictEqual(anulate, ['sub_r']);
  assert.strictEqual(tabele.profiles[0].subscription_id, null);
  const r3 = await cere('u3', { plan: 'lunar' });
  assert.strictEqual(r3.statusCode, 200);
  assert.strictEqual(sesiuni.length, 1);
});

test('abonament restant plătit de părinte: elevul nu-l poate închide și nu primește linkul de plată', async () => {
  tabele = { profiles: [profil('u4', { subscription_id: 'sub_p' })], mentor_students: [] };
  abonamente = { sub_p: abonament('sub_p', 'unpaid', { metadata: { supabase_user_id: 'u4', platit_de: 'p1' } }) };
  anulate.length = 0;
  const r1 = await cere('u4', { plan: 'lunar' });
  assert.strictEqual(r1.statusCode, 409);
  assert.strictEqual(r1.body.poateInchide, false);
  assert.strictEqual(r1.body.plataUrl, null);
  const r2 = await cere('u4', { type: 'inchide-restant' });
  assert.strictEqual(r2.statusCode, 403);
  assert.strictEqual(anulate.length, 0);
});

test('părintele închide abonamentul restant plătit de el pentru copil, apoi îi face altul', async () => {
  tabele = {
    profiles: [profil('p1'), profil(COPIL, { subscription_id: 'sub_c' })],
    mentor_students: [{ mentor_id: 'p1', student_id: COPIL, mentor_role: 'parinte' }],
  };
  abonamente = { sub_c: abonament('sub_c', 'unpaid', { metadata: { supabase_user_id: COPIL, platit_de: 'p1' } }) };
  sesiuni.length = 0; anulate.length = 0;
  const r1 = await cere('p1', { plan: 'anual', pentruElev: COPIL });
  assert.strictEqual(r1.statusCode, 409);
  assert.strictEqual(r1.body.poateInchide, true);
  assert.match(r1.body.error, /Abonamentul lui/);
  const r2 = await cere('p1', { type: 'inchide-restant', pentruElev: COPIL });
  assert.strictEqual(r2.statusCode, 200);
  assert.deepStrictEqual(anulate, ['sub_c']);
  const r3 = await cere('p1', { plan: 'anual', pentruElev: COPIL });
  assert.strictEqual(r3.statusCode, 200);
  assert.strictEqual(sesiuni[0].params.metadata.platit_de, 'p1');
  assert.strictEqual(sesiuni[0].params.metadata.supabase_user_id, COPIL);
});

test('abonamentul legat e deja anulat în Stripe (profil vechi): plata pornește', async () => {
  tabele = { profiles: [profil('u5', { subscription_id: 'sub_x' })], mentor_students: [] };
  abonamente = { sub_x: abonament('sub_x', 'canceled') };
  sesiuni.length = 0;
  const r = await cere('u5', { plan: 'lunar' });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(sesiuni.length, 1);
});

test('pagina de prețuri tratează restanța: linkul de plată și închiderea abonamentului vechi', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'src/pages/Pricing.jsx'), 'utf8');
  assert.match(s, /err\.data\.code === 'ABONAMENT_RESTANT'/);
  assert.match(s, /type: 'inchide-restant'/);
  assert.match(s, /href=\{restant\.plataUrl\}/);
});

test('D4 = 2: abonamentul legat în past_due contează ca activ (Stripe reîncearcă) → refuz, profilul se repară', async () => {
  tabele = { profiles: [profil('u6', { subscription_id: 'sub_g' })], mentor_students: [] };
  abonamente = { sub_g: abonament('sub_g', 'past_due') };
  sesiuni.length = 0;
  const r = await cere('u6', { plan: 'lunar' });
  assert.strictEqual(r.statusCode, 400);
  assert.strictEqual(r.body.code, 'ABONAMENT_ACTIV');
  assert.strictEqual(tabele.profiles[0].subscription_status, 'active');
  assert.strictEqual(sesiuni.length, 0);
});
