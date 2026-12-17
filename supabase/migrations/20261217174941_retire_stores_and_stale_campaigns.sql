-- 17 Dec 2026 — Johan's decision:
-- 1. Retire EA app, Battle.net and Rockstar Store: they produced 0, 2 and 0
--    campaigns between 26 Aug and 17 Dec 2026. Their rows stay stored; they
--    are no longer dispatched nor published.
-- 2. A campaign without an official end boundary is published only while the
--    monitor keeps confirming it (last 24 h = six 4-hour cycles). Before this,
--    undated campaigns stayed "Live" for months after leaving the store.

alter policy sales_campaigns_public_read on public.sales_campaigns using (
  market='US' and state in ('live','upcoming') and absence_started_at is null and operational_closed_at is null
  and (store_slug <> 'gog' or gog_publication_eligible is distinct from false)
  and store_slug not in ('ea-app','battle-net','rockstar-store')
  and (ends_at is not null or ends_on is not null or last_confirmed_at > now() - interval '24 hours')
);

create or replace function public.read_sales_public_snapshot()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'epic_public_scan_generation',h.epic_public_scan_generation::text,
    'campaigns',(
      select coalesce(jsonb_agg(to_jsonb(c) order by c.campaign_key),'[]'::jsonb) from (
        select campaign_key,store_slug,source_uid,source_url,name,market,state,lifecycle_basis,
          starts_on,starts_at,ends_on,ends_at,official_url,artwork_url,epic_public_scan_generation::text,
          gog_publication_eligible
        from public.sales_campaigns where market='US' and state in ('live','upcoming')
          and absence_started_at is null and operational_closed_at is null
          and (store_slug <> 'gog' or gog_publication_eligible is distinct from false)
          and store_slug not in ('ea-app','battle-net','rockstar-store')
          and (ends_at is not null or ends_on is not null or last_confirmed_at > now() - interval '24 hours')
      ) c
    )
  ) from public.sales_source_health h where h.store_slug='epic-games-store';
$$;

-- Alter the existing job in place: never create another scheduler.
do $migration$
declare existing_job bigint; existing_command text;
begin
  select jobid,command into strict existing_job,existing_command from cron.job
    where jobname='campaign-monitoring-every-4-hours' and active and schedule='0 */4 * * *';
  if position('''ea-app''' in existing_command) = 0 or position('dispatched <> 10' in existing_command) = 0 then
    raise exception 'Scheduler baseline changed; inspect before altering';
  end if;
  perform cron.alter_job(existing_job, command := $dispatch$
do $cycle$
declare
  cycle_id text := to_char(date_bin(interval '4 hours', statement_timestamp(),
    timestamptz '2000-01-01 00:00:00+00') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  store_slug text; request_id bigint; token text; dispatched integer := 0;
begin
  select decrypted_secret into strict token from vault.decrypted_secrets where name='campaign_monitor_token';
  if token is null or length(token)=0 then raise exception 'Monitor token unavailable'; end if;
  foreach store_slug in array array[
    'playstation-store','nintendo-eshop','microsoft-store','steam','epic-games-store',
    'gog','ubisoft-store'
  ] loop
    request_id := net.http_post(
      url := 'https://vlxkoprpobfevxefizwr.supabase.co/functions/v1/campaign-monitoring',
      params := jsonb_build_object('cycle_id',cycle_id,'store',store_slug),
      headers := jsonb_build_object('Content-Type','application/json','x-campaign-monitor-token',token),
      body := jsonb_build_object('mode','persist','stores',jsonb_build_array(store_slug),'cycleId',cycle_id),
      timeout_milliseconds := 120000
    );
    dispatched := dispatched + 1;
    raise log '%', jsonb_build_object('event','campaign-monitoring.dispatch-enqueued',
      'cycleId',cycle_id,'storeSlug',store_slug,'requestId',request_id::text);
  end loop;
  if dispatched <> 7 then raise exception 'Incomplete dispatch'; end if;
  raise log '%', jsonb_build_object('event','campaign-monitoring.dispatch-prepared',
    'cycleId',cycle_id,'requests',dispatched);
end;
$cycle$;
$dispatch$);
end;
$migration$;

notify pgrst,'reload schema';
