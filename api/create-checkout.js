// api/create-checkout.js — creează o sesiune Stripe Checkout:
//   · fără `type` în body  → abonament nou (mode: subscription, ca înainte)
//   · type='topup'         → PACHET AI suplimentar (mode: payment, o singură
//     plată; doar pentru abonați; creditat de stripe-webhook în `ai_topups`)
//   · type='live'          → BILET la meditațiile live: grup 20 lei / 1-la-1
//     30 lei (mode: payment; creditat de stripe-webhook în `live_tickets`)
//   Plățile unice (topup, live) primesc FACTURĂ în Stripe imediat după plată,
//   ca abonamentul — vezi oneTimePayment().
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const crypto = require('crypto');
const { admin, handledMethod, authUser } = require('./_lib/http');
const ai = require('./_lib/ai'); // pachetele top-up (topupPacks, TOPUP_DAYS)
const AC = require('./_lib/abonamentCopil'); // părintele plătește abonamentul copilului

// URL-ul site-ului: SITE_URL explicit; fallback pe VERCEL_URL (deployment).
function siteUrl() {
  return process.env.SITE_URL || process.env.NEXT_PUBLIC_SITE_URL
    || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '');
}

// ─── PLANURILE DE ABONAMENT ─────────────────────────────────────────────────
// Lunar 50 lei · Anual 500 lei (10 luni plătite, 2 luni cadou).
// Fără perioadă de probă (scoasă pe 21 oct 2026): prima perioadă se plătește
// chiar la abonare, iar factura reală apare imediat în Stripe (nu una de 0 lei).
// Variabila de mediu TRIAL_DAYS nu mai e citită.
//
// Prețurile se pot schimba din variabile de mediu, fără deploy de cod:
//   PRICE_MONTHLY_LEI=50   PRICE_ANNUAL_LEI=500
// Dacă preferi să administrezi prețurile din Stripe Dashboard, pune ID-urile
// în STRIPE_PRICE_MONTHLY / STRIPE_PRICE_ANNUAL — au prioritate.
const PLANS = {
  lunar: {
    id: 'lunar',
    interval: 'month',
    lei: parseFloat(process.env.PRICE_MONTHLY_LEI || '50'),
    priceId: process.env.STRIPE_PRICE_MONTHLY || null,
    name: 'ExamenMate Premium — lunar',
    description: 'Abonament lunar — acces complet la toate materialele',
  },
  anual: {
    id: 'anual',
    interval: 'year',
    lei: parseFloat(process.env.PRICE_ANNUAL_LEI || '500'),
    priceId: process.env.STRIPE_PRICE_ANNUAL || null,
    name: 'ExamenMate Premium — anual',
    description: 'Abonament anual — 10 luni plătite, 2 luni cadou. Acces complet la toate materialele.',
  },
};

// ─── Plățile unice: factură imediată, pe clientul Stripe al contului ─────────
// Abonamentul își primește factura automat (Stripe Billing). O plată unică
// (mode: 'payment' — pachet AI, bilet live) are factură doar dacă sesiunea o
// cere (`invoice_creation`): imediat după plată, Stripe emite factura deja
// PLĂTITĂ, în aceeași serie de numere cu abonamentele (Dashboard → Invoices).
// Clientul primește pe e-mail factura + chitanța dacă e pornit Settings →
// Business → Customer emails → „Successful payments". Cost Stripe: 0,4% din
// sumă per factură (4 bani la 10 lei).
//
// Factura cere un client Stripe. Refolosim clientul contului
// (profiles.stripe_customer_id — al abonamentului sau al unei plăți anterioare),
// ca plățile unei persoane să stea pe o singură fișă de client și să apară și
// în portalul „Gestionează abonamentul". Un id inutilizabil (client șters, creat
// cu cheile de test) NU blochează plata: Checkout face alt client din e-mail,
// iar webhookul îl leagă de cont dacă profilul nu avea deja unul.
async function stripeCustomerOf(profile) {
  const id = profile?.stripe_customer_id;
  if (!id) return null;
  try {
    const c = await stripe.customers.retrieve(id);
    return c && !c.deleted ? c.id : null;
  } catch (e) {
    console.warn('create-checkout: stripe_customer_id inutilizabil — Checkout creează alt client:', id, e.message);
    return null;
  }
}

