-- Migrazione: permessi di lettura/scrittura per le tabelle dell'agenda.
-- Senza questi permessi l'app non poteva leggere né salvare abitudini, attività e obiettivi:
-- ogni dispositivo teneva i dati solo nella propria memoria (niente dialogo computer ↔ iPhone).
-- Da eseguire UNA volta su Supabase: SQL Editor → New query → incolla → Run.
-- La sicurezza resta quella di prima: le regole RLS fanno vedere a ciascuno solo le proprie righe.

grant select, insert, update, delete on public.days  to authenticated;
grant select, insert, update, delete on public.tasks to authenticated;
grant select, insert, update, delete on public.goals to authenticated;
