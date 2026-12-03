// Audit SB-15 (PAY-05): registrul evenimentelor Stripe — același eveniment o singură dată.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

function supaFals({ processed = false, eroare = null } = {}) {
  const log = [];
  const b = (t) => {
    const q = { t };
    const o = {
      upsert(v, opts) { log.push(['upsert', t, v, opts]); q.op = 'upsert'; return o; },
      update(v) { log.push(['update', t, v]); q.op = 'update'; return o; },
      select() { q.op = q.op || 'select'; return o; },
      eq(c, v) { log.push(['eq', t, c, v]); return o; },
      maybeSingle: async () => ({ data: eroare ? null : { processed }, error: null }),
      then(ok, ko) { return Promise.resolve({ data: null, error: eroare }).then(ok, ko); },
    };
    return o;
  };
  return { log, from: b };
}

test('evenimentul nou se înregistrează; cel deja procesat e recunoscut; registrul căzut nu oprește plata', async () => {
  process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_x';
  const { registruEveniment, marcheazaProcesat } = require('../api/stripe-webhook.js');
  const ev = { id: 'evt_1', type: 'invoice.payment_failed', created: 1764800000 };
  const s1 = supaFals({ processed: false });
  assert.deepStrictEqual(await registruEveniment(s1, ev), { inregistrat: true, dejaProcesat: false });
  const up = s1.log.find((l) => l[0] === 'upsert');
  assert.strictEqual(up[2].id, 'evt_1');
  assert.deepStrictEqual(up[3], { onConflict: 'id', ignoreDuplicates: true });
  assert.deepStrictEqual(await registruEveniment(supaFals({ processed: true }), ev), { inregistrat: true, dejaProcesat: true });
  assert.deepStrictEqual(await registruEveniment(supaFals({ eroare: { message: 'relation "stripe_events" does not exist' } }), ev), { inregistrat: false, dejaProcesat: false });
  const s2 = supaFals();
  await marcheazaProcesat(s2, 'evt_1');
  assert.deepStrictEqual(s2.log.filter((l) => l[0] === 'update').map((l) => l[2]), [{ processed: true }]);
});

test('webhookul: registrul imediat după semnătură, confirmare fără efecte la duplicat, marcare la final', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'api/stripe-webhook.js'), 'utf8');
  const iSemn = s.indexOf('constructEvent(');
  const iReg = s.indexOf('const registru = await registruEveniment(supabase, stripeEvent);');
  const iSwitch = s.indexOf('switch (stripeEvent.type)');
  assert.ok(iSemn > 0 && iReg > iSemn && iSwitch > iReg, 'ordinea: semnătură → registru → procesare');
  assert.match(s, /if \(registru\.dejaProcesat\) return res\.status\(200\)\.json\(\{ received: true, duplicate: true \}\);/);
  assert.match(s, /if \(registru\.inregistrat\) await marcheazaProcesat\(supabase, stripeEvent\.id\);\n\s*return res\.status\(200\)\.json\(\{ received: true \}\);/);
  assert.match(s, /module\.exports\.config = \{/, 'config-ul rămâne atașat');
});