// Parametrii comuni ai unei plăți unice: clientul, factura și o descriere
// lizibilă a plății (în Payments / „Recent activity" apare textul, nu `ch_…`).
// `metadata` ajunge pe sesiune (din ea creditează webhookul), pe plată și pe factură.
async function oneTimePayment(profile, { title, details, metadata }) {
  const customer = await stripeCustomerOf(profile);
  return {
    mode: 'payment',
    ...(customer
      ? { customer }
      : { customer_email: profile?.email || undefined, customer_creation: 'always' }),
    metadata,
    payment_intent_data: { description: title, metadata },
    invoice_creation: {
      enabled: true,
      invoice_data: { description: details || title, metadata },
    },
  };
}

// ─── Pachet AI suplimentar (top-up de buget) ─────────────────────────────────
async function topupCheckout(req, res, supabase, userId, profile) {
  if (profile?.subscription_status !== 'active') {
    return res.status(402).json({ error: 'Pachetele AI suplimentare sunt pentru abonați. Abonează-te întâi la ExamenMate Premium.', code: 'PREMIUM_REQUIRED' });
  }
  const pack = ai.topupPacks().find((p) => p.id === String(req.body?.pack || ''));
  if (!pack) return res.status(400).json({ error: 'Pachet necunoscut.' });

  // Plasă de siguranță: nu încasăm bani dacă tabela de creditare nu există
  // (migrarea supabase/ai_topup.sql nerulată) — altfel webhookul nu ar avea
  // unde să pună creditul.
  const { error: tblErr } = await supabase.from('ai_topups').select('id').limit(1);
  if (tblErr) {
    console.error('create-checkout topup: tabela ai_topups lipsește?', tblErr.message);
    return res.status(503).json({ error: 'Pachetele AI nu sunt încă activate. (Admin: rulează supabase/ai_topup.sql.)' });
  }

  const base = siteUrl();
  const name = `${pack.nume} — +${ai.fmtCredits(pack.creditLei)} credite AI`;
  const description = `Credite AI suplimentare pentru Profesorul Virtual, valabile ${ai.TOPUP_DAYS} de zile. Se adaugă peste creditele incluse în abonament și deblochează toate cotele.`;
  const session = await creeazaSesiunea(userId, {
    // Webhookul creditează EXACT din metadata (nu din env-ul de la momentul
    // webhookului) — pachetele pot fi reconfigurate fără să strice plățile în zbor.
    ...(await oneTimePayment(profile, {
      title: name,
      details: description,
      metadata: {
        supabase_user_id: userId,
        topup_pack: pack.id,
        topup_name: pack.nume,
        topup_credit_lei: String(pack.creditLei),
        topup_days: String(ai.TOPUP_DAYS),
      },
    })),
    line_items: [{
      price_data: {
        currency: 'ron',
        product_data: { name, description },
        unit_amount: Math.round(pack.pretLei * 100),
      },
      quantity: 1,
    }],
    // Întoarcerea aterizează în „Contul meu", unde rolldown-ul „⚡ Consum AI"
    // se deschide singur și afișează confirmarea.
    success_url: `${base}/profil?topup=succes`,
    cancel_url: `${base}/profil?topup=anulat`,
  });
  return res.status(200).json({ url: session.url });
}

