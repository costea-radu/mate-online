const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { createClient } = require('@supabase/supabase-js');
const mailer = require('./_lib/mailer');
const ai = require('./_lib/ai'); // fmtCredits — creditele AI, unitatea afișată utilizatorului

async function getRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Alertă pe email către admin (best-effort — nu blochează niciodată webhookul).
async function alertAdmin({ emoji, subject, lines }) {
  if (!mailer.enabled()) return;
  try {
    const html = mailer.template({
      title: subject,
      bodyHtml: lines.map((l) => `<p style="margin:6px 0">${l}</p>`).join(''),
      footerNote: 'Alertă automată de la webhookul Stripe al ExamenMate.',
    });
    await mailer.sendMail({ to: mailer.ADMIN_EMAIL, subject: `${emoji} ${subject}`, html });
  } catch (e) { console.error('stripe-webhook: alertă email eșuată:', e.message); }
}

async function profileByCustomer(supabase, customerId) {
  const { data } = await supabase.from('profiles')
    .select('full_name, email').eq('stripe_customer_id', customerId).single();
  return data || {};
}

// Plățile unice (pachete AI, bilete live) au factură, deci și client Stripe.
// Dacă profilul n-are încă unul (n-a avut abonament), îl ținem minte: plățile
// următoare îl refolosesc (api/create-checkout.js) și ajung pe aceeași fișă de
// client. NU suprascrie clientul abonamentului; best-effort — nu pică webhookul.
async function rememberCustomer(supabase, userId, customerId) {
  if (!userId || typeof customerId !== 'string' || !customerId) return;
  try {
    const { error } = await supabase.from('profiles')
      .update({ stripe_customer_id: customerId })
      .eq('id', userId)
      .is('stripe_customer_id', null);
    if (error) console.error('stripe-webhook: clientul Stripe nu s-a putut lega de profil:', error.message);
  } catch (e) {
    console.error('stripe-webhook: clientul Stripe nu s-a putut lega de profil:', e.message);
  }
}

// Audit SB-15 (PAY-05): registrul evenimentelor Stripe (tabela stripe_events).
// Stripe reîncearcă evenimentele; cele deja procesate se confirmă fără alte efecte.
// Registrul nu oprește niciodată plata: dacă tabela lipsește sau scrierea pică,
// evenimentul se procesează ca înainte.
async function registruEveniment(supabase, ev) {
  try {
    const created = ev.created ? new Date(ev.created * 1000).toISOString() : null;
    const { error } = await supabase.from('stripe_events')
      .upsert({ id: ev.id, type: ev.type, created }, { onConflict: 'id', ignoreDuplicates: true });
    if (error) throw new Error(error.message);
    const { data } = await supabase.from('stripe_events').select('processed').eq('id', ev.id).maybeSingle();
    return { inregistrat: true, dejaProcesat: !!(data && data.processed) };
  } catch (e) {
    console.warn('stripe-webhook: registrul evenimentelor indisponibil:', e && e.message);
    return { inregistrat: false, dejaProcesat: false };
  }
}

async function marcheazaProcesat(supabase, id) {
  try {
    const { error } = await supabase.from('stripe_events').update({ processed: true }).eq('id', id);
    if (error) throw new Error(error.message);
  } catch (e) { console.warn('stripe-webhook: evenimentul nu s-a putut marca procesat:', e && e.message); }
}

// Audit R3.1 (PAY-04): o singură alertă pe eveniment, chiar dacă Stripe îl
// reîncearcă (cheia rămâne în stripe_events.note). Fără registru → alertă la
// fiecare încercare, ca înainte.
async function alertaOdata(supabase, eventId, cheie, trimite) {
  let nota = '';
  try {
    const { data } = await supabase.from('stripe_events').select('note').eq('id', eventId).maybeSingle();
    nota = String((data && data.note) || '');
  } catch { nota = ''; }
  if (nota.split(' ').includes(cheie)) return false;
  await trimite();
  try {
    await supabase.from('stripe_events').update({ note: nota ? `${nota} ${cheie}` : cheie }).eq('id', eventId);
  } catch { /* registrul e best-effort */ }
  return true;
}

