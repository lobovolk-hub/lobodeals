import type { CampaignGroups } from './sales'

export function selectHomeCampaigns({ live, upcoming }: CampaignGroups): CampaignGroups {
  const seenIds = new Set<string>()
  const seenStores = new Set<string>()
  const selected = new Set<string>()

  for (const { campaign, store } of live) {
    if (selected.size === 4) break
    if (seenIds.has(campaign.id)) continue
    seenIds.add(campaign.id)
    if (seenStores.has(store.slug)) continue
    seenStores.add(store.slug)
    selected.add(campaign.id)
  }

  for (const { campaign } of live) {
    if (selected.size === 4) break
    selected.add(campaign.id)
  }

  return {
    live: live.filter(({ campaign }) => selected.delete(campaign.id)),
    upcoming: upcoming.slice(0, 3),
  }
}

