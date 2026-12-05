// =====================================================================
// src/lib/mesajeAuth.js — mesajele de autentificare, în română (audit SB-19, AUTH-01)
// Supabase răspunde în engleză („Password should be at least 8 characters."), iar elevii
// vedeau mesajul ca atare. Pragul parolei e cel din Supabase (Authentication → Policies,
// lungimea minimă 8, setată la SB-09); dacă se schimbă acolo, se schimbă și PAROLA_MIN.
// =====================================================================
export const PAROLA_MIN = 8;
export const MESAJ_PAROLA_SCURTA = `Parola trebuie să aibă cel puțin ${PAROLA_MIN} caractere.`;

export function parolaPreaScurta(parola) {
  return String(parola || '').length < PAROLA_MIN;
}

// Traduce erorile Supabase Auth. `implicit` = ce se arată când eroarea nu e recunoscută.
export function mesajAuth(err, implicit = 'A apărut o eroare. Încearcă din nou.') {
  const msg = String((err && err.message) || (typeof err === 'string' ? err : '') || '');
  const code = String((err && err.code) || '');
  const lung = msg.match(/at least (\d+) characters/i);
  if (lung) return `Parola trebuie să aibă cel puțin ${lung[1]} caractere.`;
  if (code === 'weak_password' || /weak|easy to guess|pwned|compromised|leaked/i.test(msg)) return 'Parola aceasta e prea ușor de ghicit sau apare în liste de parole furate. Alege alta.';
  if (code === 'user_already_exists' || /already (been )?registered/i.test(msg)) return 'Acest email este deja înregistrat. Încearcă să te autentifici.';
  if (code === 'same_password' || /different from the old/i.test(msg)) return 'Parola nouă trebuie să fie diferită de cea veche.';
  if (code === 'otp_expired' || /token has expired|invalid.*(otp|token)/i.test(msg)) return 'Codul nu e bun sau a expirat. Verifică cifrele sau cere un email nou.';
  if (/rate.?limit/i.test(code) || /rate limit|too many|security purposes|after \d+ seconds/i.test(msg)) return 'Prea multe încercări. Așteaptă un minut și reîncearcă.';
  if (code === 'email_address_invalid' || /unable to validate email|invalid.*email|email.*invalid/i.test(msg)) return 'Adresa de email nu pare corectă. Verifică-o și încearcă din nou.';
  return implicit;
}

// Confirmarea contului cu codul din emailul de confirmare (audit SB-19, decizia D21).
// Șablonul „Confirm signup" din Supabase afișează {{ .Token }}. Încearcă tipul 'email'
// (acoperă și confirmarea înregistrării), apoi 'signup'. → { ok, user } sau { ok: false, mesaj }
export const COD_VALID = /^\d{6,8}$/;
export async function confirmaCuCod(supabase, email, cod) {
  const token = String(cod || '').replace(/\s+/g, '');
  if (!COD_VALID.test(token)) return { ok: false, mesaj: 'Codul are 6 cifre — copiază-l din email.' };
  let ultima = null;
  for (const type of ['email', 'signup']) {
    const { data, error } = await supabase.auth.verifyOtp({ email: String(email || '').trim(), token, type });
    if (!error && data && (data.session || data.user)) return { ok: true, user: data.user || (data.session && data.session.user) || null };
    ultima = error;
    if (error && /rate limit|too many|security purposes/i.test(error.message || '')) break;
  }
  return { ok: false, mesaj: mesajAuth(ultima, 'Codul nu e bun sau a expirat. Verifică cifrele sau cere un email nou.') };
}