// ─── Bilet la MEDITAȚIILE LIVE (mode: 'payment', o singură plată) ─────────────
//   kind='grup'   → o ședință de grup anume (20 lei; abonații intră gratuit)
//   kind='privat' → o ședință 1-la-1 de 60 de minute, folosită oricând — live sau
//                   la Pregătirea de examen (30 lei; abonații au 8 incluse pe lună,
//                   comune pentru amândouă; biletul e pentru restul)
// Creditarea o face stripe-webhook.js în `live_tickets`, EXACT din metadata.
async function liveCheckout(req, res, supabase, userId, profile) {
  const L = require('./_lib/live');
  const kind = req.body?.kind === 'privat' ? 'privat' : 'grup';

  const { error: tblErr } = await supabase.from('live_tickets').select('id').limit(1);
  if (tblErr) {
    console.error('create-checkout live: tabela live_tickets lipsește?', tblErr.message);
    return res.status(503).json({ error: 'Meditațiile live nu sunt încă activate. (Admin: rulează supabase/meditatii_live.sql.)' });
  }

  let sessionRow = null;
  if (kind === 'grup') {
    const sid = String(req.body?.sessionId || '');
    const { data } = await supabase.from('live_sessions')
      .select('id, kind, teacher, slot, day, starts_at, ends_at, status, exam, profile').eq('id', sid).maybeSingle();
    if (!data || data.kind !== 'grup') return res.status(404).json({ error: 'Ședința nu există.' });
    const ph = L.phaseOf(data);
    if (ph === 'incheiata' || ph === 'anulata') return res.status(409).json({ error: 'Ședința s-a încheiat — alege alta din program.' });
    if (profile?.subscription_status === 'active') {
      return res.status(400).json({ error: 'Ședințele de grup sunt incluse în abonamentul tău — intră direct, fără plată.', code: 'INCLUDED' });
    }
    const { data: has } = await supabase.from('live_tickets').select('id').eq('user_id', userId).eq('kind', 'grup')
      .eq('session_id', data.id).eq('status', 'platit').limit(1);
    if (has && has.length) return res.status(400).json({ error: 'Ai deja bilet la această ședință.', code: 'HAS_TICKET' });
    sessionRow = data;
  }

  const price = kind === 'grup' ? L.PRICE_GROUP_LEI() : L.PRICE_PRIVATE_LEI();
  const teacher = L.teacherById(sessionRow?.teacher || req.body?.teacher) || L.teachers()[0];
  const slot = sessionRow ? L.slots().find((s) => s.id === sessionRow.slot) : null;
  let when = '';
  if (sessionRow) {
    try { when = new Intl.DateTimeFormat('ro-RO', { timeZone: L.TZ, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(sessionRow.starts_at)); }
    catch { when = sessionRow.day || ''; }
  }
  const name = kind === 'grup'
    ? `Meditație live de grup — ${teacher.name}, ${when}, ${slot?.label || ''}`.replace(/,\s*$/, '')
    : `Meditație 1-la-1 (${L.PRIVATE_MINUTES()} de minute) — ${teacher.name}`;
  const description = kind === 'grup'
    ? `${L.EXAM_LABEL(sessionRow.exam, sessionRow.profile)} — subiect explicat pe barem, cu profesorul virtual (AI), în sala live ExamenMate.`
    : 'O ședință privată cu profesorul virtual (AI), pornită oricând: un subiect de examen, un singur tip de exercițiu sau Pregătirea de examen din „Planul meu" (explicate strict pe barem).';
  // întoarcerea: doar în rubrica de meditații (nu acceptăm URL-uri din afară)
  const back = /^\/meditatii(\/[\w/-]*)?$/.test(String(req.body?.returnTo || '')) ? req.body.returnTo : '/meditatii';
  const base = siteUrl();
  const session = await creeazaSesiunea(userId, {
    ...(await oneTimePayment(profile, {
      title: name,
      details: description,
      metadata: {
        supabase_user_id: userId,
        live_kind: kind,
        live_session_id: sessionRow?.id || '',
        live_price_lei: String(price),
      },
    })),
    line_items: [{
      price_data: { currency: 'ron', product_data: { name, description }, unit_amount: Math.round(price * 100) },
      quantity: 1,
    }],
    success_url: `${base}${back}?plata=ok&tip=${kind}${sessionRow ? `&sesiune=${sessionRow.id}` : ''}`,
    cancel_url: `${base}${back}?plata=anulat`,
  });
  return res.status(200).json({ url: session.url });
}

// ─── Audit R3.3 (PAY-03): un singur abonament plătitor pe cont ───────────────
// Cheia de idempotență: un dublu clic sau aceeași plată pornită din două file, în
// aceeași fereastră de 2 minute, primește ACEEAȘI sesiune Stripe, nu două. Cheia
// conține amprenta parametrilor: altă alegere (plan, copil, pachet) = altă sesiune.
const FEREASTRA_IDEMPOTENTA_MS = 2 * 60 * 1000;
function cheieIdempotenta(userId, params, acum = Date.now()) {
  const amprenta = crypto.createHash('sha256').update(JSON.stringify(params)).digest('hex').slice(0, 32);
  return `checkout-${userId}-${amprenta}-${Math.floor(acum / FEREASTRA_IDEMPOTENTA_MS)}`;
}
function creeazaSesiunea(userId, params) {
  return stripe.checkout.sessions.create(params, { idempotencyKey: cheieIdempotenta(userId, params) });
}

// Abonamentul legat de cont (profiles.subscription_id), cu starea din Stripe —
// profilul poate rămâne în urmă. Încheiat sau inexistent → null.
// D4 = 2 (6 dec.): `past_due` = Premium încă activ (Stripe reîncearcă plata), deci contează
// ca abonament activ; restant = `unpaid` (Stripe a renunțat la reîncercări).
const STARI_ACTIVE = ['active', 'trialing', 'past_due'];
const STARI_RESTANTE = ['unpaid'];
async function abonamentulLegat(subscriptionId) {
  if (!subscriptionId) return null;
  try {
    const sub = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['latest_invoice'] });
    return sub && !['canceled', 'incomplete_expired'].includes(sub.status) ? sub : null;
  } catch (e) {
    if (e && e.code === 'resource_missing') return null;
    throw e;
  }
}
// Cine plătește abonamentul: părintele din metadata.platit_de, altfel beneficiarul.
const platitorul = (sub, beneficiar) => (sub && sub.metadata && sub.metadata.platit_de) || beneficiar;

