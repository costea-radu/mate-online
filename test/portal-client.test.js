// Audit SB-05 (PAY-01, PAY-08): portalul Stripe se deschide doar pentru clientul contului.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { verificaClientul } = require('../api/_lib/clientStripe');

const U = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ALT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function stripeFals({ client, abonament = null }) {
  const actualizari = [];
  return {
    actualizari,
    customers: {
      retrieve: async (id) => ({ id, ...client }),
      update: async (id, v) => { actualizari.push([id, v]); return { id }; },
    },
    subscriptions: {
      retrieve: async (id) => { if (!abonament || abonament.id !== id) throw new Error('No such subscription'); return abonament; },
    },
  };
}
const supaCuEmail = (email) => ({ auth: { admin: { getUserById: async () => ({ data: { user: email ? { email } : null }, error: null }) } } });
const verifica = (stripe, opts = {}) => verificaClientul({
  stripe, supabase: supaCuEmail('email' in opts ? opts.email : 'ana@example.com'),
  customerId: 'cus_1', userId: U, subscriptionId: opts.sub || null,
});
const refuzat = (cod) => (e) => e.status === 403 && e.code === cod;

test('T-05.1: clientul contului — metadate, abonamentul propriu sau, la clienții vechi, același e-mail', async () => {
  const s1 = stripeFals({ client: { metadata: { supabase_user_id: U }, email: 'altul@example.com' } });
  assert.strictEqual(await verifica(s1), 'metadata');
  assert.deepStrictEqual(s1.actualizari, [], 'metadatele existente nu se rescriu');

  const s2 = stripeFals({ client: { metadata: {}, email: 'altul@example.com' }, abonament: { id: 'sub_1', customer: 'cus_1', metadata: { supabase_user_id: U } } });
  assert.strictEqual(await verifica(s2, { sub: 'sub_1' }), 'abonament');
  assert.deepStrictEqual(s2.actualizari, [['cus_1', { metadata: { supabase_user_id: U } }]]);

  const s3 = stripeFals({ client: { metadata: {}, email: ' Ana@Example.com ' } });
  assert.strictEqual(await verifica(s3), 'email');
  assert.strictEqual(s3.actualizari.length, 1);
});

test('T-05.2: client cu alt supabase_user_id sau fără nicio dovadă → 403, fără metadate scrise', async () => {
  const s1 = stripeFals({ client: { metadata: { supabase_user_id: ALT }, email: 'ana@example.com' } });
  await assert.rejects(verifica(s1), refuzat('CLIENT_STRAIN'));
  const s2 = stripeFals({ client: { metadata: {}, email: 'altcineva@example.com' } });
  await assert.rejects(verifica(s2), refuzat('CLIENT_STRAIN'));
  const s3 = stripeFals({ client: { metadata: {}, email: 'ana@example.com' }, abonament: { id: 'sub_9', customer: 'cus_altul', metadata: { supabase_user_id: U } } });
  await assert.rejects(verifica(s3, { sub: 'sub_9', email: null }), refuzat('CLIENT_STRAIN'));
  assert.deepStrictEqual([...s1.actualizari, ...s2.actualizari, ...s3.actualizari], []);
});

test('PAY-08: abonamentul plătit de părinte nu se gestionează din contul copilului', async () => {
  const s = stripeFals({ client: { metadata: {}, email: 'ana@example.com' }, abonament: { id: 'sub_1', customer: 'cus_1', metadata: { supabase_user_id: U, platit_de: ALT } } });
  await assert.rejects(verifica(s, { sub: 'sub_1' }), (e) => e.status === 403 && e.code === 'PLATIT_DE_PARINTE' && /părinte/.test(e.message));
  assert.deepStrictEqual(s.actualizari, []);
});

test('client șters în Stripe → 400, ca „fără client"', async () => {
  await assert.rejects(verifica(stripeFals({ client: { deleted: true } })), (e) => e.status === 400);
});

test('create-portal verifică clientul înaintea portalului propriu; Profile arată mesajul serverului', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'api/create-portal.js'), 'utf8');
  const i = s.indexOf('await verificaClientul({');
  const j = s.indexOf('return_url: `${siteUrl()}/profil`');
  assert.ok(i > 0 && j > i, 'verificarea vine înaintea sesiunii de portal');
  assert.match(s, /select\('stripe_customer_id, subscription_id'\)/);
  const p = fs.readFileSync(path.join(__dirname, '..', 'src/pages/Profile.jsx'), 'utf8');
  assert.match(p, /alert\(err\.pentruUtilizator \? err\.message :/);
});