// Audit R3.2 (PAY-05, ordinea evenimentelor): Stripe nu garantează ordinea
// evenimentelor, iar o livrare eșuată se reîncearcă și după ore. Starea
// abonamentului se citește deci din Stripe la procesare, nu din eveniment: un
// `invoice.payment_failed` întârziat nu mai oprește un abonament plătit între
// timp, iar un `customer.subscription.updated` vechi nu mai reactivează unul
// anulat. Plata eșuată nu mai oprește Premium imediat (decizia D4 = 2, 6 dec.):
// cât timp Stripe reîncearcă plata (`past_due`), contul rămâne activ; se oprește
// când Stripe renunță (`unpaid`) sau anulează abonamentul.
const STARI_ACTIVE = new Set(['active', 'trialing', 'past_due']); // past_due: D4 = 2
const STARI_INCHISE = new Set(['canceled', 'incomplete_expired']);
const idObiect = (x) => (x && typeof x === 'object' ? x.id : x) || null;
const eActiv = (sub) => !!sub && STARI_ACTIVE.has(sub.status);

// Abonamentul unei facturi: `invoice.subscription` (API-urile până la 2025-03-31)
// sau `invoice.parent.subscription_details.subscription` (API-urile noi).
function abonamentulFacturii(invoice) {
  if (!invoice) return null;
  const detalii = invoice.parent && invoice.parent.subscription_details;
  return idObiect(invoice.subscription) || idObiect(detalii && detalii.subscription) || null;
}

// Starea curentă a abonamentului, din Stripe. O eroare de rețea se propagă
// (500 → Stripe reîncearcă, iar la reîncercare starea se citește din nou);
// un abonament pe care cheia nu-l găsește → `dinEveniment`, ca înainte.
async function abonamentulCurent(subscriptionId, dinEveniment = null) {
  try {
    return await stripe.subscriptions.retrieve(subscriptionId);
  } catch (e) {
    if (e && e.code === 'resource_missing' && dinEveniment) {
      console.warn('stripe-webhook: abonamentul nu există în Stripe; folosesc starea din eveniment:', subscriptionId);
      return dinEveniment;
    }
    throw e;
  }
}

// Câmpurile profilului pentru starea abonamentului: activ la `active`, `trialing` și
// `past_due` (D4 = 2);
// la abonamentul încheiat (anulat, expirat) contul nu mai e legat de el.
function campuriAbonament(sub) {
  return {
    subscription_status: eActiv(sub) ? 'active' : 'inactive',
    subscription_id: STARI_INCHISE.has(sub.status) ? null : sub.id,
  };
}

// Scrie starea pe contul legat de abonament: întâi după `subscription_id`; altfel
// după client, doar pe un cont fără alt abonament (date vechi). Un cont trecut
// între timp pe alt abonament (Checkout creează alt client) nu se atinge.
// → numărul de conturi actualizate
async function aplicaStareaAbonamentului(supabase, sub) {
  const campuri = campuriAbonament(sub);
  let { data, error } = await supabase.from('profiles')
    .update(campuri).eq('subscription_id', sub.id).select('id');
  if (error) throw new Error(error.message);
  const customerId = idObiect(sub.customer);
  if ((!data || !data.length) && customerId) {
    ({ data, error } = await supabase.from('profiles')
      .update(campuri).eq('stripe_customer_id', customerId).is('subscription_id', null).select('id'));
    if (error) throw new Error(error.message);
  }
  const n = (data || []).length;
  if (!n) console.warn('stripe-webhook: niciun cont legat de abonament', JSON.stringify({ subscription: sub.id, status: sub.status }));
  return n;
}

