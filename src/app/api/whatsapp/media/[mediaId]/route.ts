import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getMediaUrl, downloadMedia } from '@/lib/whatsapp/meta-api'
import { decrypt } from '@/lib/whatsapp/encryption'
import { listWhatsAppConfigs } from '@/lib/whatsapp/config-lookup'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'
import { mediaProxyHeaders } from '@/lib/media/proxy-response-headers'

const t = getT('Api')

export async function GET(
  request: Request,
  { params }: { params: Promise<{ mediaId: string }> }
) {
  try {
    const { mediaId } = await params

    if (!mediaId) {
      return NextResponse.json(
        { error: t('media.idRequired') },
        { status: 400 }
      )
    }

    const supabase = await createClient()

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json(
        { error: t('common.unauthorized') },
        { status: 401 }
      )
    }

    const limit = checkRateLimit(`whatsapp-media:${user.id}`, RATE_LIMITS.whatsappMedia)
    if (!limit.success) return rateLimitResponse(limit)

    // Resolve the caller's account_id — whatsapp_config is one-per-
    // account post-multi-user, so a teammate fetching media for a
    // conversation in the shared inbox needs the account's config,
    // not their personal (non-existent) row.
    const { data: profile } = await supabase
      .from('profiles')
      .select('account_id')
      .eq('user_id', user.id)
      .maybeSingle()
    const accountId = profile?.account_id as string | undefined
    if (!accountId) {
      return NextResponse.json(
        { error: t('common.profileNotLinked') },
        { status: 403 },
      )
    }

    const requestedConfigId = new URL(request.url).searchParams.get('config_id')

    const { configs, error: configError } = await listWhatsAppConfigs<{
      id?: string
      phone_number_id: string
      access_token: string
      is_default?: boolean
      created_at?: string
    }>(supabase, accountId)

    if (configError || configs.length === 0) {
      return NextResponse.json(
        { error: t('common.whatsappNotConfigured') },
        { status: 400 }
      )
    }

    // Order candidate configs: explicit ?config_id= first, else matching message's
    // conversation channel if multiple configs exist, then workspace default + rest.
    let preferredConfigId = requestedConfigId
    if (!preferredConfigId && configs.length > 1) {
      const { data: msgRows } = await supabase
        .from('messages')
        .select('conversation:conversations!inner(account_id, whatsapp_config_id)')
        .eq('media_url', `/api/whatsapp/media/${mediaId}`)
        .eq('conversation.account_id', accountId)
        .limit(1)
      const firstMsg = Array.isArray(msgRows) ? msgRows[0] : null
      const conv = firstMsg?.conversation
        ? Array.isArray(firstMsg.conversation)
          ? firstMsg.conversation[0]
          : firstMsg.conversation
        : null
      preferredConfigId =
        (conv as { whatsapp_config_id?: string | null } | null)?.whatsapp_config_id ?? null
    }

    const candidates = preferredConfigId
      ? [
          ...configs.filter((c) => c.id === preferredConfigId),
          ...configs.filter((c) => c.id !== preferredConfigId),
        ]
      : configs

    let lastError: unknown = null
    for (const candidate of candidates) {
      try {
        const accessToken = decrypt(candidate.access_token)
        const mediaInfo = await getMediaUrl({ mediaId, accessToken })
        const { buffer, contentType } = await downloadMedia({
          downloadUrl: mediaInfo.url,
          accessToken,
        })

        return new Response(new Uint8Array(buffer), {
          status: 200,
          headers: mediaProxyHeaders(mediaId, contentType || mediaInfo.mimeType),
        })
      } catch (err) {
        lastError = err
      }
    }

    throw lastError ?? new Error(t('media.fetchFailed'))
  } catch (error) {
    console.error('Error in WhatsApp media GET:', error)
    return NextResponse.json(
      { error: t('media.fetchFailed') },
      { status: 500 }
    )
  }
}
