// =====================================================================
// api/_lib/stergeCont.js — ștergerea completă a unui cont (audit SB-14: LEG-02, PAY-02)
// O singură rutină, folosită de ștergerea cerută de utilizator (api/ai-account.js)
// și de ștergerea la inactivitate (api/account-cleanup.js):
//   1. anulează abonamentul Stripe activ al contului (profiles.subscription_id —
//      propriu sau plătit de părinte), imediat, fără rambursare automată;
//   1b. abonamentele plătite de cont pentru copii se opresc la sfârșitul perioadei
//      deja plătite; cele restante se anulează imediat (audit R3.4, decizia din 6 dec.);
//   2. șterge fișierele din personal-pdfs/<id>/ și discussions/<id>/;
//   3. înlocuiește numele păstrat ca text în postări, recenzii, rezultatele
//      publice și biblioteca publică cu „Utilizator șters”;
//   4. abia apoi șterge contul auth (cheile externe curăță sau golesc restul).
// Dacă un pas eșuează, contul NU se șterge, iar eroarea urcă la apelant.
// =====================================================================
'use strict';

const NUME_STERS = 'Utilizator șters';
const BUCKETURI = ['personal-pdfs', 'discussions'];
const NUME_IN_TEXT = [
  ['discussions', 'user_id', 'author_name'],
  ['reviews', 'user_id', 'author_name'],
  ['ai_public_results', 'student_id', 'student_name'],
  ['ai_public_library', 'created_by', 'creator_name'],
];
const STARI_INCHISE = ['canceled', 'incomplete_expired'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let stripeClient = null;
function stripeImplicit() {
  if (stripeClient) return stripeClient;
  if (!process.env.STRIPE_SECRET_KEY) return null;
  stripeClient = require('stripe')(process.env.STRIPE_SECRET_KEY);
  return stripeClient;
}

// toate fișierele dintr-un dosar, inclusiv din subdosare (Storage listează câte 100)
async function caiDinDosar(supa, bucket, dosar) {
  const out = [];
  const coada = [dosar];
  while (coada.length) {
    const d = coada.shift();
    for (let offset = 0; ; offset += 100) {
      const { data, error } = await supa.storage.from(bucket).list(d, { limit: 100, offset });
      if (error) throw new Error(`lista din ${bucket}/${d}: ${error.message}`);
      for (const o of data || []) {
        const cale = `${d}/${o.name}`;
        if (o.id) out.push(cale); else coada.push(cale); // fără id = subdosar
      }
      if (!data || data.length < 100) break;
    }
  }
  return out;
}

// Audit R3.4 (decizia lui Radu, 6 dec.): abonamentele plătite de acest cont pentru copii
// (metadata.platit_de). Se caută în Stripe după metadate — prinde și copiii a căror
// asociere s-a rupt — și prin copiii asociați (căutarea Stripe are o mică întârziere).
async function abonamenteleCopiilor(s, supa, userId) {
  const gasite = new Map();
  if (UUID_RE.test(String(userId))) {
    try {
      const r = await s.subscriptions.search({ query: `metadata['platit_de']:'${userId}'`, limit: 100 });
      for (const sub of (r && r.data) || []) gasite.set(sub.id, sub);
    } catch (e) {
      console.warn('stergeCont: căutarea abonamentelor plătite pentru copii a eșuat; rămân copiii asociați:', e && e.message);
    }
  }
  const { data: leg, error: eL } = await supa.from('mentor_students')
    .select('student_id').eq('mentor_id', userId).eq('mentor_role', 'parinte');
  if (eL) throw new Error(`asocierile cu copiii nu s-au putut citi: ${eL.message}`);
  const ids = [...new Set((leg || []).map((l) => l.student_id).filter(Boolean))];
  if (ids.length) {
    const { data: copii, error: eC } = await supa.from('profiles').select('id, subscription_id').in('id', ids);
    if (eC) throw new Error(`conturile copiilor nu s-au putut citi: ${eC.message}`);
    for (const c of copii || []) {
      if (!c.subscription_id || gasite.has(c.subscription_id)) continue;
      try { gasite.set(c.subscription_id, await s.subscriptions.retrieve(c.subscription_id)); }
      catch (e) { if (!/no such subscription/i.test(String(e && e.message))) throw new Error(`abonamentul unui copil nu s-a putut citi: ${e.message}`); }
    }
  }
  return [...gasite.values()].filter((sub) => sub && sub.metadata && sub.metadata.platit_de === userId && !STARI_INCHISE.includes(sub.status));
}

async function stergeContComplet(supa, userId, { stripe } = {}) {
  if (!userId) throw new Error('lipsește contul de șters');
  const pasi = [];

  // 1) abonamentul Stripe
  const { data: prof, error: eP } = await supa.from('profiles').select('id, subscription_id').eq('id', userId).maybeSingle();
  if (eP) throw new Error(`profilul nu s-a putut citi: ${eP.message}`);
  if (prof && prof.subscription_id) {
    const s = stripe || stripeImplicit();
    if (!s) throw new Error('Stripe nu e configurat; abonamentul nu poate fi anulat');
    let sub = null;
    try { sub = await s.subscriptions.retrieve(prof.subscription_id); }
    catch (e) { if (!/no such subscription/i.test(String(e && e.message))) throw new Error(`abonamentul nu s-a putut citi: ${e.message}`); }
    if (sub && !STARI_INCHISE.includes(sub.status)) {
      await s.subscriptions.cancel(sub.id);
      pasi.push('abonament anulat');
    }
  }

  // 1b) abonamentele plătite pentru copii (audit R3.4): cele active se opresc la
  // sfârșitul perioadei deja plătite — copilul păstrează Premium până atunci, iar cardul
  // părintelui nu mai e debitat; cele restante (perioada plătită s-a încheiat) se anulează
  // acum. Fără Stripe configurat nu pot exista abonamente, deci pasul se sare.
  const sCopii = stripe || stripeImplicit();
  if (sCopii) {
    let laFinal = 0;
    let anulate = 0;
    for (const sub of await abonamenteleCopiilor(sCopii, supa, userId)) {
      if (['active', 'trialing'].includes(sub.status)) {
        if (!sub.cancel_at_period_end) await sCopii.subscriptions.update(sub.id, { cancel_at_period_end: true });
        laFinal++;
      } else {
        await sCopii.subscriptions.cancel(sub.id);
        anulate++;
      }
    }
    if (laFinal) pasi.push(`${laFinal} abonamente ale copiilor oprite la sfârșitul perioadei plătite`);
    if (anulate) pasi.push(`${anulate} abonamente restante ale copiilor anulate`);
  }

  // 2) fișierele contului
  for (const b of BUCKETURI) {
    const cai = await caiDinDosar(supa, b, userId);
    for (let i = 0; i < cai.length; i += 100) {
      const { error } = await supa.storage.from(b).remove(cai.slice(i, i + 100));
      if (error) throw new Error(`ștergerea fișierelor din ${b}: ${error.message}`);
    }
    if (cai.length) pasi.push(`${cai.length} fișiere din ${b}`);
  }

  // 3) numele rămase ca text
  for (const [tabela, coloana, camp] of NUME_IN_TEXT) {
    const { error } = await supa.from(tabela).update({ [camp]: NUME_STERS }).eq(coloana, userId);
    if (error) throw new Error(`numele din ${tabela}: ${error.message}`);
  }

  // 4) contul
  const { error: eD } = await supa.auth.admin.deleteUser(userId);
  if (eD) throw new Error(`contul nu s-a putut șterge: ${eD.message}`);
  pasi.push('cont șters');
  return pasi;
}

module.exports = { stergeContComplet, abonamenteleCopiilor, caiDinDosar, NUME_STERS, BUCKETURI, NUME_IN_TEXT };
