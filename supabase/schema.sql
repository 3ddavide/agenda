-- Schema del database dell'agenda.
-- Incollalo in Supabase → SQL Editor → New query, e premi Run. Si esegue una volta sola.
-- Ogni riga appartiene a un utente (user_id) e le regole RLS fanno sì che
-- ognuno veda e modifichi solo i propri dati.

-- Un giorno: abitudini spuntate e 3 priorità
create table if not exists public.days (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null,
  h jsonb not null default '{}'::jsonb,        -- es. {"sveglia": true, "medit": false}
  top jsonb,                                   -- es. ["Ripasso cap. 4", "", ""]
  topd jsonb,                                  -- es. [true, false, false]
  fx jsonb,                                    -- impegni fissi cambiati solo quel giorno, es. {"train": {"skip": true}}
  updated_at timestamptz not null default now(),
  primary key (user_id, date)
);

-- Attività singole e scadenze
create table if not exists public.tasks (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null,
  date date,
  time text,                                   -- "HH:MM" oppure vuoto
  end_time text,                               -- fine della fascia oraria, "HH:MM" oppure vuoto
  end_date date check (end_date is null or end_date >= date),  -- ultimo giorno per gli impegni su più giorni
  area text not null default 'pers' check (area in ('uni','sport','lavoro','pers','eventi')),
  dl boolean not null default false,           -- true = scadenza (esame, consegna)
  done boolean not null default false,
  created_at timestamptz not null default now()
);

-- Obiettivi del mese
create table if not exists public.goals (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null,
  month text not null,                         -- "AAAA-MM"
  area text not null default 'pers' check (area in ('uni','sport','lavoro','pers','eventi')),
  done boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists tasks_user_date on public.tasks (user_id, date);
create index if not exists goals_user_month on public.goals (user_id, month);

alter table public.days  enable row level security;
alter table public.tasks enable row level security;
alter table public.goals enable row level security;

-- Permessi: questo tipo di progetto NON li dà da solo alle tabelle nuove. Senza, l'app non
-- legge né salva nulla (le regole qui sotto limitano comunque ognuno alle proprie righe).
grant select, insert, update, delete on table public.days, public.tasks, public.goals to authenticated;

drop policy if exists "solo i miei giorni" on public.days;
create policy "solo i miei giorni" on public.days
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "solo le mie attivita" on public.tasks;
create policy "solo le mie attivita" on public.tasks
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "solo i miei obiettivi" on public.goals;
create policy "solo i miei obiettivi" on public.goals
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Iscrizioni alle notifiche push (promemoria serale). L'invio e la programmazione
-- con pg_cron sono in supabase/migrazione_promemoria_cron.sql.
create table if not exists public.push_subs (
  endpoint text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
create index if not exists push_subs_user on public.push_subs (user_id);
alter table public.push_subs enable row level security;
grant select, insert, update, delete on table public.push_subs to authenticated;
grant select, delete on table public.push_subs to service_role;
grant select on table public.tasks, public.days to service_role;
drop policy if exists "solo le mie iscrizioni" on public.push_subs;
create policy "solo le mie iscrizioni" on public.push_subs
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Riassunto cifrato delle finanze per il telefono (una riga per utente)
create table if not exists public.fin_summary (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  data text not null,
  iv text not null,
  salt text not null,
  iter integer not null,
  updated_at timestamptz not null default now()
);
alter table public.fin_summary enable row level security;
revoke all on table public.fin_summary from anon;
grant select, insert, update, delete on table public.fin_summary to authenticated;
drop policy if exists "solo le mie finanze" on public.fin_summary;
create policy "solo le mie finanze" on public.fin_summary
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Orari, vacanze e serie che saltano le feste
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

-- Aggiorna updated_at quando cambi un giorno
create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists days_touch on public.days;
create trigger days_touch before update on public.days for each row execute function public.touch_updated_at();
