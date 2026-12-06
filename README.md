# ExamenMate

Platformă de pregătire la matematică pentru Evaluarea Națională și Bacalaureat: teste și rezolvări după barem, exerciții interactive, Profesorul Virtual (AI), meditații live, auxiliare pentru clasele 5–12. Site: [examenmate.com](https://examenmate.com).

## Arhitectura

- **Frontend:** React 18 + Vite 8 (aplicație cu o singură pagină, instalabilă ca PWA prin `vite-plugin-pwa`), React Router 7.
- **Server:** funcții serverless Vercel în `api/` (70 fișiere, Node.js 22, CommonJS); modulele comune sunt în `api/_lib/`.
- **Bază de date, autentificare, fișiere:** Supabase (Postgres 17 cu RLS, Auth, Storage).
- **Plăți:** Stripe — abonament Premium (lunar sau anual), pachete de credite AI, bilete la meditațiile live.
- **E-mail:** SMTP prin `nodemailer` (alerte pentru administrator, avertismente de inactivitate).

## Structura

```
mate-online/
├── api/              # funcții serverless (Vercel); api/_lib/ = module comune
├── src/              # aplicația React: pages/, components/, lib/, context/
├── public/           # fișiere statice
├── supabase/         # scripturile SQL (129); STARE_SCRIPTURI.md arată care sunt aplicate
├── scripts/          # unelte: generarea conținutului (continut/), copia de siguranță a Storage, migrări
├── test/             # teste node:test — npm test
├── eval/             # evaluări ale răspunsurilor AI — npm run eval
├── vercel.json       # configurarea Vercel (rute, antete, sarcini programate)
└── vite.config.js    # build-ul și PWA-ul
```

## Dezvoltare

```bash
npm install
npm run dev      # serverul Vite local
npm test         # toate testele (trebuie să treacă înainte de orice push)
npm run build    # build-ul de producție în dist/
```

Funcțiile din `api/` rulează pe Vercel; local se testează prin `npm test`, cu Supabase și Stripe simulate.

## Publicarea

Repository-ul e legat de Vercel: fiecare push pe `main` publică automat în producție. Starea publicării apare la commit pe GitHub („Vercel — Deployment has completed”).

### Variabile de mediu (Vercel → Settings → Environment Variables)

| Variabilă | Rol |
|---|---|
| `SUPABASE_URL` (sau `VITE_SUPABASE_URL`) | URL-ul proiectului Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | cheia service role — **doar pe server**, niciodată în frontend sau în repository |
| `SUPABASE_JWT_SECRET` | verificarea locală a sesiunilor |
| `STRIPE_SECRET_KEY` | cheia secretă Stripe |
| `STRIPE_WEBHOOK_SECRET` | secretul de semnare al webhookului Stripe |
| `STRIPE_PRICE_MONTHLY`, `STRIPE_PRICE_ANNUAL` | ID-urile prețurilor recurente din Stripe (recomandat; vezi mai jos) |
| `PRICE_MONTHLY_LEI`, `PRICE_ANNUAL_LEI` | prețurile folosite când lipsesc ID-urile de mai sus (implicit 50 și 500 lei) |
| `SITE_URL` | adresa site-ului (linkurile de întoarcere din Stripe) |
| `EMAIL_USER`, `EMAIL_APP_PASSWORD`, `EMAIL_FROM`, `EMAIL_FROM_NAME`, `ADMIN_EMAIL` | trimiterea e-mailurilor și adresa care primește alertele |

Frontendul folosește variabilele `VITE_GA4_ID`, `VITE_META_PIXEL_ID`, `VITE_SUPABASE_ANON_KEY`, `VITE_SUPABASE_URL`, `VITE_TIKTOK_PIXEL_ID`, `VITE_VERCEL_GIT_COMMIT_SHA`. Restul variabilelor (AI, meditații live, rețele sociale etc.) se văd în cod: `grep -rhoE "process\.env\.[A-Z0-9_]+" api | sort -u`.

## Stripe

### Webhook

Destinația din Stripe (Workbench → Webhooks): `https://examenmate.com/api/stripe-webhook`, cu secretul în `STRIPE_WEBHOOK_SECRET`. Evenimentele tratate în `api/stripe-webhook.js` — toate 7 trebuie bifate:

| Eveniment | Ce face |
|---|---|
| `checkout.session.completed` | activează abonamentul, creditează pachetul AI sau creează biletul live |
| `customer.subscription.updated` | actualizează contul după starea curentă a abonamentului, citită din Stripe |
| `customer.subscription.deleted` | dezactivează contul la încheierea abonamentului |
| `invoice.payment_failed` | alertă pentru administrator (Premium rămâne activ cât timp Stripe reîncearcă plata) |
| `charge.refunded` | la rambursarea integrală, retrage ce s-a cumpărat; la cea parțială, doar alertă |
| `charge.dispute.created` | la o contestație (chargeback), retrage ce s-a cumpărat și trimite alertă |
| `charge.dispute.closed` | alertă cu rezultatul contestației |

Fiecare eveniment se procesează o singură dată (registrul `stripe_events`), iar starea abonamentului se citește din Stripe la procesare, deci ordinea în care sosesc evenimentele nu contează.

### Plățile eșuate

În Stripe → Billing → Revenue recovery → Retries:
- „When the first payment attempt for a renewal fails”: **leave the subscription past-due** — Premium rămâne activ cât timp Stripe reîncearcă plata;
- „If all retries for a payment fail”: **cancel the subscription** — abonamentul se anulează, iar contul se dezactivează.

### Prețurile

Fără `STRIPE_PRICE_MONTHLY` / `STRIPE_PRICE_ANNUAL`, fiecare abonare creează în Stripe un produs și un preț nou, din `PRICE_*_LEI`. Recomandat: un produs „ExamenMate Premium” cu două prețuri recurente în RON (lunar și anual), cu ID-urile (`price_…`) puse în cele două variabile. Sumele trebuie să fie cele afișate pe site.

### Reguli

- Un singur abonament plătitor pe cont: înaintea unei plăți noi, abonamentul legat de cont se verifică în Stripe (activ → refuz; neplătit → plata restanței sau închiderea lui).
- Părintele poate plăti abonamentul copilului (`metadata.platit_de`); îl gestionează din contul lui, chiar dacă asocierea dintre conturi s-a rupt.
- La ștergerea contului: abonamentul propriu se anulează imediat; cele plătite pentru copii se opresc la sfârșitul perioadei deja plătite.

## Baza de date

Scripturile din `supabase/` se rulează în ordinea din `supabase/STARE_SCRIPTURI.md`. Orice tabelă nouă din schema `public` primește, în același fișier SQL, RLS, politici și GRANT-urile pentru `authenticated` și `service_role` (pentru `anon` doar dacă datele sunt publice) — vezi `CLAUDE.md`.
