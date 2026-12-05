// Audit SB-19 (AUTH-01): parola de minim 8 caractere, mesajele în română, confirmarea prin
// codul din email și ștergerea conturilor neconfirmate mai vechi de 30 de zile (decizia D21).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('mesajele Supabase Auth ajung în română; pragul parolei e 8, ca în Supabase', async () => {
  const A = await import('../src/lib/mesajeAuth.js');
  assert.strictEqual(A.PAROLA_MIN, 8);
  assert.strictEqual(A.parolaPreaScurta('1234567'), true);
  assert.strictEqual(A.parolaPreaScurta('12345678'), false);
  assert.strictEqual(A.mesajAuth({ message: 'Password should be at least 8 characters.', code: 'weak_password' }), 'Parola trebuie să aibă cel puțin 8 caractere.');
  assert.match(A.mesajAuth({ message: 'Password is known to be weak and easy to guess, please choose a different one.', code: 'weak_password' }), /ușor de ghicit/);
  assert.match(A.mesajAuth({ message: 'User already registered' }), /deja înregistrat/);
  assert.match(A.mesajAuth({ message: 'For security purposes, you can only request this after 42 seconds.' }), /Așteaptă un minut/);
  assert.match(A.mesajAuth({ message: 'Token has expired or is invalid', code: 'otp_expired' }), /Codul nu e bun/);
  assert.strictEqual(A.mesajAuth({ message: 'altceva' }, 'implicit'), 'implicit');
});

test('confirmarea prin codul din email: „email", apoi „signup"; un cod greșit nu ajunge la server (T-19.2)', async () => {
  const A = await import('../src/lib/mesajeAuth.js');
  const tipuri = [];
  const supa = (raspunsuri) => ({ auth: { verifyOtp: async (p) => { tipuri.push(p.type); return raspunsuri.shift(); } } });
  let r = await A.confirmaCuCod(supa([
    { data: null, error: { message: 'Token has expired or is invalid' } },
    { data: { session: { user: { id: 'u1' } }, user: { id: 'u1' } }, error: null },
  ]), ' elev@exemplu.ro ', '123 456');
  assert.deepStrictEqual(tipuri, ['email', 'signup']);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.user.id, 'u1');
  tipuri.length = 0;
  r = await A.confirmaCuCod(supa([]), 'elev@exemplu.ro', '12ab');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(tipuri.length, 0);
  const gresit = { data: null, error: { message: 'Token has expired or is invalid', code: 'otp_expired' } };
  r = await A.confirmaCuCod(supa([gresit, gresit]), 'elev@exemplu.ro', '654321');
  assert.strictEqual(r.ok, false);
  assert.match(r.mesaj, /Codul nu e bun/);
});

test('formularele cu parolă cer minim 8 caractere și traduc erorile; ecranul de după înregistrare (T-19.1)', () => {
  for (const f of ['src/pages/Register.jsx', 'src/pages/ResetareParola.jsx', 'src/components/AccountSettings.jsx']) {
    const s = read(f);
    assert.doesNotMatch(s, /6 caractere|minLength=\{6\}|(password|pw)\.length < 6/, f);
    assert.match(s, /from '\.\.\/lib\/mesajeAuth'/, f);
  }
  const reg = read('src/pages/Register.jsx');
  assert.match(reg, /if \(parolaPreaScurta\(password\)\) \{ setError\(MESAJ_PAROLA_SCURTA\); return; \}/);
  assert.match(reg, /Ai greșit adresa\? Corecteaz-o/);
  assert.match(reg, /confirmaCuCod\(supabase, email, cod\)/);
  assert.match(reg, /autoComplete="one-time-code"/);
});

test('conturile neconfirmate mai vechi de 30 de zile se șterg; celelalte, nu (D21)', () => {
  const C = require('../api/account-cleanup.js');
  const now = new Date('2026-12-05T12:00:00Z');
  const vechi = '2026-10-01T10:00:00Z';
  const nou = '2026-11-20T10:00:00Z';
  const email = [{ provider: 'email' }];
  assert.strictEqual(C.eNeconfirmatVechi({ created_at: vechi, identities: email }, now, 30), true);
  assert.strictEqual(C.eNeconfirmatVechi({ created_at: nou, identities: email }, now, 30), false, 'mai nou de 30 de zile');
  assert.strictEqual(C.eNeconfirmatVechi({ created_at: vechi, identities: email, email_confirmed_at: vechi }, now, 30), false, 'confirmat');
  assert.strictEqual(C.eNeconfirmatVechi({ created_at: vechi, identities: email, last_sign_in_at: nou }, now, 30), false, 's-a autentificat');
  assert.strictEqual(C.eNeconfirmatVechi({ created_at: vechi, identities: [{ provider: 'email' }, { provider: 'google' }] }, now, 30), false, 'are și Google');
  assert.strictEqual(C.eNeconfirmatVechi({ created_at: vechi, app_metadata: { providers: ['email'] } }, now, 30), true, 'fără identities: din app_metadata');
  const src = read('api/account-cleanup.js');
  assert.match(src, /AUTH_NECONFIRMATE_ZILE \|\| '30'/);
  assert.match(src, /stergeCont\.stergeContComplet\(supa, id\)/);
});
