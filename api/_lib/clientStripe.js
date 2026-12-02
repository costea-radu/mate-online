// Al cui e clientul Stripe? (audit SB-05, al doilea strat pentru PAY-01)
//
// Portalul de plată (api/create-portal.js) se deschide pentru
// profiles.stripe_customer_id. Din 2 dec. 2026 coloana o scrie doar serverul
// (SB-01), iar profilurile altora nu se mai pot citi (SB-03). Ca al doilea
// strat, serverul verifică în Stripe, înainte de portal, că acel client e al contului:
//   1. abonamentul contului (profiles.subscription_id), dacă e pe acest client,
//      plătit de alt cont (metadata.platit_de) → refuz cu mesaj explicit
//      (PAY-08: îl gestionează părintele, din contul lui);
//   2. metadata.supabase_user_id pe client — dacă există, decide singură;
//   3. abonamentul contului, pe acest client, cu metadata.supabase_user_id = contul;
//   4. clienții vechi, fără metadate: e-mailul clientului = e-mailul contului (auth.users).
// Altfel: 403 și un rând în jurnalul Vercel. După o acceptare prin 3 sau 4,
// clientul primește metadata.supabase_user_id, ca data viitoare să decidă ea.
'use strict';

const MESAJ_PARINTE = 'Abonamentul tău a fost plătit de un părinte, așa că îl gestionează el, din contul lui, pe pagina Prețuri.';
const MESAJ_STRAIN = 'Portalul de plată se deschide doar din contul care a plătit abonamentul. Scrie-ne dacă ai nevoie de ajutor.';

const norm = (s) => String(s || '').trim().toLowerCase();
const idClient = (c) => (c && typeof c === 'object' ? c.id : c) || null;

function eroare(status, message, code) {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  return e;
}

async function emailCont(supabase, userId) {
  try {
    const { data } = await supabase.auth.admin.getUserById(userId);
    return (data && data.user && data.user.email) || null;
  } catch {
    return null;
  }
}

async function verificaClientul({ stripe, supabase, customerId, userId, subscriptionId = null }) {
  const c = await stripe.customers.retrieve(customerId);
  if (!c || c.deleted) throw eroare(400, 'Nu există un client Stripe asociat acestui cont', 'FARA_CLIENT');

  let sub = null;
  if (subscriptionId) {
    try { sub = await stripe.subscriptions.retrieve(subscriptionId); } catch { sub = null; }
  }
  const peClient = !!sub && idClient(sub.customer) === customerId;
  const m = (peClient && sub.metadata) || {};
  const parinte = !!(m.platit_de && m.platit_de !== userId);
  const meta = c.metadata && c.metadata.supabase_user_id;

  let motiv = null;
  if (!parinte) {
    if (meta) motiv = meta === userId ? 'metadata' : null;
    else if (m.supabase_user_id === userId) motiv = 'abonament';
    else {
      const email = await emailCont(supabase, userId);
      if (email && c.email && norm(email) === norm(c.email)) motiv = 'email';
    }
  }

  if (!motiv) {
    console.warn('create-portal: refuzat — clientul Stripe nu aparține contului', JSON.stringify({ userId, customerId, parinte }));
    throw parinte ? eroare(403, MESAJ_PARINTE, 'PLATIT_DE_PARINTE') : eroare(403, MESAJ_STRAIN, 'CLIENT_STRAIN');
  }
  if (motiv !== 'metadata') {
    try {
      await stripe.customers.update(customerId, { metadata: { supabase_user_id: userId } });
    } catch (e) {
      console.warn('create-portal: metadatele clientului Stripe nu s-au putut completa:', e.message);
    }
  }
  return motiv;
}

module.exports = { verificaClientul, MESAJ_PARINTE, MESAJ_STRAIN };
