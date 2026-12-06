// Audit R3.2 (PAY-05, ordinea evenimentelor): webhookul citește starea abonamentului
// din Stripe la procesare, nu din eveniment — un eveniment întârziat sau reîncercat
// nu mai poate opri un abonament plătit și nici reactiva unul anulat. Fără rețea.
// R3.1 (PAY-04): plata încasată fără cont actualizat → 500 și o singură alertă;
// sesiunile din afara platformei → 200 și o alertă de informare.
const test = require('node:test');
const assert = require('node:assert');
const { Readable } = require('node:stream');

process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_x';

// ── Stripe simulat: starea CURENTĂ a abonamentelor ──
let abonamente = {};
let plati = {}; let facturi = {}; let sesiuniStripe = [];
const anulateSub = [];
let stripeCazut = false;
let eveniment = null;
const citite = [];
const stripePath = require.resolve('stripe');
require.cache[stripePath] = {
  id: stripePath, filename: stripePath, loaded: true,
  exports: () => ({
    subscriptions: {
      retrieve: async (id) => {
        citite.push(id);
        if (stripeCazut) throw Object.assign(new Error('connect ETIMEDOUT'), { type: 'StripeConnectionError' });
        if (abonamente[id]) return { ...abonamente[id] };
        throw Object.assign(new Error(`No such subscription: '${id}'`), { code: 'resource_missing', statusCode: 404 });
      },
      cancel: async (id) => { anulateSub.push(id); abonamente[id].status = 'canceled'; return { ...abonamente[id] }; },
    },
    webhooks: { constructEvent: () => eveniment },
    charges: { retrieve: async (id) => ({ ...plati[id] }) },
    invoices: { retrieve: async (id) => ({ ...facturi[id] }) },
    checkout: { sessions: { list: async ({ payment_intent }) => ({ data: sesiuniStripe.filter((x) => x.payment_intent === payment_intent) }) } },
  }),
};

// ── Supabase simulat: profiles și stripe_events în memorie ──
let profiles = [];
let alte = {}; // celelalte tabele (ai_topups, live_tickets)
let eroareTabela = {};
const evenimente = new Map();
const potriveste = (r, filtre) => filtre.every(([op, c, v]) => (op === 'is' ? (r[c] ?? null) === v : op === 'gt' ? r[c] > v : r[c] === v));
function supabaseFals() {
  return {
    from(table) {
      const q = { op: 'select', filtre: [], intoarce: false };
      const exec = () => {
        if (eroareTabela[table]) return { data: null, error: { message: eroareTabela[table] } };
        if (table === 'stripe_events') {
          const id = q.op === 'upsert' ? q.values.id : (q.filtre.find((f) => f[1] === 'id') || [])[2];
          if (q.op === 'upsert') { if (!evenimente.has(id)) evenimente.set(id, { ...q.values, processed: false }); return { data: null, error: null }; }
          if (q.op === 'update') { Object.assign(evenimente.get(id), q.values); return { data: null, error: null }; }
          return { data: evenimente.get(id) || null, error: null };
        }
        const sursa = table === 'profiles' ? profiles : (alte[table] || (alte[table] = []));
        const randuri = sursa.filter((r) => potriveste(r, q.filtre));
        if (q.op === 'update') {
          randuri.forEach((r) => Object.assign(r, q.values));
          return { data: q.intoarce ? randuri.map((r) => ({ id: r.id })) : null, error: null };
        }
        return { data: randuri, error: null };
      };
      const unul = async () => { const r = exec(); return { data: Array.isArray(r.data) ? (r.data[0] || null) : r.data, error: null }; };
      const b = {
        select(cols) { if (q.op === 'select') q.cols = cols; else q.intoarce = true; return b; },
        update(v) { q.op = 'update'; q.values = v; return b; },
        upsert(v, o) { q.op = 'upsert'; q.values = v; q.opts = o; return b; },
        eq(c, v) { q.filtre.push(['eq', c, v]); return b; },
        is(c, v) { q.filtre.push(['is', c, v]); return b; },
        gt(c, v) { q.filtre.push(['gt', c, v]); return b; },
        single: unul,
        maybeSingle: unul,
        then(ok, ko) { return Promise.resolve(exec()).then(ok, ko); },
      };
      return b;
    },
  };
}
const supabasePath = require.resolve('@supabase/supabase-js');
require.cache[supabasePath] = {
  id: supabasePath, filename: supabasePath, loaded: true,
  exports: { createClient: () => supabaseFals() },
};

