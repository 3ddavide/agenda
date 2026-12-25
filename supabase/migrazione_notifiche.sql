-- Migrazione: notifiche dell'agenda (sera, acqua, scadenze, prima di un impegno).
-- Da eseguire DOPO aver aggiornato la Edge Function "promemoria": con la versione vecchia
-- arriverebbe una notifica ogni 5 minuti tra le 21 e le 22.
-- Supabase: SQL Editor -> New query -> incolla -> Run. Si puo' rieseguire senza problemi.
--
-- Al posto dei due orari fissi, la funzione viene chiamata ogni 5 minuti e decide da sola,
-- in base all'ora italiana, se c'e' qualcosa da inviare (cosi' l'ora legale si gestisce da sola).
-- Non cambia nessun dato dell'agenda.

select cron.unschedule(jobname) from cron.job
where jobname in ('promemoria-1930-utc', 'promemoria-2030-utc', 'promemoria-ogni-5-min', 'promemoria-pulizia-registro');

select cron.schedule('promemoria-ogni-5-min', '*/5 * * * *', $job$
  select net.http_post(
    url := 'https://kbjpwwixfbmvfhlckmcw.supabase.co/functions/v1/promemoria',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.promemoria_secret()),
    body := '{"mode":"cron"}'::jsonb,
    timeout_milliseconds := 20000
  );
$job$);

-- Il registro delle esecuzioni (solo tecnico) tiene gli ultimi 7 giorni, per non riempire il database.
select cron.schedule('promemoria-pulizia-registro', '17 3 * * *', $job$
  delete from cron.job_run_details where end_time < now() - interval '7 days';
$job$);

-- Controllo: deve mostrare 'promemoria-ogni-5-min' e 'promemoria-pulizia-registro'.
select jobname, schedule, active from cron.job where jobname like 'promemoria-%';
