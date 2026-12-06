import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { decrypt } from '@/lib/whatsapp/encryption'
import { listWhatsAppConfigs } from '@/lib/whatsapp/config-lookup'
import { getPhoneNumberHealth } from '@/lib/whatsapp/meta-api'
import {
  parseMessagingLimit,
  parseQualityRating,
  type PhoneHealth,
} from '@/lib/whatsapp/phone-health'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

const CACHE_HEADERS = { 'Cache-Control': 'private, max-age=300' }

function reply(body: PhoneHealth) {
  return NextResponse.json(body, { headers: CACHE_HEADERS })
}

const EMPTY: Omit<PhoneHealth, 'state'> = {
  displayPhoneNumber: null,
  quality: 'UNKNOWN',
  limit: null,
}

export async function GET(request?: Request) {
  try {
    const { supabase, accountId, userId } = await getCurrentAccount()

    const limit = checkRateLimit(`whatsapp-health:${userId}`, RATE_LIMITS.whatsappHealth)
    if (!limit.success) return rateLimitResponse(limit)

    const requestedId = request ? new URL(request.url).searchParams.get('id') : null
    const { configs } = await listWhatsAppConfigs<{
      id: string
      phone_number_id: string
      access_token: string
      status: string
      is_default?: boolean
      created_at?: string
    }>(supabase, accountId, 'id, phone_number_id, access_token, status, is_default, created_at')

    const totalCount = configs.length
    const connectedCount = configs.filter((c) => c.status === 'connected').length

    const config = requestedId
      ? configs.find((c) => c.id === requestedId) ?? null
      : (configs[0]?.status === 'connected'
          ? configs[0]
          : configs.find((c) => c.status === 'connected') ?? configs[0] ?? null)

    if (!config || config.status !== 'connected' || !config.phone_number_id) {
      return reply({
        state: 'disconnected',
        ...EMPTY,
        connectedCount,
        totalCount,
      })
    }

    try {
      const info = await getPhoneNumberHealth({
        phoneNumberId: config.phone_number_id,
        accessToken: decrypt(config.access_token),
      })
      return reply({
        state: 'connected',
        displayPhoneNumber: info.display_phone_number ?? null,
        quality: parseQualityRating(info.quality_rating),
        limit: parseMessagingLimit(info.whatsapp_business_manager_messaging_limit),
        connectedCount,
        totalCount,
      })
    } catch (err) {
      console.error('[whatsapp/health] lookup failed:', err instanceof Error ? err.message : err)
      return reply({
        state: 'unavailable',
        ...EMPTY,
        connectedCount,
        totalCount,
      })
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}
