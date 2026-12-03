-- Migrazione: impegni su più giorni (viaggi, trasferte…).
-- Da eseguire UNA volta su Supabase: SQL Editor → New query → incolla → Run.
-- Aggiunge solo una colonna vuota: le attività già salvate restano di un giorno.

alter table public.tasks add column if not exists end_date date;   -- ultimo giorno, vuoto = un giorno solo

alter table public.tasks drop constraint if exists tasks_end_date_check;
alter table public.tasks add constraint tasks_end_date_check check (end_date is null or end_date >= date);