// Audit R3.6 (decizia D5 = 2, 6 dec.): la o rambursare integrală sau la o contestație
// (chargeback), ce s-a cumpărat cu plata respectivă se retrage automat: abonamentul se
// anulează (Premium se oprește), creditele AI din pachet expiră acum, biletul live
// nefolosit devine „rambursat”. O rambursare PARȚIALĂ nu retrage nimic (doar alertă):
// e drumul pentru un gest de bunăvoință fără oprirea abonamentului.
const sumaPlatii = (ch) => (ch && ch.amount != null ? `${(ch.amount / 100).toFixed(2)} ${String(ch.currency || '').toUpperCase()}` : '—');
const emailPlatii = (ch) => (ch && ((ch.billing_details && ch.billing_details.email) || ch.receipt_email)) || '?';

// Ce s-a cumpărat cu o plată. Plata se citește în versiunea API a bibliotecii (are
// `invoice` și `payment_intent`): factura duce la abonament, iar o plată unică la
// sesiunea Checkout, cu metadatele ei (pachet AI sau bilet live).
async function cumparaturaPlatii(chargeId) {
  const ch = await stripe.charges.retrieve(chargeId);
  let subscriptionId = null;
  if (ch.invoice) subscriptionId = abonamentulFacturii(await stripe.invoices.retrieve(idObiect(ch.invoice)));
  let sesiune = null;
  if (!subscriptionId && ch.payment_intent) {
    const r = await stripe.checkout.sessions.list({ payment_intent: idObiect(ch.payment_intent), limit: 1 });
    sesiune = (r && r.data && r.data[0]) || null;
  }
  return { ch, subscriptionId, sesiune };
}

// Retrage cumpărătura. Idempotent: abonament deja anulat, credite deja expirate sau
// bilet deja retras → nimic. → ce s-a retras, pentru alertă
async function retrageCumparatura(supabase, { subscriptionId, sesiune }) {
  const facute = [];
  if (subscriptionId) {
    let sub = null;
    try { sub = await stripe.subscriptions.retrieve(subscriptionId); }
    catch (e) { if (!(e && e.code === 'resource_missing')) throw e; }
    if (sub && !STARI_INCHISE.has(sub.status)) {
      sub = await stripe.subscriptions.cancel(subscriptionId);
      facute.push('abonamentul a fost anulat, deci Premium s-a oprit');
    }
    if (sub) await aplicaStareaAbonamentului(supabase, sub);
    return facute;
  }
  const meta = (sesiune && sesiune.metadata) || {};
  const acum = new Date().toISOString();
  if (sesiune && meta.topup_pack) {
    const { data, error } = await supabase.from('ai_topups').update({ expires_at: acum })
      .eq('stripe_session_id', sesiune.id).gt('expires_at', acum).select('id');
    if (error) throw new Error(error.message);
    if (data && data.length) facute.push('creditele AI din pachet au fost retrase');
  }
  if (sesiune && meta.live_kind) {
    const { data, error } = await supabase.from('live_tickets').update({ status: 'rambursat' })
      .eq('stripe_session_id', sesiune.id).eq('status', 'platit').select('id');
    if (error) throw new Error(error.message);
    facute.push(data && data.length ? 'biletul live a fost retras (marcat „rambursat”)' : 'biletul live fusese deja folosit sau retras');
  }
  return facute;
}

function liniiCumparatura(c, facute) {
  const m = (c.sesiune && c.sesiune.metadata) || {};
  const ce = c.subscriptionId ? `abonamentul <code>${mailer.escapeHtml(c.subscriptionId)}</code>`
    : c.sesiune ? `sesiunea <code>${mailer.escapeHtml(c.sesiune.id)}</code> (${mailer.escapeHtml(m.topup_name || m.topup_pack || m.live_kind || '?')})`
      : 'o plată fără legătură cu site-ul';
  return [
    `Plata: <strong>${sumaPlatii(c.ch)}</strong> · E-mail: ${mailer.escapeHtml(emailPlatii(c.ch))} · ${ce}.`,
    facute.length ? `Retras automat: ${facute.map((x) => mailer.escapeHtml(x)).join('; ')}.` : 'Nu s-a retras nimic.',
  ];
}

