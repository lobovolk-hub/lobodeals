-- 17 Dec 2026 — Johan's decision (step 2, SEO): store sale calendars and
-- recurring-sale pages show past editions. Read-only public history of the
-- active stores for the last 400 days. Official boundaries are returned as
-- stored; first_seen_at/last_confirmed_at are monitor observations and the
-- frontend labels them as such. GOG rows need verified publication.

create or replace function public.read_sales_public_history()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(c) order by c.first_seen_at, c.campaign_key), '[]'::jsonb) from (
    select campaign_key,store_slug,name,starts_on,starts_at,ends_on,ends_at,
      first_seen_at,last_confirmed_at,official_url
    from public.sales_campaigns
    where market='US'
      and store_slug in ('playstation-store','nintendo-eshop','microsoft-store','steam',
        'epic-games-store','gog','ubisoft-store')
      and (store_slug <> 'gog' or gog_publication_eligible is true)
      and first_seen_at > now() - interval '400 days'
  ) c;
$$;

revoke all on function public.read_sales_public_history() from public, anon, authenticated;
grant execute on function public.read_sales_public_history() to anon, authenticated, service_role;

notify pgrst,'reload schema';
