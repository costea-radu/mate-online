-- ⛔ NU RULA ACEST FIȘIER (audit SB-10, 3 dec. 2026)
-- O parte din instrucțiunile de aici au fost înlocuite de remedierile din audit (supabase/audit_SB*.sql).
-- Rulat din nou, fișierul ar redeschide probleme închise: DB-01 (actualizarea profilului fără restricții), DB-03 (descărcarea fișierelor premium).
-- Starea tuturor fișierelor SQL: supabase/STARE_SCRIPTURI.md. O bază nouă se reface din backup, nu din scripturi.
-- Prima instrucțiune oprește intenționat rularea fișierului întreg:
do $$ begin raise exception 'NU RULA: schema.sql e înlocuit parțial de remedierile din audit (vezi supabase/STARE_SCRIPTURI.md)'; end $$;

-- =====================================================
-- ExamenMate – Supabase Database Setup
-- Rulează acest SQL în Supabase → SQL Editor → New Query
-- =====================================================

-- 1. Tabela de profiluri utilizatori
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID REFERENCES auth.users(id) ON DELETE CASCADE PRIMARY KEY,
  full_name TEXT,
  email TEXT,
  subscription_status TEXT DEFAULT 'inactive' CHECK (subscription_status IN ('active', 'inactive')),
  stripe_customer_id TEXT,
  subscription_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Creare automată profil la înregistrare
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, email)
  VALUES (
    NEW.id,
    NEW.raw_user_meta_data->>'full_name',
    NEW.email
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Trigger: la fiecare user nou, se creează profilul
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 3. Tabela de conținut (exerciții, teste, manuale)
CREATE TABLE IF NOT EXISTS public.content (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  category TEXT NOT NULL CHECK (category IN ('clasa-5', 'clasa-6', 'clasa-7', 'clasa-8', 'evaluare-nationala', 'bacalaureat', 'manuale')),
  content_type TEXT NOT NULL CHECK (content_type IN ('pdf', 'interactive', 'manual')),
  is_free BOOLEAN DEFAULT false,
  file_url TEXT,            -- URL fișier PDF din Supabase Storage
  interactive_data JSONB,   -- Date pentru exerciții interactive
  manual_content TEXT,      -- Conținut manual online (HTML/Markdown)
  sort_order INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 4. Row Level Security (RLS)
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.content ENABLE ROW LEVEL SECURITY;

-- Politici pentru profiles
CREATE POLICY "Users can view own profile"
  ON public.profiles FOR SELECT
  USING (auth.uid() = id);

-- !!! ÎNLOCUIT de supabase/audit_SB01_profiles_scriere.sql (2 dec. 2026, auditul tehnic):
-- !!! NU rula secțiunea de mai jos — redă clientului INSERT/UPDATE pe toate coloanele din profiles
-- !!! (is_admin, abonamentul, Stripe). Triggerul de gardă ar bloca oricum câmpurile protejate.
CREATE POLICY "Users can update own profile"
  ON public.profiles FOR UPDATE
  USING (auth.uid() = id);

-- Politici pentru content
-- Conținutul gratuit e vizibil pentru TOȚI (inclusiv vizitatori neautentificați)
CREATE POLICY "Free content visible to everyone"
  ON public.content FOR SELECT
  USING (is_free = true);

-- Conținutul premium: vizibil doar pentru abonați activi
CREATE POLICY "Premium content visible to subscribers"
  ON public.content FOR SELECT
  USING (
    is_free = false
    AND auth.role() = 'authenticated'
    AND EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
      AND subscription_status = 'active'
    )
  );

-- Politică pentru service role (funcții serverless)
CREATE POLICY "Service role full access to profiles"
  ON public.profiles FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

CREATE POLICY "Service role full access to content"
  ON public.content FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

-- 5. Index-uri pentru performanță
CREATE INDEX IF NOT EXISTS idx_content_category ON public.content(category);
CREATE INDEX IF NOT EXISTS idx_content_type ON public.content(content_type);
CREATE INDEX IF NOT EXISTS idx_content_free ON public.content(is_free);
CREATE INDEX IF NOT EXISTS idx_profiles_stripe ON public.profiles(stripe_customer_id);

-- 6. Storage bucket pentru fișiere PDF
INSERT INTO storage.buckets (id, name, public)
VALUES ('content-files', 'content-files', false)
ON CONFLICT (id) DO NOTHING;

-- Bucket public separat pentru fișierele gratuite
INSERT INTO storage.buckets (id, name, public)
VALUES ('content-files-free', 'content-files-free', true)
ON CONFLICT (id) DO NOTHING;

-- Politică storage: download permis pentru utilizatori autentificați (conținut premium)
CREATE POLICY "Authenticated users can download files"
  ON storage.objects FOR SELECT
  USING (
    bucket_id = 'content-files'
    AND auth.role() = 'authenticated'
  );

-- Politică storage: conținut gratuit accesibil pentru toți
CREATE POLICY "Free files visible to everyone"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'content-files-free');

-- Upload permis doar de admin (service role)
CREATE POLICY "Service role can upload files"
  ON storage.objects FOR INSERT
  WITH CHECK (
    bucket_id IN ('content-files', 'content-files-free')
    AND auth.role() = 'service_role'
  );