// ── Mailer simulat: alertele către admin, numărate ──
const alerte = [];
const mailerPath = require.resolve('../api/_lib/mailer');
require.cache[mailerPath] = {
  id: mailerPath, filename: mailerPath, loaded: true,
  exports: {
    enabled: () => true,
    sendMail: async (m) => { alerte.push(m); },
    template: ({ title, bodyHtml }) => `${title}\n${bodyHtml}`,
    mdToHtml: (s) => String(s),
    escapeHtml: (s) => String(s),
    sleep: async () => {},
    ADMIN_EMAIL: 'admin@test.invalid',
    FROM_NAME: 'Test',
  },
};

const webhook = require('../api/stripe-webhook.js');

let nr = 0;
function fakeRes() {
  const r = { statusCode: 200, body: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.send = (b) => { r.body = b; return r; };
  return r;
}
async function trimite(type, object, id = `evt_${++nr}`) {
  eveniment = { id, type, created: 1764960000 + nr, data: { object } };
  const req = Readable.from([Buffer.from('{}')]);
  req.method = 'POST';
  req.headers = { 'stripe-signature': 't=1,v1=semnatura' };
  const res = fakeRes();
  await webhook(req, res);
  return res;
}
const stare = (id) => { const p = profiles.find((x) => x.id === id); return { status: p.subscription_status, sub: p.subscription_id }; };
const cont = (id, customer, sub, status) => ({ id, stripe_customer_id: customer, subscription_id: sub, subscription_status: status, full_name: 'Elev Test', email: 'elev@test.ro' });
const sesiune = (n) => ({ id: `cs_${n}`, customer: `cus_${n}`, subscription: `sub_${n}`, amount_total: 5000, currency: 'ron', metadata: { supabase_user_id: 'u2', plan: 'lunar' } });

test('plată eșuată sosită după ce plata a reușit între timp: Premium rămâne activ', async () => {
  profiles = [cont('u1', 'cus_1', 'sub_1', 'active')];
  abonamente = { sub_1: { id: 'sub_1', customer: 'cus_1', status: 'active' } };
  const res = await trimite('invoice.payment_failed', { id: 'in_1', customer: 'cus_1', subscription: 'sub_1' });
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(stare('u1'), { status: 'active', sub: 'sub_1' });
});

test('D4 = 2: plata eșuată (past_due) lasă Premium activ cât timp Stripe reîncearcă; „unpaid” îl oprește; plata reluată îl reactivează', async () => {
  profiles = [cont('u1', 'cus_1', 'sub_1', 'active')];
  abonamente = { sub_1: { id: 'sub_1', customer: 'cus_1', status: 'past_due' } };
  alerte.length = 0;
  await trimite('invoice.payment_failed', { id: 'in_2', customer: 'cus_1', parent: { subscription_details: { subscription: 'sub_1' } } });
  assert.deepStrictEqual(stare('u1'), { status: 'active', sub: 'sub_1' });
  assert.match(alerte[0].html, /reîncearcă plata/);
  abonamente.sub_1.status = 'unpaid';
  await trimite('customer.subscription.updated', { id: 'sub_1', customer: 'cus_1', status: 'unpaid' });
  assert.deepStrictEqual(stare('u1'), { status: 'inactive', sub: 'sub_1' });
  abonamente.sub_1.status = 'active';
  await trimite('customer.subscription.updated', { id: 'sub_1', customer: 'cus_1', status: 'active' });
  assert.deepStrictEqual(stare('u1'), { status: 'active', sub: 'sub_1' });
});

test('anulare, apoi un customer.subscription.updated vechi (activ) reîncercat: contul rămâne inactiv', async () => {
  profiles = [cont('u1', 'cus_1', 'sub_1', 'active')];
  abonamente = { sub_1: { id: 'sub_1', customer: 'cus_1', status: 'canceled' } };
  await trimite('customer.subscription.deleted', { id: 'sub_1', customer: 'cus_1', status: 'canceled' });
  assert.deepStrictEqual(stare('u1'), { status: 'inactive', sub: null });
  await trimite('customer.subscription.updated', { id: 'sub_1', customer: 'cus_1', status: 'active' });
  assert.deepStrictEqual(stare('u1'), { status: 'inactive', sub: null });
});

test('evenimentele unui abonament vechi nu ating contul trecut pe alt abonament', async () => {
  profiles = [cont('u1', 'cus_2', 'sub_2', 'active')];
  abonamente = { sub_1: { id: 'sub_1', customer: 'cus_1', status: 'canceled' }, sub_2: { id: 'sub_2', customer: 'cus_2', status: 'active' } };
  const res = await trimite('customer.subscription.deleted', { id: 'sub_1', customer: 'cus_1', status: 'canceled' });
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(stare('u1'), { status: 'active', sub: 'sub_2' });
});

test('factură fără abonament (plată unică): Premium nu se schimbă și Stripe nu e întrebat', async () => {
  profiles = [cont('u1', 'cus_1', 'sub_1', 'active')];
  citite.length = 0;
  const res = await trimite('invoice.payment_failed', { id: 'in_3', customer: 'cus_1' });
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(stare('u1'), { status: 'active', sub: 'sub_1' });
  assert.strictEqual(citite.length, 0);
});

test('Stripe indisponibil: 500, nimic schimbat, evenimentul rămâne neprocesat; reîncercarea citește starea de atunci', async () => {
  profiles = [cont('u1', 'cus_1', 'sub_1', 'active')];
  abonamente = { sub_1: { id: 'sub_1', customer: 'cus_1', status: 'canceled' } };
  stripeCazut = true;
  const r1 = await trimite('customer.subscription.updated', { id: 'sub_1', customer: 'cus_1', status: 'active' }, 'evt_reincercat');
  stripeCazut = false;
  assert.strictEqual(r1.statusCode, 500);
  assert.deepStrictEqual(stare('u1'), { status: 'active', sub: 'sub_1' });
  assert.strictEqual(evenimente.get('evt_reincercat').processed, false);
  const r2 = await trimite('customer.subscription.updated', { id: 'sub_1', customer: 'cus_1', status: 'active' }, 'evt_reincercat');
  assert.strictEqual(r2.statusCode, 200);
  assert.deepStrictEqual(stare('u1'), { status: 'inactive', sub: null });
  assert.strictEqual(evenimente.get('evt_reincercat').processed, true);
});

test('abonament negăsit de cheia Stripe: se folosește starea din eveniment, ca înainte', async () => {
  profiles = [cont('u1', 'cus_1', 'sub_1', 'active')];
  abonamente = {};
  await trimite('customer.subscription.updated', { id: 'sub_1', customer: 'cus_1', status: 'unpaid' });
  assert.deepStrictEqual(stare('u1'), { status: 'inactive', sub: 'sub_1' });
});

test('checkout procesat după anularea abonamentului: contul nu se activează, dar clientul se leagă', async () => {
  profiles = [cont('u2', null, null, 'inactive')];
  abonamente = { sub_9: { id: 'sub_9', customer: 'cus_9', status: 'canceled' } };
  const res = await trimite('checkout.session.completed', sesiune(9));
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(stare('u2'), { status: 'inactive', sub: null });
  assert.strictEqual(profiles[0].stripe_customer_id, 'cus_9');
});

test('checkout obișnuit: activ; dacă Stripe nu răspunde, tot activ (plata tocmai s-a făcut)', async () => {
  profiles = [cont('u2', null, null, 'inactive')];
  abonamente = { sub_8: { id: 'sub_8', customer: 'cus_8', status: 'active' } };
  await trimite('checkout.session.completed', sesiune(8));
  assert.deepStrictEqual(stare('u2'), { status: 'active', sub: 'sub_8' });
  profiles = [cont('u2', null, null, 'inactive')];
  stripeCazut = true;
  const res = await trimite('checkout.session.completed', sesiune(7));
  stripeCazut = false;
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(stare('u2'), { status: 'active', sub: 'sub_7' });
});

test('date vechi: contul legat doar prin client (fără subscription_id) se leagă de abonament', async () => {
  profiles = [cont('u3', 'cus_3', null, 'inactive')];
  abonamente = { sub_3: { id: 'sub_3', customer: 'cus_3', status: 'active' } };
  await trimite('customer.subscription.updated', { id: 'sub_3', customer: 'cus_3', status: 'active' });
  assert.deepStrictEqual(stare('u3'), { status: 'active', sub: 'sub_3' });
});

test('stările Stripe → câmpurile profilului; abonamentul facturii în ambele formate', () => {
  const { campuriAbonament, abonamentulFacturii } = webhook;
  const c = (status) => campuriAbonament({ id: 'sub_x', status });
  assert.deepStrictEqual(c('active'), { subscription_status: 'active', subscription_id: 'sub_x' });
  assert.deepStrictEqual(c('trialing'), { subscription_status: 'active', subscription_id: 'sub_x' });
  assert.deepStrictEqual(c('past_due'), { subscription_status: 'active', subscription_id: 'sub_x' }, 'D4 = 2: activ cât timp Stripe reîncearcă');
  for (const s of ['unpaid', 'incomplete', 'paused']) assert.deepStrictEqual(c(s), { subscription_status: 'inactive', subscription_id: 'sub_x' }, s);
  for (const s of ['canceled', 'incomplete_expired']) assert.deepStrictEqual(c(s), { subscription_status: 'inactive', subscription_id: null }, s);
  assert.strictEqual(abonamentulFacturii({ subscription: 'sub_a' }), 'sub_a');
  assert.strictEqual(abonamentulFacturii({ subscription: { id: 'sub_b' } }), 'sub_b');
  assert.strictEqual(abonamentulFacturii({ parent: { subscription_details: { subscription: 'sub_c' } } }), 'sub_c');
  assert.strictEqual(abonamentulFacturii({ id: 'in_x' }), null);
});

test('R3.1: abonament plătit pentru un cont care nu mai există → 500 și o singură alertă; contul refăcut se activează la reîncercare', async () => {
  profiles = [];
  abonamente = { sub_6: { id: 'sub_6', customer: 'cus_6', status: 'active' } };
  alerte.length = 0;
  const s = { ...sesiune(6), metadata: { supabase_user_id: 'u_sters', plan: 'lunar' } };
  const r1 = await trimite('checkout.session.completed', s, 'evt_cont_lipsa');
  const r2 = await trimite('checkout.session.completed', s, 'evt_cont_lipsa');
  assert.deepStrictEqual([r1.statusCode, r2.statusCode], [500, 500]);
  assert.strictEqual(alerte.length, 1, 'o singură alertă, deși Stripe reîncearcă');
  assert.match(alerte[0].subject, /NEACTIVAT/);
  assert.strictEqual(evenimente.get('evt_cont_lipsa').processed, false);
  profiles = [cont('u_sters', null, null, 'inactive')];
  const r3 = await trimite('checkout.session.completed', s, 'evt_cont_lipsa');
  assert.strictEqual(r3.statusCode, 200);
  assert.deepStrictEqual(stare('u_sters'), { status: 'active', sub: 'sub_6' });
  assert.strictEqual(evenimente.get('evt_cont_lipsa').processed, true);
});

test('R3.1: sesiune din afara platformei (fără supabase_user_id) → 200, nimic schimbat, o alertă de informare', async () => {
  profiles = [cont('u1', 'cus_1', 'sub_1', 'active')];
  alerte.length = 0;
  const res = await trimite('checkout.session.completed', { id: 'cs_ext', mode: 'payment', amount_total: 1000, currency: 'ron', metadata: {} }, 'evt_extern');
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(stare('u1'), { status: 'active', sub: 'sub_1' });
  assert.strictEqual(alerte.length, 1);
  assert.match(alerte[0].subject, /fără cont/);
  assert.strictEqual(evenimente.get('evt_extern').processed, true);
});

test('R3.1: bilet live plătit dar necreditat → 500 la fiecare încercare, dar o singură alertă', async () => {
  alerte.length = 0;
  eroareTabela = { live_tickets: 'insert or update on table "live_tickets" violates foreign key constraint' };
  const s = { id: 'cs_bilet', customer: 'cus_b', amount_total: 2000, currency: 'ron', metadata: { supabase_user_id: 'u1', live_kind: 'grup', live_session_id: 's1' } };
  const r1 = await trimite('checkout.session.completed', s, 'evt_bilet');
  const r2 = await trimite('checkout.session.completed', s, 'evt_bilet');
  eroareTabela = {};
  assert.deepStrictEqual([r1.statusCode, r2.statusCode], [500, 500]);
  assert.strictEqual(alerte.length, 1);
  assert.match(alerte[0].subject, /NECREDITAT/);
});

test('R3.3: al doilea abonament plătit pe un cont deja abonat → contul trece pe cel nou și adminul primește o alertă', async () => {
  profiles = [cont('u4', 'cus_v', 'sub_v', 'active')];
  abonamente = { sub_v: { id: 'sub_v', customer: 'cus_v', status: 'active' }, sub_n: { id: 'sub_n', customer: 'cus_n', status: 'active' } };
  alerte.length = 0;
  const res = await trimite('checkout.session.completed', { ...sesiune('n'), metadata: { supabase_user_id: 'u4', plan: 'lunar' } });
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(stare('u4'), { status: 'active', sub: 'sub_n' });
  assert.ok(alerte.some((a) => /DUBLU/.test(a.subject)), 'alerta pentru abonamentul dublu');
});

test('D5 = 2: rambursarea integrală a unei plăți de abonament anulează abonamentul și oprește Premium; cea parțială nu retrage nimic', async () => {
  profiles = [cont('u7', 'cus_7', 'sub_7', 'active')];
  abonamente = { sub_7: { id: 'sub_7', customer: 'cus_7', status: 'active' } };
  facturi = { in_7: { id: 'in_7', subscription: 'sub_7' } };
  plati = { ch_p: { id: 'ch_p', amount: 5000, amount_refunded: 1000, refunded: false, currency: 'ron', invoice: 'in_7', payment_intent: 'pi_7' } };
  alerte.length = 0; anulateSub.length = 0;
  await trimite('charge.refunded', { id: 'ch_p' });
  assert.deepStrictEqual(anulateSub, []);
  assert.deepStrictEqual(stare('u7'), { status: 'active', sub: 'sub_7' });
  assert.match(alerte[0].subject, /parțială/);
  plati.ch_p = { ...plati.ch_p, amount_refunded: 5000, refunded: true };
  const res = await trimite('charge.refunded', { id: 'ch_p' });
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(anulateSub, ['sub_7']);
  assert.deepStrictEqual(stare('u7'), { status: 'inactive', sub: null });
  assert.match(alerte[1].subject, /integrală/);
  assert.match(alerte[1].html, /Premium s-a oprit/);
});

test('D5 = 2: pachet AI rambursat integral → creditele expiră acum; contestația pe un bilet nefolosit îl retrage, cel folosit rămâne', async () => {
  const viitor = new Date(Date.now() + 20 * 864e5).toISOString();
  alte = {
    ai_topups: [{ id: 1, stripe_session_id: 'cs_top', user_id: 'u1', credit_micro: 10e6, expires_at: viitor }],
    live_tickets: [
      { id: 't1', stripe_session_id: 'cs_bil', user_id: 'u1', status: 'platit' },
      { id: 't2', stripe_session_id: 'cs_fol', user_id: 'u1', status: 'folosit' },
    ],
  };
  plati = {
    ch_top: { id: 'ch_top', amount: 2000, amount_refunded: 2000, refunded: true, currency: 'ron', invoice: null, payment_intent: 'pi_top' },
    ch_bil: { id: 'ch_bil', amount: 2000, currency: 'ron', invoice: null, payment_intent: 'pi_bil' },
    ch_fol: { id: 'ch_fol', amount: 2000, currency: 'ron', invoice: null, payment_intent: 'pi_fol' },
  };
  sesiuniStripe = [
    { id: 'cs_top', payment_intent: 'pi_top', metadata: { supabase_user_id: 'u1', topup_pack: 'mare', topup_name: 'Pachet AI Mare' } },
    { id: 'cs_bil', payment_intent: 'pi_bil', metadata: { supabase_user_id: 'u1', live_kind: 'grup' } },
    { id: 'cs_fol', payment_intent: 'pi_fol', metadata: { supabase_user_id: 'u1', live_kind: 'privat' } },
  ];
  alerte.length = 0;
  await trimite('charge.refunded', { id: 'ch_top' });
  assert.ok(alte.ai_topups[0].expires_at <= new Date().toISOString(), 'creditele au expirat');
  assert.match(alerte[0].html, /creditele AI din pachet au fost retrase/);
  await trimite('charge.dispute.created', { id: 'dp_1', charge: 'ch_bil', reason: 'fraudulent' });
  assert.strictEqual(alte.live_tickets[0].status, 'rambursat');
  assert.match(alerte[1].subject, /Contestație/);
  await trimite('charge.dispute.created', { id: 'dp_2', charge: 'ch_fol', reason: 'product_not_received' });
  assert.strictEqual(alte.live_tickets[1].status, 'folosit');
  assert.match(alerte[2].html, /fusese deja folosit/);
  await trimite('charge.dispute.closed', { id: 'dp_1', charge: 'ch_bil', status: 'won' });
  assert.match(alerte[3].subject, /câștigată/);
  alte = {};
});
