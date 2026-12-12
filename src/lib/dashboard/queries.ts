import { apiFetch } from '@/lib/api-client'
import type { ActivityItem } from './types'

export async function fetchDashboardActivity(
  limit = 20,
  wa?: string,
): Promise<ActivityItem[]> {
  const params = new URLSearchParams({ limit: String(limit) })
  if (wa && wa !== 'all') params.set('wa', wa)
  const data = await apiFetch<{ items?: ActivityItem[] } | ActivityItem[]>(
    `/api/dashboard/activity?${params.toString()}`,
    { cache: 'no-store' },
  )
  return Array.isArray(data) ? data : (data.items ?? [])
}

export async function loadActivity(
  limit = 20,
  wa?: string,
): Promise<ActivityItem[]> {
  return fetchDashboardActivity(limit, wa)
}
