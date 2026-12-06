// Audit SB-14 (LEG-02, PAY-02): ștergerea completă a contului.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { stergeContComplet, NUME_STERS } = require('../api/_lib/stergeCont');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function supaFals({ profil = null, fisiere = {}, eroareRemove = null, legaturi = [], copii = [] } = {}) {
  const log = [];
  const interogare = (t) => {
    const q = { filtre: [], in: null };
    const date = () => {
      if (t === 'mentor_students') return legaturi.filter((l) => q.filtre.every(([c, v]) => l[c] === v));
      if (t === 'profiles' && q.in) return copii.filter((c) => q.in.includes(c.id));
      return [];
    };
    const o = {
      eq(c, v) { q.filtre.push([c, v]); return o; },
      in(c, v) { q.in = v; return o; },
      maybeSingle: async () => ({ data: t === 'profiles' ? profil : null, error: null }),
      then(ok, ko) { return Promise.resolve({ data: date(), error: null }).then(ok, ko); },
    };
    return o;
  };
  return {
    log,
    from: (t) => ({
      select: () => interogare(t),
      update: (v) => ({ eq: async (c, val) => { log.push(['update', t, v, c, val]); return { error: null }; } }),
    }),
    storage: {
      from: (b) => ({
        list: async (dir, { offset = 0 } = {}) => { const toate = (fisiere[b] || {})[dir] || []; return { data: toate.slice(offset, offset + 100), error: null }; },
        remove: async (cai) => { log.push(['remove', b, cai]); return { error: eroareRemove }; },
      }),
    },
    auth: { admin: { deleteUser: async (id) => { log.push(['deleteUser', id]); return { error: null }; } } },
  };
}
const stripeFals = (status = 'active', { cautate = [], abonamente = {}, eroareUpdate = null } = {}) => {
  const log = [];
  const actualizate = [];
  const cautari = [];
  return {
    log, actualizate, cautari,
    subscriptions: {
      retrieve: async (id) => abonamente[id] || ({ id, status }),
      cancel: async (id) => { log.push(id); return {}; },
      update: async (id, v) => { if (eroareUpdate) throw new Error(eroareUpdate); actualizate.push([id, v]); return {}; },
      search: async ({ query }) => { cautari.push(query); return { data: cautate }; },
    },
  };
};

test('ordinea: abonamentul, fișierele (și din subdosare), numele, abia apoi contul', async () => {
  const supa = supaFals({
    profil: { id: 'u1', subscription_id: 'sub_1' },
    fisiere: {
      'personal-pdfs': { u1: [{ name: 'a.pdf', id: '1' }, { name: 'fisiere-model', id: null }], 'u1/fisiere-model': [{ name: 'b.pdf', id: '2' }] },
      discussions: { u1: [{ name: 'c.jpg', id: '3' }] },
    },
  });
  const stripe = stripeFals('active');
  const pasi = await stergeContComplet(supa, 'u1', { stripe });
  assert.deepStrictEqual(stripe.log, ['sub_1']);
  assert.deepStrictEqual(supa.log.filter((l) => l[0] === 'remove'), [['remove', 'personal-pdfs', ['u1/a.pdf', 'u1/fisiere-model/b.pdf']], ['remove', 'discussions', ['u1/c.jpg']]]);
  const upd = supa.log.filter((l) => l[0] === 'update').map((l) => `${l[1]}.${Object.keys(l[2])[0]}=${Object.values(l[2])[0]}@${l[3]}`);
  assert.deepStrictEqual(upd, [`discussions.author_name=${NUME_STERS}@user_id`, `reviews.author_name=${NUME_STERS}@user_id`, `ai_public_results.student_name=${NUME_STERS}@student_id`, `ai_public_library.creator_name=${NUME_STERS}@created_by`]);
  assert.deepStrictEqual(supa.log[supa.log.length - 1], ['deleteUser', 'u1'], 'contul se șterge ultimul');
  assert.deepStrictEqual(pasi, ['abonament anulat', '2 fișiere din personal-pdfs', '1 fișiere din discussions', 'cont șters']);
});

