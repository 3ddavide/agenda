-- Migrazione: riassunto delle finanze da guardare sul telefono.
-- Contiene solo testo cifrato (AES-256): la password la conosci solo tu e non arriva mai a Supabase.
-- Una riga per utente; i singoli movimenti restano sul computer.
-- Da eseguire UNA volta su Supabase: SQL Editor → New query → incolla → Run.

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