// Abonament cu plata restantă: cine l-a plătit îl poate achita (pagina facturii,
// găzduită de Stripe) sau închide; ceilalți află cine îl gestionează.
function raspunsRestant(sub, { userId, beneficiar, copil }) {
  const poateInchide = platitorul(sub, beneficiar) === userId;
  const inv = sub.latest_invoice && typeof sub.latest_invoice === 'object' ? sub.latest_invoice : null;
  const plataUrl = poateInchide && inv && inv.status === 'open' && inv.hosted_invoice_url ? inv.hosted_invoice_url : null;
  const cui = copil ? `Abonamentul lui ${AC.numeDin(copil)}` : 'Abonamentul tău';
  const error = poateInchide
    ? `${cui} are o plată restantă, așa că nu se poate face încă unul peste el. Plătește restanța și Premium revine imediat, sau închide abonamentul vechi și fă unul nou.`
    : `${cui} are o plată restantă. Îl poate plăti sau închide doar cine l-a făcut, din contul lui.`;
  return { error, code: 'ABONAMENT_RESTANT', poateInchide, plataUrl };
}

module.exports = async function handler(req, res) {
  if (handledMethod(req, res)) return;
  const supabase = admin();
  try {
    const userId = await authUser(req, supabase);

    // Email + status abonament din profilul REAL (nu din body).
    const { data: profile, error: profileError } = await supabase
      .from('profiles').select('subscription_status, email, is_admin, stripe_customer_id, subscription_id').eq('id', userId).single();
    if (profileError) {
      console.error('Supabase profile error:', profileError);
      return res.status(500).json({ error: 'Eroare la citirea profilului' });
    }

    // Adminul are acces complet fără abonament și nu are limite AI, deci nu
    // plătește nimic prin Stripe — nici abonament, nici pachete. Blocajul evită
    // o plată făcută din greșeală către propria platformă (comisioane, taxe).
    if (profile?.is_admin) {
      return res.status(400).json({ error: 'Contul de administrator are deja acces complet, fără abonament. Nu e nevoie de nicio plată.', code: 'ADMIN_NO_CHECKOUT' });
    }

    // Pachet AI suplimentar (top-up) — flux separat, mode: 'payment'.
    if (req.body?.type === 'topup') return await topupCheckout(req, res, supabase, userId, profile);
    // Bilet la meditațiile live (grup 20 lei / 1-la-1 30 lei) — mode: 'payment'.
    if (req.body?.type === 'live') return await liveCheckout(req, res, supabase, userId, profile);

    // Copiii părintelui, cu starea abonamentului (pagina /preturi îi arată ca alegere).
    if (req.body?.type === 'copii') {
      const copii = await AC.copiiiParintelui(supabase, userId);
      // Audit R3.5: și copiii neasociați pentru care părintele plătește încă un abonament
      // (doar ca să-l poată gestiona); dacă Stripe nu răspunde, rămân cei asociați.
      let neasociati = [];
      try { neasociati = await AC.copiiNeasociatiPlatiti(supabase, stripe, userId, copii); }
      catch (e) { console.warn('create-checkout: abonamentele plătite pentru copii neasociați nu s-au putut citi:', e.message); }
      return res.status(200).json({ copii: [...copii, ...neasociati] });
    }

    // Audit R3.3: închiderea abonamentului restant (doar de cine l-a plătit), ca să se
    // poată face unul nou. După anulare, Stripe nu mai încasează automat factura restantă.
    if (req.body?.type === 'inchide-restant') {
      const pentru = String(req.body?.pentruElev || '').trim();
      const copilR = pentru ? await AC.copilulParintelui(supabase, userId, pentru) : null;
      const beneficiarR = copilR ? copilR.id : userId;
      const sub = await abonamentulLegat(copilR ? copilR.subscription_id : profile?.subscription_id);
      if (!sub || !STARI_RESTANTE.includes(sub.status)) {
        return res.status(400).json({ error: 'Nu există un abonament restant de închis.', code: 'FARA_RESTANT' });
      }
      if (platitorul(sub, beneficiarR) !== userId) {
        return res.status(403).json({ error: 'Abonamentul îl poate închide doar cine l-a făcut, din contul lui.', code: 'NU_L_AI_PLATIT_TU' });
      }
      await stripe.subscriptions.cancel(sub.id);
      await supabase.from('profiles').update({ subscription_status: 'inactive', subscription_id: null })
        .eq('id', beneficiarR).eq('subscription_id', sub.id);
      return res.status(200).json({ inchis: true });
    }

    // PĂRINTELE PLĂTEȘTE PENTRU COPIL (body.pentruElev): abonamentul se activează pe
    // contul ELEVULUI (webhookul citește metadata.supabase_user_id), factura merge pe
    // e-mailul părintelui. Doar pentru un copil asociat cu el — api/_lib/abonamentCopil.js.
    let beneficiar = userId;
    let platitDe = null;
    let copil = null;
    const pentruElev = String(req.body?.pentruElev || '').trim();
    if (pentruElev) {
      copil = await AC.copilulParintelui(supabase, userId, pentruElev);
      if (AC.areAbonament(copil)) {
        return res.status(400).json({ error: `${AC.numeDin(copil)} are deja un abonament activ.`, code: 'COPIL_ABONAT' });
      }
      beneficiar = copil.id;
      platitDe = userId;
    } else if (profile?.subscription_status === 'active') {
      return res.status(400).json({ error: 'Ai deja un abonament activ.' });
    }

    // Audit R3.3 (PAY-03): profilul poate rămâne în urmă, așa că abonamentul legat se
    // verifică și în Stripe. Activ → refuz, iar profilul se repară; restant → plata
    // restanței sau închiderea lui (type: 'inchide-restant'), nu un al doilea abonament.
    const legat = await abonamentulLegat(copil ? copil.subscription_id : profile?.subscription_id);
    if (legat && STARI_ACTIVE.includes(legat.status)) {
      await supabase.from('profiles').update({ subscription_status: 'active' }).eq('id', beneficiar).eq('subscription_id', legat.id);
      return res.status(400).json(copil
        ? { error: `${AC.numeDin(copil)} are deja un abonament activ.`, code: 'COPIL_ABONAT' }
        : { error: 'Ai deja un abonament activ.', code: 'ABONAMENT_ACTIV' });
    }
    if (legat && STARI_RESTANTE.includes(legat.status)) {
      return res.status(409).json(raspunsRestant(legat, { userId, beneficiar, copil }));
    }
    const email = profile?.email || req.body?.email;

    // Planul ales pe /preturi (implicit lunar, ca înainte).
    const plan = PLANS[String(req.body?.plan || 'lunar')] || PLANS.lunar;

    const base = siteUrl();
    const lineItem = plan.priceId
      ? { price: plan.priceId, quantity: 1 }
      : {
        price_data: {
          currency: 'ron',
          product_data: { name: plan.name, description: plan.description },
          unit_amount: Math.round(plan.lei * 100),
          recurring: { interval: plan.interval },
        },
        quantity: 1,
      };

    // Fără probă: prima perioadă se plătește acum și Stripe emite pe loc factura.
    // Abonamentul NU refolosește clientul Stripe existent (spre deosebire de
    // plățile unice): webhookul dezactivează contul după client, iar anularea
    // unui abonament vechi, restant, ar opri și abonamentul nou de pe același
    // client. Checkout creează clientul din e-mail, ca înainte.
    const session = await creeazaSesiunea(userId, {
      mode: 'subscription',
      customer_email: email,
      metadata: { supabase_user_id: beneficiar, plan: plan.id, ...(platitDe ? { platit_de: platitDe } : {}) },
      subscription_data: {
        metadata: { supabase_user_id: beneficiar, plan: plan.id, ...(platitDe ? { platit_de: platitDe } : {}) },
      },
      payment_method_collection: 'always',
      line_items: [lineItem],
      // `plan` și `val` ajung în pagina de mulțumire pentru măsurarea
      // conversiei (GA4 + Meta Pixel) — vezi src/pages/Profile.jsx.
      success_url: `${base}/profil?session_id={CHECKOUT_SESSION_ID}&plan=${plan.id}&val=${plan.lei}${platitDe ? '&copil=1' : ''}`,
      cancel_url: `${base}/preturi?anulat=1&plan=${plan.id}`,
    });

    return res.status(200).json({ url: session.url });
  } catch (err) {
    console.error('Checkout error:', err);
    return res.status(err.status || 500).json({ error: err.message });
  }
};

module.exports.cheieIdempotenta = cheieIdempotenta;