test('dacă un pas eșuează, contul nu se șterge', async () => {
  const supa = supaFals({ profil: { id: 'u1', subscription_id: null }, fisiere: { discussions: { u1: [{ name: 'c.jpg', id: '3' }] } }, eroareRemove: { message: 'Storage indisponibil' } });
  await assert.rejects(stergeContComplet(supa, 'u1', { stripe: stripeFals() }), /Storage indisponibil/);
  assert.ok(!supa.log.some((l) => l[0] === 'deleteUser'));
  const faraStripe = supaFals({ profil: { id: 'u2', subscription_id: 'sub_2' } });
  const vechi = process.env.STRIPE_SECRET_KEY; delete process.env.STRIPE_SECRET_KEY;
  try { await assert.rejects(stergeContComplet(faraStripe, 'u2'), /Stripe nu e configurat/); }
  finally { if (vechi !== undefined) process.env.STRIPE_SECRET_KEY = vechi; }
  assert.ok(!faraStripe.log.some((l) => l[0] === 'deleteUser'));
});

test('abonamentul deja anulat nu se mai anulează; fără abonament nu se atinge Stripe', async () => {
  const s1 = stripeFals('canceled');
  await stergeContComplet(supaFals({ profil: { id: 'u1', subscription_id: 'sub_1' } }), 'u1', { stripe: s1 });
  assert.deepStrictEqual(s1.log, []);
  const s2 = stripeFals('active');
  await stergeContComplet(supaFals({ profil: { id: 'u3', subscription_id: null } }), 'u3', { stripe: s2 });
  assert.deepStrictEqual(s2.log, []);
});

test('ambele drumuri de ștergere folosesc aceeași rutină (T-14.3)', () => {
  for (const f of ['api/ai-account.js', 'api/account-cleanup.js']) {
    const s = read(f);
    assert.match(s, /stergeCont\.stergeContComplet\(supa, /, f);
    assert.doesNotMatch(s, /auth\.admin\.deleteUser\(/, `${f}: fără deleteUser direct`);
  }
});

test('R3.4: abonamentele plătite pentru copii se opresc la sfârșitul perioadei; cele restante se anulează; ale altora nu se ating', async () => {
  const P = '22222222-2222-4222-8222-222222222222';
  const supa = supaFals({
    profil: { id: P, subscription_id: null },
    legaturi: [{ mentor_id: P, student_id: 'c1', mentor_role: 'parinte' }, { mentor_id: P, student_id: 'c2', mentor_role: 'parinte' }],
    copii: [{ id: 'c1', subscription_id: 'sub_c1' }, { id: 'c2', subscription_id: 'sub_c2' }],
  });
  const stripe = stripeFals('active', {
    cautate: [{ id: 'sub_rupt', status: 'active', metadata: { platit_de: P } }], // copil a cărui asociere s-a rupt
    abonamente: {
      sub_c1: { id: 'sub_c1', status: 'past_due', metadata: { platit_de: P } },
      sub_c2: { id: 'sub_c2', status: 'active', metadata: { platit_de: 'alt-parinte' } }, // plătit de altcineva
    },
  });
  const pasi = await stergeContComplet(supa, P, { stripe });
  assert.deepStrictEqual(stripe.actualizate, [['sub_rupt', { cancel_at_period_end: true }]]);
  assert.deepStrictEqual(stripe.log, ['sub_c1']);
  assert.ok(stripe.cautari[0].includes(`metadata['platit_de']:'${P}'`));
  assert.ok(pasi.includes('1 abonamente ale copiilor oprite la sfârșitul perioadei plătite'));
  assert.ok(pasi.includes('1 abonamente restante ale copiilor anulate'));
  assert.deepStrictEqual(supa.log[supa.log.length - 1], ['deleteUser', P]);
});

test('R3.4: dacă oprirea abonamentului unui copil eșuează, contul nu se șterge', async () => {
  const P = '33333333-3333-4333-8333-333333333333';
  const supa = supaFals({ profil: { id: P, subscription_id: null } });
  const stripe = stripeFals('active', { cautate: [{ id: 'sub_x', status: 'active', metadata: { platit_de: P } }], eroareUpdate: 'Stripe indisponibil' });
  await assert.rejects(stergeContComplet(supa, P, { stripe }), /Stripe indisponibil/);
  assert.ok(!supa.log.some((l) => l[0] === 'deleteUser'));
});

test('R3.4: părintele e anunțat la ștergere (fereastra de confirmare și pagina „Ștergerea contului”)', () => {
  for (const f of ['src/components/AccountSettings.jsx', 'src/pages/StergereCont.jsx']) {
    assert.match(read(f), /se oprește la sfârșitul perioadei deja plătite/, f);
  }
});
