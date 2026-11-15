-- GOG destination eligibility, independent of commercial state and absence.
-- NULL is the existing-row bootstrap: no backfill and no age-based suppression.
alter table public.sales_campaigns
  add column gog_publication_eligible boolean,
  add column gog_publication_checked_at timestamptz,
  add column gog_publication_evidence jsonb,
  add constraint sales_campaigns_gog_publication_scope check (
    store_slug = 'gog' or (gog_publication_eligible is null and
      gog_publication_checked_at is null and gog_publication_evidence is null)
  ),
  add constraint sales_campaigns_gog_publication_observation check (
    (gog_publication_checked_at is null and gog_publication_evidence is null and gog_publication_eligible is null)
    or (gog_publication_checked_at is not null and isfinite(gog_publication_checked_at)
      and gog_publication_evidence is not null and jsonb_typeof(gog_publication_evidence) = 'object')
  );

create function public.finalize_gog_publication_scan(
  p_store_slug text, p_generation text, p_base_pointer text, p_campaigns jsonb,
  p_end_keys text[], p_checks jsonb, p_confirmed_at timestamptz
)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare result jsonb; item jsonb; hidden integer;
begin
  if p_store_slug is distinct from 'gog' or jsonb_typeof(p_checks) is distinct from 'array' then
    raise exception 'Invalid GOG publication scope';
  end if;
  -- Existing generation lock, conflict fencing and upserts run in this SAME
  -- transaction. Any validation failure below rolls back rows and pointer.
  result := public.finalize_sales_visibility_scan('gog',p_generation,p_base_pointer,
    p_campaigns,p_end_keys,array[]::text[],p_confirmed_at);
  if result->>'status' <> 'published' then return result; end if;

  if (select count(*) <> count(distinct c->>'sourceUid') from jsonb_array_elements(p_checks) c) then
    raise exception 'Duplicate GOG verification identity';
  end if;
  for item in select value from jsonb_array_elements(p_checks) loop
    if (jsonb_typeof(item) = 'object' and length(item->>'sourceUid') > 0 and
        item->>'action' in ('publish','suspend','preserve') and
        item->>'discovery' in ('tab','home','news','not-observed','unavailable') and
        item->>'officialUrl' ~ '^https://(www\.)?gog\.com/[^[:space:]]*$' and
        (jsonb_typeof(item->'finalUrl') = 'null' or
          (jsonb_typeof(item->'finalUrl') = 'string' and item->>'finalUrl' ~ '^https://[^[:space:]@]+$')) and
        ((item->>'action' = 'publish' and item->>'reason' = 'verified' and
           item->>'discovery' in ('tab','home','news') and jsonb_typeof(item->'finalUrl') = 'string') or
         (item->>'action' = 'suspend' and item->>'reason' in ('us-soft-404','identity-mismatch','official-end') and
           item->>'discovery' <> 'unavailable' and jsonb_typeof(item->'finalUrl') = 'string') or
         (item->>'action' = 'preserve' and item->>'reason' in ('source-unavailable','destination-unverified','partial-absence')))) is not true then
      raise exception 'Invalid GOG verification evidence';
    end if;
    if not exists (select 1 from public.sales_campaigns c where c.store_slug='gog'
        and c.source_uid=item->>'sourceUid' and c.official_url=item->>'officialUrl') then
      raise exception 'Unknown or incompatible GOG verification target';
    end if;
    if item->>'action'='publish' and not exists (
      select 1 from jsonb_array_elements(p_campaigns) c where c->>'source_uid'=item->>'sourceUid'
        and c->>'official_url'=item->>'officialUrl'
    ) then raise exception 'GOG recovery requires a positively admitted campaign'; end if;
  end loop;
  -- Every upsert (including new identities) requires a positive destination
  -- decision. No speculative insertion with NULL bootstrap visibility.
  if exists (select 1 from jsonb_array_elements(p_campaigns) c where not exists (
      select 1 from jsonb_array_elements(p_checks) v where v->>'sourceUid'=c->>'source_uid'
        and v->>'officialUrl'=c->>'official_url' and v->>'action'='publish'
  )) then raise exception 'GOG campaign lacks positive verification'; end if;

  select count(*) into hidden from public.sales_campaigns c join jsonb_array_elements(p_checks) v
    on c.store_slug='gog' and c.source_uid=v->>'sourceUid'
    where v->>'action'='suspend' and c.gog_publication_eligible is distinct from false;
  update public.sales_campaigns c set
    gog_publication_eligible = case v->>'action' when 'publish' then true when 'suspend' then false
      else c.gog_publication_eligible end,
    gog_publication_checked_at = p_confirmed_at,
    gog_publication_evidence = v
    from jsonb_array_elements(p_checks) v
    where c.store_slug='gog' and c.source_uid=v->>'sourceUid';
  return result || jsonb_build_object('hidden',hidden);
end;
$$;

revoke all on function public.finalize_gog_publication_scan(text,text,text,jsonb,text[],jsonb,timestamptz)
  from public,anon,authenticated;
grant execute on function public.finalize_gog_publication_scan(text,text,text,jsonb,text[],jsonb,timestamptz)
  to service_role;

alter policy sales_campaigns_public_read on public.sales_campaigns using (
  market='US' and state in ('live','upcoming') and absence_started_at is null and operational_closed_at is null
  and (store_slug <> 'gog' or gog_publication_eligible is distinct from false)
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
      ) c
    )
  ) from public.sales_source_health h where h.store_slug='epic-games-store';
$$;

comment on column public.sales_campaigns.gog_publication_eligible is
  'GOG destination eligibility only. NULL preserves existing bootstrap visibility; false is NOT commercial END.';
comment on column public.sales_campaigns.gog_publication_checked_at is
  'Last committed GOG destination observation, including inconclusive checks. Not a campaign boundary or last confirmation.';
notify pgrst,'reload schema';
