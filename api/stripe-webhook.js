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
          console.error('checkout.session.completed: supabase_user_id lipsește din metadata');
          return res.status(400).send('Missing supabase_user_id in metadata');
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
            await alertAdmin({
              emoji: '🚨',
              subject: 'Bilet la meditația live plătit dar NECREDITAT — verifică urgent',
              lines: [
                `Utilizator: <code>${mailer.escapeHtml(String(userId))}</code>, tip: ${mailer.escapeHtml(kind)}, ședința: <code>${mailer.escapeHtml(String(liveSessionId || '—'))}</code>.`,
                `Eroare: <code>${mailer.escapeHtml(String(lErr.message || lErr))}</code>`,
                'Stripe va reîncerca automat webhookul. Dacă eroarea persistă, rulează supabase/meditatii_live.sql.',
              ],
            });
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
            await alertAdmin({
              emoji: '🚨',
              subject: 'Top-up AI plătit dar NECREDITAT — verifică urgent',
              lines: [
                `Utilizator: <code>${mailer.escapeHtml(String(userId))}</code>, pachet: ${mailer.escapeHtml(String(session.metadata.topup_pack))}.`,
                `Eroare: <code>${mailer.escapeHtml(String(tErr.message || tErr))}</code>`,
                'Stripe va reîncerca automat webhookul. Dacă eroarea persistă, rulează supabase/ai_topup.sql.',
              ],
            });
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
        const baseUpdate = {
          stripe_customer_id: customerId,
          subscription_status: 'active',
          subscription_id: session.subscription,
        };
        let { error } = await supabase
          .from('profiles')
          .update({ ...baseUpdate, subscription_started_at: new Date().toISOString() })
          .eq('id', userId);
        if (error && /subscription_started_at/i.test(String(error.message || ''))) {
          ({ error } = await supabase.from('profiles').update(baseUpdate).eq('id', userId));
        }

        if (error) {
          console.error('Supabase update error (checkout.session.completed):', error);
          return res.status(500).send('Database update failed');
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
          ],
        });
        break;
      }

      case 'customer.subscription.updated': {
        const subscription = stripeEvent.data.object;
        const customerId = subscription.customer;
        const status = ['active', 'trialing'].includes(subscription.status) ? 'active' : 'inactive';

        const { error } = await supabase
          .from('profiles')
          .update({ subscription_status: status })
          .eq('stripe_customer_id', customerId);

        if (error) {
          console.error('Supabase update error (customer.subscription.updated):', error);
          return res.status(500).send('Database update failed');
        }
        break;
      }

      case 'customer.subscription.deleted': {
        const subscription = stripeEvent.data.object;
        const customerId = subscription.customer;

        const { error } = await supabase
          .from('profiles')
          .update({
            subscription_status: 'inactive',
            subscription_id: null,
          })
          .eq('stripe_customer_id', customerId);

        if (error) {
          console.error('Supabase update error (customer.subscription.deleted):', error);
          return res.status(500).send('Database update failed');
        }

        // 🔔 Email către admin: abonament anulat
        const prof = await profileByCustomer(supabase, customerId);
        await alertAdmin({
          emoji: '📉',
          subject: 'Abonament ANULAT pe ExamenMate',
          lines: [`<strong>${mailer.escapeHtml(prof.full_name || 'Utilizator')}</strong> (${mailer.escapeHtml(prof.email || '?')}) și-a anulat abonamentul.`],
        });
        break;
      }

      case 'invoice.payment_failed': {
        const invoice = stripeEvent.data.object;
        const customerId = invoice.customer;

        const { error } = await supabase
          .from('profiles')
          .update({ subscription_status: 'inactive' })
          .eq('stripe_customer_id', customerId);

        if (error) {
          console.error('Supabase update error (invoice.payment_failed):', error);
          return res.status(500).send('Database update failed');
        }

        // 🔔 Email către admin: plată eșuată
        const prof = await profileByCustomer(supabase, customerId);
        await alertAdmin({
          emoji: '⚠️',
          subject: 'Plată EȘUATĂ pe ExamenMate',
          lines: [`Plata pentru <strong>${mailer.escapeHtml(prof.full_name || 'un utilizator')}</strong> (${mailer.escapeHtml(prof.email || '?')}) a eșuat — abonamentul a fost dezactivat.`],
        });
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
// IMPORTANT: config-ul trebuie atașat DUPĂ module.exports = handler — în
// versiunea veche era setat înainte și era suprascris (bodyParser rămânea activ).
module.exports.config = {
  api: {
    bodyParser: false,
  },
};