const handler = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).send('Method Not Allowed');
  }

  const sig = req.headers['stripe-signature'];
  const rawBody = await getRawBody(req);

  let stripeEvent;

  try {
    stripeEvent = stripe.webhooks.constructEvent(
      rawBody,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  const supabase = createClient(
    process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY
  );

  const registru = await registruEveniment(supabase, stripeEvent);
  if (registru.dejaProcesat) return res.status(200).json({ received: true, duplicate: true });

  try {
    switch (stripeEvent.type) {
      case 'checkout.session.completed': {
        const session = stripeEvent.data.object;
        const userId = session.metadata?.supabase_user_id;
        const customerId = session.customer;

        if (!userId) {
          // Audit R3.1: sesiune care nu e a platformei (link de plată, factură din
          // panoul Stripe) → confirmată (200), ca Stripe să n-o reîncerce 3 zile
          // degeaba; rămâne în jurnal, iar adminul primește o alertă de informare.
          console.warn('checkout.session.completed fără supabase_user_id — sesiune din afara platformei:', session.id);
          const suma = session.amount_total != null ? `${(session.amount_total / 100).toFixed(2)} ${String(session.currency || '').toUpperCase()}` : '—';
          await alertAdmin({
            emoji: 'ℹ️',
            subject: 'Plată Stripe fără cont ExamenMate',
            lines: [
              `Sesiunea <code>${mailer.escapeHtml(String(session.id))}</code> (${mailer.escapeHtml(String(session.mode || '?'))}) nu are <code>supabase_user_id</code> în metadate, deci nu a activat nimic pe site.`,
              `Sumă: <strong>${suma}</strong> · E-mail: ${mailer.escapeHtml(session.customer_details?.email || '?')}`,
              'Dacă plata e pentru ExamenMate (nu un link de plată separat), activează contul manual sau rambursează plata.',
            ],
          });
          break;
        }

        // ── BILET LA MEDITAȚIILE LIVE (mode: 'payment') ──────────────────
        // grup (o ședință anume, 20 lei) sau 1-la-1 (se folosește oricând, 30 lei).
        // Idempotent pe stripe_session_id; NU atinge abonamentul.
        if (session.metadata?.live_kind) {
          const kind = session.metadata.live_kind === 'privat' ? 'privat' : 'grup';
          const liveSessionId = kind === 'grup' ? (session.metadata.live_session_id || null) : null;
          const { error: lErr } = await supabase.from('live_tickets').upsert({
            user_id: userId,
            kind,
            session_id: liveSessionId,
            price_bani: session.amount_total != null ? session.amount_total : null,
            stripe_session_id: session.id,
            status: 'platit',
          }, { onConflict: 'stripe_session_id', ignoreDuplicates: true });
          if (lErr) {
            // BANI ÎNCASAȚI fără bilet → 500, ca Stripe să REÎNCERCE + alertă
            console.error('live: biletul nu s-a putut crea:', lErr);
            await alertaOdata(supabase, stripeEvent.id, 'bilet-necreditat', () => alertAdmin({
              emoji: '🚨',
              subject: 'Bilet la meditația live plătit dar NECREDITAT — verifică urgent',
              lines: [
                `Utilizator: <code>${mailer.escapeHtml(String(userId))}</code>, tip: ${mailer.escapeHtml(kind)}, ședința: <code>${mailer.escapeHtml(String(liveSessionId || '—'))}</code>.`,
                `Eroare: <code>${mailer.escapeHtml(String(lErr.message || lErr))}</code>`,
                'Stripe va reîncerca automat webhookul. Dacă eroarea persistă, rulează supabase/meditatii_live.sql.',
              ],
            }));
            return res.status(500).send('Live ticket failed');
          }
          await rememberCustomer(supabase, userId, customerId);
          const { data: prof3 } = await supabase.from('profiles').select('full_name, email').eq('id', userId).single();
          const amount3 = session.amount_total != null ? `${(session.amount_total / 100).toFixed(2)} ${String(session.currency || '').toUpperCase()}` : '—';
          await alertAdmin({
            emoji: '🎥',
            subject: `Bilet la meditația live (${kind === 'grup' ? 'grup' : '1-la-1'}) cumpărat pe ExamenMate`,
            lines: [
              `<strong>${mailer.escapeHtml(prof3?.full_name || 'Utilizator')}</strong> (${mailer.escapeHtml(prof3?.email || session.customer_details?.email || '?')})`,
              `Tip: <strong>${kind === 'grup' ? 'ședință de grup' : 'ședință 1-la-1'}</strong> · Sumă: <strong>${amount3}</strong>`,
            ],
          });
          break;
        }

        // ── PACHET AI SUPLIMENTAR (top-up, mode: 'payment') ──────────────
        // NU atinge abonamentul. Creditează bugetul AI în `ai_topups`,
        // idempotent pe stripe_session_id (Stripe poate retrimite evenimentul).
        if (session.metadata?.topup_pack) {
          const creditLei = parseFloat(session.metadata.topup_credit_lei || '0');
          const days = parseInt(session.metadata.topup_days || '30', 10);
          if (!(creditLei > 0)) {
            console.error('topup: topup_credit_lei invalid în metadata:', session.metadata.topup_credit_lei);
            return res.status(400).send('Invalid topup_credit_lei');
          }
          const { error: tErr } = await supabase.from('ai_topups').upsert({
            user_id: userId,
            pack_id: session.metadata.topup_pack,
            name: session.metadata.topup_name || session.metadata.topup_pack,
            credit_micro: Math.round(creditLei * 1e6),
            price_bani: session.amount_total != null ? session.amount_total : null,
            stripe_session_id: session.id,
            expires_at: new Date(Date.now() + days * 24 * 3600 * 1000).toISOString(),
          }, { onConflict: 'stripe_session_id', ignoreDuplicates: true });

          if (tErr) {
            // BANI ÎNCASAȚI fără creditare → 500, ca Stripe să REÎNCERCE
            // (se vindecă singur după rularea migrării ai_topup.sql) + alertă.
            console.error('topup: creditarea a eșuat:', tErr);
            await alertaOdata(supabase, stripeEvent.id, 'topup-necreditat', () => alertAdmin({
              emoji: '🚨',
              subject: 'Top-up AI plătit dar NECREDITAT — verifică urgent',
              lines: [
                `Utilizator: <code>${mailer.escapeHtml(String(userId))}</code>, pachet: ${mailer.escapeHtml(String(session.metadata.topup_pack))}.`,
                `Eroare: <code>${mailer.escapeHtml(String(tErr.message || tErr))}</code>`,
                'Stripe va reîncerca automat webhookul. Dacă eroarea persistă, rulează supabase/ai_topup.sql.',
              ],
            }));
            return res.status(500).send('Topup credit failed');
          }

          await rememberCustomer(supabase, userId, customerId);
          const { data: prof2 } = await supabase.from('profiles').select('full_name, email').eq('id', userId).single();
          const amount2 = session.amount_total != null ? `${(session.amount_total / 100).toFixed(2)} ${String(session.currency || '').toUpperCase()}` : '—';
          await alertAdmin({
            emoji: '💳',
            subject: 'Pachet AI suplimentar cumpărat pe ExamenMate',
            lines: [
              `<strong>${mailer.escapeHtml(prof2?.full_name || 'Utilizator')}</strong> (${mailer.escapeHtml(prof2?.email || session.customer_details?.email || '?')})`,
              `Pachet: <strong>${mailer.escapeHtml(session.metadata.topup_name || session.metadata.topup_pack)}</strong> · Sumă: <strong>${amount2}</strong> · Credite adăugate: <strong>${ai.fmtCredits(creditLei)} credite AI</strong> (${days} zile)`,
            ],
          });
          break;
        }

        // ── ABONAMENT NOU (mode: 'subscription', ca înainte) ─────────────
        // subscription_started_at (supabase/reviews_v2.sql) alimentează invitația
        // la recenzie „după 7 zile de abonament" (api/review-invite.js). Dacă
        // coloana lipsește (SQL nerulat), reluăm fără ea — webhookul NU trebuie
        // să pice (Stripe ar reîncerca la nesfârșit).
        // Starea abonamentului se citește din Stripe (audit R3.2): dacă evenimentul a
        // întârziat și abonamentul a fost anulat între timp, contul nu se activează.
        // Dacă Stripe nu răspunde, contul se activează ca înainte — plata tocmai s-a făcut.
        let stareAbonament = { subscription_status: 'active', subscription_id: session.subscription };
        if (session.subscription) {
          try {
            stareAbonament = campuriAbonament(await stripe.subscriptions.retrieve(idObiect(session.subscription)));
          } catch (e) {
            console.warn('stripe-webhook: starea abonamentului nu s-a putut citi din Stripe; îl activez ca înainte:', e && e.message);
          }
        }
        const baseUpdate = {
          stripe_customer_id: customerId,
          ...stareAbonament,
        };

        // Audit R3.3: contul avea deja ALT abonament activ (plată pornită din două file)?
        // Adminul e anunțat după actualizare — unul dintre ele trebuie anulat și rambursat.
        const { data: inainte } = await supabase.from('profiles')
          .select('subscription_id, subscription_status').eq('id', userId).maybeSingle();
        const subNou = idObiect(session.subscription);
        const subVechi = inainte && inainte.subscription_status === 'active' && inainte.subscription_id && inainte.subscription_id !== subNou
          ? inainte.subscription_id : null;
        let { data: atinse, error } = await supabase
          .from('profiles')
          .update({ ...baseUpdate, subscription_started_at: new Date().toISOString() })
          .eq('id', userId)
          .select('id');
        if (error && /subscription_started_at/i.test(String(error.message || ''))) {
          ({ data: atinse, error } = await supabase.from('profiles').update(baseUpdate).eq('id', userId).select('id'));
        }

        if (error) {
          console.error('Supabase update error (checkout.session.completed):', error);
          return res.status(500).send('Database update failed');
        }

        // Audit R3.1 (PAY-04): abonament plătit, dar niciun cont actualizat (cont șters
        // între timp, metadate greșite) → 500, ca Stripe să reîncerce (se rezolvă singur
        // dacă profilul e refăcut), și o singură alertă pentru admin.
        if (!atinse || !atinse.length) {
          console.error('checkout.session.completed: abonament plătit, dar niciun cont actualizat', JSON.stringify({ session: session.id, userId }));
          const suma = session.amount_total != null ? `${(session.amount_total / 100).toFixed(2)} ${String(session.currency || '').toUpperCase()}` : '—';
          await alertaOdata(supabase, stripeEvent.id, 'cont-lipsa', () => alertAdmin({
            emoji: '🚨',
            subject: 'Abonament plătit dar NEACTIVAT — contul nu există',
            lines: [
              `Contul <code>${mailer.escapeHtml(String(userId))}</code> din metadate nu există (șters între timp?), deci abonamentul nu s-a activat pe nimeni.`,
              `Sesiunea: <code>${mailer.escapeHtml(String(session.id))}</code> · Sumă: <strong>${suma}</strong> · E-mail: ${mailer.escapeHtml(session.customer_details?.email || '?')}`,
              'Stripe reîncearcă automat până la 3 zile: dacă refaci contul, abonamentul se activează la reîncercare. Altfel, anulează abonamentul și rambursează plata din Stripe.',
            ],
          }));
          return res.status(500).send('Profile not found');
        }

        if (subVechi) {
          let vechiActiv = false;
          try { vechiActiv = eActiv(await stripe.subscriptions.retrieve(subVechi)); } catch { vechiActiv = false; }
          if (vechiActiv) {
            await alertaOdata(supabase, stripeEvent.id, 'abonament-dublu', () => alertAdmin({
              emoji: '🚨',
              subject: 'Abonament DUBLU pe același cont — verifică',
              lines: [
                `Contul <code>${mailer.escapeHtml(String(userId))}</code> avea deja abonamentul activ <code>${mailer.escapeHtml(subVechi)}</code>, iar acum a plătit încă unul: <code>${mailer.escapeHtml(String(subNou))}</code>.`,
                'Contul e legat acum de abonamentul nou. Anulează-l pe cel vechi din Stripe și rambursează plata în plus, dacă e cazul.',
              ],
            }));
          }
        }

        // 🔔 Email către admin: abonament nou
        const { data: prof } = await supabase.from('profiles').select('full_name, email').eq('id', userId).single();
        const amount = session.amount_total != null ? `${(session.amount_total / 100).toFixed(2)} ${String(session.currency || '').toUpperCase()}` : '—';
        await alertAdmin({
          emoji: '🎉',
          subject: 'Abonament NOU pe ExamenMate',
          lines: [
            `<strong>${mailer.escapeHtml(prof?.full_name || 'Utilizator')}</strong> (${mailer.escapeHtml(prof?.email || session.customer_details?.email || '?')})`,
            `Sumă: <strong>${amount}</strong>`,
            `Stripe customer: <code>${mailer.escapeHtml(String(customerId || ''))}</code>`,
            ...(stareAbonament.subscription_status === 'active' ? [] : ['Atenție: abonamentul nu mai era activ în Stripe la procesare (evenimentul a întârziat), așa că contul NU s-a activat.']),
          ],
        });
        break;
      }

      // Audit R3.2: starea abonamentului se citește din Stripe, nu din eveniment
      // (vezi aplicaStareaAbonamentului) — ordinea evenimentelor nu mai contează.
      case 'customer.subscription.updated': {
        const sub = await abonamentulCurent(stripeEvent.data.object.id, stripeEvent.data.object);
        await aplicaStareaAbonamentului(supabase, sub);
        break;
      }

      case 'customer.subscription.deleted': {
        const sub = await abonamentulCurent(stripeEvent.data.object.id, stripeEvent.data.object);
        await aplicaStareaAbonamentului(supabase, sub);

        // 🔔 Email către admin: abonament anulat
        const prof = await profileByCustomer(supabase, idObiect(sub.customer));
        await alertAdmin({
          emoji: '📉',
          subject: 'Abonament ANULAT pe ExamenMate',
          lines: [`<strong>${mailer.escapeHtml(prof.full_name || 'Utilizator')}</strong> (${mailer.escapeHtml(prof.email || '?')}) și-a anulat abonamentul.`],
        });
        break;
      }

      case 'invoice.payment_failed': {
        const invoice = stripeEvent.data.object;
        const customerId = idObiect(invoice.customer);
        const subscriptionId = abonamentulFacturii(invoice);
        if (!subscriptionId) {
          // factură fără abonament (plată unică): Premium nu se schimbă
          console.log('invoice.payment_failed fără abonament; Premium rămâne neschimbat:', invoice.id);
          break;
        }
        // Dacă Stripe nu găsește abonamentul, contul rămâne cum e (doar alertă).
        let sub = null;
        try { sub = await abonamentulCurent(subscriptionId); }
        catch (e) { if (!(e && e.code === 'resource_missing')) throw e; }
        if (sub) await aplicaStareaAbonamentului(supabase, sub);
        else console.warn('invoice.payment_failed: abonamentul nu există în Stripe; Premium rămâne neschimbat:', subscriptionId);

        // 🔔 Email către admin: plată eșuată
        const prof = await profileByCustomer(supabase, customerId);
        const urmare = !sub ? 'abonamentul nu a fost găsit în Stripe, deci contul a rămas neschimbat.'
          : sub.status === 'past_due' ? 'Premium rămâne activ cât timp Stripe reîncearcă plata (decizia D4); se oprește dacă Stripe renunță.'
            : eActiv(sub) ? 'abonamentul e totuși activ acum (plata a reușit între timp).'
              : 'abonamentul a fost dezactivat.';
        await alertAdmin({
          emoji: '⚠️',
          subject: 'Plată EȘUATĂ pe ExamenMate',
          lines: [`Plata pentru <strong>${mailer.escapeHtml(prof.full_name || 'un utilizator')}</strong> (${mailer.escapeHtml(prof.email || '?')}) a eșuat — ${urmare}`],
        });
        break;
      }

      // Audit R3.6 (D5 = 2): rambursări și contestații
      case 'charge.refunded': {
        const c = await cumparaturaPlatii(stripeEvent.data.object.id);
        const integrala = c.ch.refunded === true || (c.ch.amount_refunded || 0) >= (c.ch.amount || 0);
        const facute = integrala ? await retrageCumparatura(supabase, c) : [];
        await alertaOdata(supabase, stripeEvent.id, 'rambursare', () => alertAdmin({
          emoji: '↩️',
          subject: integrala ? 'Rambursare integrală pe ExamenMate' : 'Rambursare parțială pe ExamenMate',
          lines: [
            ...liniiCumparatura(c, facute),
            ...(integrala ? [] : ['Rambursarea e parțială, deci cumpărătura rămâne (decizia D5).']),
          ],
        }));
        break;
      }

      case 'charge.dispute.created': {
        const dispute = stripeEvent.data.object;
        const c = await cumparaturaPlatii(idObiect(dispute.charge));
        const facute = await retrageCumparatura(supabase, c);
        await alertaOdata(supabase, stripeEvent.id, 'contestatie', () => alertAdmin({
          emoji: '🚨',
          subject: 'Contestație de plată (chargeback) pe ExamenMate — răspunde din Stripe',
          lines: [
            ...liniiCumparatura(c, facute),
            `Motiv: <code>${mailer.escapeHtml(String(dispute.reason || '?'))}</code>. Răspunde contestației din panoul Stripe până la termen, cu dovezi.`,
          ],
        }));
        break;
      }

      case 'charge.dispute.closed': {
        const dispute = stripeEvent.data.object;
        const castigata = dispute.status === 'won';
        await alertaOdata(supabase, stripeEvent.id, 'contestatie-inchisa', () => alertAdmin({
          emoji: castigata ? '✅' : '📉',
          subject: `Contestația de plată s-a încheiat${castigata ? ': câștigată' : ''}`,
          lines: [
            `Plata <code>${mailer.escapeHtml(String(idObiect(dispute.charge) || '?'))}</code>, rezultat: <code>${mailer.escapeHtml(String(dispute.status || '?'))}</code>.`,
            castigata
              ? 'Banii rămân la tine. Ce s-a retras la deschiderea contestației nu se reface automat — dacă vrei, reactivează manual.'
              : 'Verifică rezultatul în Stripe; cumpărătura rămâne retrasă.',
          ],
        }));
        break;
      }

      default:
        console.log(`Unhandled event type: ${stripeEvent.type}`);
    }
  } catch (err) {
    console.error('Webhook processing error:', err);
    return res.status(500).send('Webhook processing error');
  }

  if (registru.inregistrat) await marcheazaProcesat(supabase, stripeEvent.id);
  return res.status(200).json({ received: true });
};

module.exports = handler;
module.exports.registruEveniment = registruEveniment;
module.exports.marcheazaProcesat = marcheazaProcesat;
module.exports.abonamentulFacturii = abonamentulFacturii;
module.exports.campuriAbonament = campuriAbonament;
// IMPORTANT: config-ul trebuie atașat DUPĂ module.exports = handler — în
// versiunea veche era setat înainte și era suprascris (bodyParser rămânea activ).
module.exports.config = {
  api: {
    bodyParser: false,
  },
};
