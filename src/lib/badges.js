// =====================================================================
// src/lib/badges.js — insignele elevilor (gamificare)
// Acordate pe server la salvarea scorului (api/_lib/insigne.js) și citite
// de Profesorul Virtual (backend: tabela user_badges) pentru felicitări.
// Necesită scriptul supabase/gamification_schema.sql rulat o dată.
// =====================================================================
import { supabase } from './supabase';

// ctx: { pct, attempts, category, totals: { completed, perfect, byCategory } }
export const BADGES = [
  { id: 'primul-exercitiu', icon: '🎯', name: 'Primul pas',
    desc: 'Ai finalizat primul exercițiu interactiv.',
    check: (c) => c.totals.completed >= 1 },
  { id: 'punctaj-maxim', icon: '🏆', name: 'Punctaj maxim',
    desc: 'Ai obținut punctajul maxim la un exercițiu.',
    check: (c) => c.pct >= 100 },
  { id: 'perseverent', icon: '💪', name: 'Perseverent',
    desc: 'Ai reluat un exercițiu până l-ai stăpânit (3+ încercări, peste 80%).',
    check: (c) => c.attempts >= 3 && c.pct >= 80 },
  { id: 'maraton-5', icon: '🔥', name: 'În formă',
    desc: 'Ai finalizat 5 exerciții interactive.',
    check: (c) => c.totals.completed >= 5 },
  { id: 'maraton-10', icon: '🚀', name: 'De neoprit',
    desc: 'Ai finalizat 10 exerciții interactive.',
    check: (c) => c.totals.completed >= 10 },
  { id: 'maraton-25', icon: '👑', name: 'Campion',
    desc: 'Ai finalizat 25 de exerciții interactive.',
    check: (c) => c.totals.completed >= 25 },
  { id: 'perfectionist', icon: '⭐', name: 'Perfecționist',
    desc: 'Punctaj maxim la 5 exerciții diferite.',
    check: (c) => c.totals.perfect >= 5 },
  { id: 'pregatit-bac', icon: '🎓', name: 'Pregătit de Bac',
    desc: '5 exerciții finalizate din secțiunea Bacalaureat.',
    check: (c) => (c.totals.byCategory['bacalaureat'] || 0) >= 5 },
  { id: 'pregatit-en', icon: '📘', name: 'Pregătit de Evaluare',
    desc: '5 exerciții finalizate din secțiunea Evaluare Națională.',
    check: (c) => (c.totals.byCategory['evaluare-nationala'] || 0) >= 5 },
  // „🎯 Pregătește-mă de examen" (8 nov. 2026): le acordă SERVERUL, la bifa zilei
  // (api/_lib/pregatireZilnica.js → INSIGNE) — aici doar descrierea lor
  { id: 'pregatire-prima-zi', icon: '📝', name: 'Prima zi de pregătire', server: true,
    desc: 'Ai bifat prima zi din „Pregătește-mă de examen".', check: () => false },
  { id: 'pregatire-test-complet', icon: '✅', name: 'Test complet', server: true,
    desc: 'Ai rezolvat un test de examen de la început până la sfârșit.', check: () => false },
  { id: 'pregatire-serie-7', icon: '🔥', name: 'O săptămână de pregătire', server: true,
    desc: '7 zile la rând cu testul zilei.', check: () => false },
  { id: 'pregatire-zile-10', icon: '🎓', name: '10 zile de pregătire', server: true,
    desc: 'Ai lucrat la testul zilei în 10 zile.', check: () => false },
  { id: 'pregatire-serie-30', icon: '🗓️', name: 'O lună fără pauză', server: true,
    desc: '30 de zile la rând cu testul zilei.', check: () => false },
  { id: 'pregatire-zile-50', icon: '🏅', name: '50 de zile de pregătire', server: true,
    desc: 'Ai lucrat la testul zilei în 50 de zile.', check: () => false },
];

// Acordarea insignelor se face pe server (api/_lib/insigne.js, audit SB-17):
// browserul nu mai scrie în user_badges; aici rămân descrierile și citirea.

// Insignele elevului (pentru profil)
export async function getMyBadges(userId) {
  if (!userId) return [];
  try {
    const { data } = await supabase
      .from('user_badges')
      .select('badge_id, name, icon, earned_at')
      .eq('user_id', userId)
      .order('earned_at', { ascending: false });
    return (data || []).map((row) => {
      const def = BADGES.find((b) => b.id === row.badge_id);
      return { id: row.badge_id, icon: row.icon || def?.icon || '🏅', name: row.name || def?.name || row.badge_id, desc: def?.desc || '', earned_at: row.earned_at };
    });
  } catch {
    return [];
  }
}
