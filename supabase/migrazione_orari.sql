-- Migrazione: orari, vacanze e serie che saltano le feste, modificabili dentro l'agenda.
-- Crea una tabella nuova e non tocca quelle che ci sono già: i tuoi dati restano come sono.
-- Da eseguire UNA volta su Supabase: SQL Editor → New query → incolla → Run.
--
-- Righe: "o-AAAAMMGG" = settimana tipo valida da quel giorno; "v-…" = vacanza; "r-…" = serie che salta feste e vacanze.

create table if not exists public.settings (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.settings enable row level security;
revoke all on table public.settings from anon;
grant select, insert, update, delete on table public.settings to authenticated;
grant select on table public.settings to service_role;   -- la legge la funzione delle notifiche
drop policy if exists "solo le mie impostazioni" on public.settings;
create policy "solo le mie impostazioni" on public.settings
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
