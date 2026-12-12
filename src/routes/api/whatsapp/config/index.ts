import { and, eq, ne } from 'drizzle-orm';
import { createFileRoute } from '@tanstack/react-router';
import {
  profiles,
  whatsappConfig,
  whatsappNumberMembers,
  whatsappNumberSettings,
} from '@/db/schema';
import {
  detachNumberFromRunsOn,
  ensureNumberSettings,
} from '@/db/services/number-settings';
import { allowedConfigIds, loadNumberAccess } from '@/lib/auth/number-access';
import { inArray, sql } from 'drizzle-orm';
import { setDefaultWhatsappConfig } from '@/db/services/whatsapp';
import { DbServiceError } from '@/db/services/errors';
import { isUuid } from '@/lib/api/v1/pagination';
import {
  ForbiddenError,
  UnauthorizedError,
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account';
import { getEnvValue } from '@/lib/env';
import { getT } from '@/lib/i18n/translate';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { runInBackground } from '@/lib/runtime-context';
import {
  listWhatsAppConfigs,
  resolveWhatsAppConfig,
} from '@/lib/whatsapp/config-lookup';
import { decrypt, encrypt } from '@/lib/whatsapp/encryption';
import {
  getSubscribedApps,
  listWabaPhoneNumbers,
  registerPhoneNumber,
  subscribeWabaToApp,
  verifyPhoneNumber,
} from '@/lib/whatsapp/meta-api';
import {
  explainMetaError,
  metaErrorPayload,
  type MetaConnectStep,
  type MetaErrorContext,
} from '@/lib/whatsapp/meta-error-explain';
import { resolveVerifyTokenForSave } from '@/lib/whatsapp/verify-token';
import {
  appSubscriptionState,
  describeWabaPhoneMismatch,
  isNumericMetaId,
  phoneNumberBelongsToWaba,
} from '@/lib/whatsapp/waba-pairing';

const t = getT('Api');

function metaFailure(
  err: unknown,
  step: MetaConnectStep,
  ctx: MetaErrorContext,
) {
  const explained = explainMetaError(err, step, ctx);
  console.error(
    `[whatsapp/config] Meta ${step} failed:`,
    explained.metaMessage,
    {
      code: explained.code,
      subcode: explained.subcode,
      fbtrace_id: explained.fbtraceId,
    },
  );
  return Response.json(
    { error: explained.summary, meta: metaErrorPayload(explained) },
    { status: explained.httpStatus },
  );
}

export const Route = createFileRoute('/api/whatsapp/config/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          let ctx;
          try {
            ctx = await getCurrentAccount(request);
          } catch (err) {
            if (err instanceof ForbiddenError) {
              return Response.json(
                {
                  connected: false,
                  reason: 'no_account',
                  message: t('common.profileNotLinked'),
                },
                { status: 200 },
              );
            }
            if (err instanceof UnauthorizedError) {
              return toErrorResponse(err);
            }
            throw err;
          }

          const url = new URL(request.url);
          const listOnly = url.searchParams.get('list') === '1';
          const requestedId = url.searchParams.get('id');

          const access = await loadNumberAccess(ctx);

          if (listOnly) {
            const { configs: allConfigs, error: listErr } =
              await listWhatsAppConfigs(ctx.db, ctx.accountId);
            if (listErr) {
              return Response.json(
                { error: t('whatsappConfig.fetchFailed') },
                { status: 500 },
              );
            }
            // Members only see the numbers they have access to, and never
            // the Meta identifiers / verify-token flag.
            const configs = allConfigs.filter(
              (c) => c.id && access.roles.has(c.id),
            );
            const ids = configs.map((c) => c.id as string);
            const settingsRows = ids.length
              ? await ctx.db
                  .select()
                  .from(whatsappNumberSettings)
                  .where(inArray(whatsappNumberSettings.whatsappConfigId, ids))
              : [];
            const settingsById = new Map(
              settingsRows.map((r) => [r.whatsappConfigId, r]),
            );
            const grantCounts = ids.length
              ? await ctx.db
                  .select({
                    id: whatsappNumberMembers.whatsappConfigId,
                    n: sql<number>`count(*)::int`,
                  })
                  .from(whatsappNumberMembers)
                  .where(inArray(whatsappNumberMembers.whatsappConfigId, ids))
                  .groupBy(whatsappNumberMembers.whatsappConfigId)
              : [];
            const grantById = new Map(grantCounts.map((r) => [r.id, r.n]));
            const [adminCountRow] = await ctx.db
              .select({ n: sql<number>`count(*)::int` })
              .from(profiles)
              .where(
                and(
                  eq(profiles.accountId, ctx.accountId),
                  inArray(profiles.accountRole, ['owner', 'admin']),
                ),
              );
            const adminCount = adminCountRow?.n ?? 0;
            return Response.json({
              configs: configs.map((c) => ({
                color: settingsById.get(c.id as string)?.color ?? 'violet',
                avatar_url: settingsById.get(c.id as string)?.avatarUrl ?? null,
                member_count:
                  adminCount + (grantById.get(c.id as string) ?? 0),
                my_role: access.roles.get(c.id as string) ?? null,
                id: c.id,
                account_id: c.account_id,
                user_id: c.user_id,
                label: c.label ?? null,
                display_phone_number: c.display_phone_number ?? null,
                verified_name: c.verified_name ?? null,
                is_default: Boolean(c.is_default),
                phone_number_id: access.isAdmin ? c.phone_number_id : '',
                waba_id: c.waba_id ?? null,
                status: c.status,
                connected_at: c.connected_at ?? null,
                registered_at: c.registered_at ?? null,
                subscribed_apps_at: c.subscribed_apps_at ?? null,
                last_registration_error: c.last_registration_error ?? null,
                mirror_inbound_media: c.mirror_inbound_media !== false,
                language_picker_enabled: c.language_picker_enabled === true,
                has_verify_token: access.isAdmin ? Boolean(c.verify_token) : false,
                created_at: c.created_at ?? null,
                updated_at: c.updated_at ?? null,
              })),
            });
          }

          // Live connection diagnostics expose credentials-level detail, so
          // non-admins need "manager" on the number they ask about.
          let effectiveId = requestedId;
          if (!access.isAdmin) {
            const managed = allowedConfigIds(access, 'manager');
            if (effectiveId) {
              if (!managed.includes(effectiveId)) {
                throw new ForbiddenError();
              }
            } else {
              effectiveId = managed[0] ?? null;
              if (!effectiveId) throw new ForbiddenError();
            }
          }

          const {
            config,
            configs,
            error: configError,
          } = await resolveWhatsAppConfig(ctx.db, ctx.accountId, {
            configId: effectiveId,
            strict: Boolean(effectiveId),
          });

          const accountsCount = configs.length;
          const connectedCount = configs.filter(
            (c) => c.status === 'connected',
          ).length;

          if (configError) {
            console.error('Error fetching whatsapp_config:', configError);
            return Response.json(
              {
                connected: false,
                reason: 'db_error',
                message: t('whatsappConfig.fetchFailed'),
              },
              { status: 200 },
            );
          }

          if (!config) {
            return Response.json(
              {
                connected: false,
                reason: 'no_config',
                message: t('whatsappConfig.noConfig'),
                accounts_count: accountsCount,
                connected_count: connectedCount,
              },
              { status: 200 },
            );
          }

          let accessToken: string;
          try {
            accessToken = decrypt(config.access_token);
          } catch (err) {
            console.error('[whatsapp/config GET] Token decryption failed:', err);
            return Response.json(
              {
                connected: false,
                reason: 'token_corrupted',
                needs_reset: true,
                message: t('whatsappConfig.tokenCorrupted'),
              },
              { status: 200 },
            );
          }

          let phoneInfo;
          try {
            phoneInfo = await verifyPhoneNumber({
              phoneNumberId: config.phone_number_id,
              accessToken,
            });
          } catch (err) {
            const explained = explainMetaError(err, 'verify_number', {
              phoneNumberId: config.phone_number_id,
              wabaId: config.waba_id,
            });
            console.error(
              '[whatsapp/config GET] Meta API verification failed:',
              explained.metaMessage,
            );
            return Response.json(
              {
                connected: false,
                reason: 'meta_api_error',
                message: explained.summary,
                meta: metaErrorPayload(explained),
              },
              { status: 200 },
            );
          }

          let wabaSubscription: {
            checked: boolean;
            subscribed: boolean | null;
            app_id_match: boolean | null;
            error?: string;
          } = { checked: false, subscribed: null, app_id_match: null };
          if (config.waba_id) {
            try {
              const subs = await getSubscribedApps({
                wabaId: config.waba_id,
                accessToken,
              });
              const state = appSubscriptionState(
                subs,
                getEnvValue('META_APP_ID'),
              );
              wabaSubscription = {
                checked: true,
                subscribed: state.subscribed,
                app_id_match: state.appIdMatch,
              };
            } catch (err) {
              const explained = explainMetaError(err, 'subscribed_apps', {
                wabaId: config.waba_id,
              });
              wabaSubscription = {
                checked: true,
                subscribed: null,
                app_id_match: null,
                error: explained.summary,
              };
            }
          }

          if (
            config.id &&
            phoneInfo &&
            (!config.display_phone_number || !config.verified_name)
          ) {
            const cfgId = config.id;
            const nextDisplay =
              config.display_phone_number ??
              phoneInfo.display_phone_number ??
              null;
            const nextVerified =
              config.verified_name ?? phoneInfo.verified_name ?? null;
            runInBackground(async () => {
              try {
                await ctx.db
                  .update(whatsappConfig)
                  .set({
                    displayPhoneNumber: nextDisplay,
                    verifiedName: nextVerified,
                  })
                  .where(
                    and(
                      eq(whatsappConfig.id, cfgId),
                      eq(whatsappConfig.accountId, ctx.accountId),
                    ),
                  );
              } catch (err) {
                console.warn(
                  '[whatsapp/config GET] metadata backfill failed:',
                  err instanceof Error ? err.message : err,
                );
              }
            });
          }

          return Response.json({
            id: config.id,
            connected: true,
            phone_info: phoneInfo,
            waba_subscription: wabaSubscription,
            accounts_count: accountsCount,
            connected_count: connectedCount,
          });
        } catch (error) {
          if (
            error instanceof UnauthorizedError ||
            error instanceof ForbiddenError
          ) {
            return toErrorResponse(error);
          }
          console.error('Error in WhatsApp config GET:', error);
          return Response.json(
            {
              connected: false,
              reason: 'unknown',
              message: t('common.internalServerError'),
            },
            { status: 500 },
          );
        }
      },

      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, 'admin');

          const limit = checkRateLimit(
            `whatsapp-admin:${ctx.userId}`,
            RATE_LIMITS.whatsappAdmin,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return Response.json(
              { error: t('common.invalidJson') },
              { status: 400 },
            );
          }

          const requestedConfigId = body.id;
          const createNew = body.create_new;
          const label = body.label;
          const isDefault = body.is_default;
          const phone_number_id =
            typeof body.phone_number_id === 'string'
              ? body.phone_number_id
              : '';
          const waba_id =
            typeof body.waba_id === 'string'
              ? body.waba_id
              : body.waba_id === null || body.waba_id === undefined
                ? null
                : String(body.waba_id);
          const access_token =
            typeof body.access_token === 'string' ? body.access_token : '';
          const verify_token =
            typeof body.verify_token === 'string' ? body.verify_token : undefined;
          const pin = body.pin;

          if (
            requestedConfigId !== undefined &&
            requestedConfigId !== null &&
            (typeof requestedConfigId !== 'string' ||
              !requestedConfigId.trim() ||
              !isUuid(requestedConfigId.trim()))
          ) {
            return Response.json(
              { error: t('whatsappConfig.configNotFound') },
              { status: 400 },
            );
          }

          if (!access_token || !phone_number_id) {
            return Response.json(
              { error: t('whatsappConfig.credentialsRequired') },
              { status: 400 },
            );
          }

          if (!isNumericMetaId(phone_number_id)) {
            return Response.json(
              {
                error: t('whatsappConfig.phoneIdDigits'),
                field: 'phone_number_id',
              },
              { status: 400 },
            );
          }
          if (
            waba_id !== undefined &&
            waba_id !== null &&
            waba_id !== '' &&
            !isNumericMetaId(waba_id)
          ) {
            return Response.json(
              {
                error: t('whatsappConfig.wabaIdDigits'),
                field: 'waba_id',
              },
              { status: 400 },
            );
          }
          const metaCtx: MetaErrorContext = {
            phoneNumberId: phone_number_id,
            wabaId: waba_id || null,
          };

          if (pin !== undefined && pin !== null && pin !== '') {
            if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) {
              return Response.json(
                { error: t('whatsappConfig.pinDigits') },
                { status: 400 },
              );
            }
          }

          const { configs: workspaceConfigs } = await listWhatsAppConfigs(
            ctx.db,
            ctx.accountId,
          );

          let existing: (typeof workspaceConfigs)[number] | null = null;
          if (typeof requestedConfigId === 'string' && requestedConfigId.trim()) {
            existing =
              workspaceConfigs.find((c) => c.id === requestedConfigId.trim()) ??
              null;
            if (!existing) {
              return Response.json(
                { error: t('whatsappConfig.configNotFound') },
                { status: 404 },
              );
            }
          } else if (createNew !== true) {
            existing =
              workspaceConfigs.find(
                (c) => c.phone_number_id === phone_number_id,
              ) ?? (workspaceConfigs.length === 1 ? workspaceConfigs[0] : null);
          }

          if (
            workspaceConfigs.some(
              (c) =>
                c.phone_number_id === phone_number_id && c.id !== existing?.id,
            )
          ) {
            return Response.json(
              { error: t('whatsappConfig.numberAlreadyAdded') },
              { status: 409 },
            );
          }

          // Global conflict check across accounts without leaking owning account details.
          const [claimed] = await ctx.db
            .select({ id: whatsappConfig.id })
            .from(whatsappConfig)
            .where(
              and(
                eq(whatsappConfig.phoneNumberId, phone_number_id),
                ne(whatsappConfig.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (claimed) {
            return Response.json(
              { error: t('whatsappConfig.numberLinkedElsewhere') },
              { status: 409 },
            );
          }

          let phoneInfo;
          try {
            phoneInfo = await verifyPhoneNumber({
              phoneNumberId: phone_number_id,
              accessToken: access_token,
            });
          } catch (err) {
            return metaFailure(err, 'verify_number', metaCtx);
          }

          if (waba_id) {
            let wabaNumbers;
            try {
              wabaNumbers = await listWabaPhoneNumbers({
                wabaId: waba_id,
                accessToken: access_token,
              });
            } catch (err) {
              return metaFailure(err, 'waba_phone_numbers', metaCtx);
            }
            if (!phoneNumberBelongsToWaba(wabaNumbers, phone_number_id)) {
              return Response.json(
                {
                  error: describeWabaPhoneMismatch(
                    wabaNumbers,
                    phone_number_id,
                    waba_id,
                  ),
                  field: 'waba_id',
                  meta: {
                    code: null,
                    subcode: null,
                    fbtrace_id: null,
                    step: 'waba_phone_numbers',
                    field: 'waba_id',
                    message: 'phone_number_id is not listed under waba_id',
                  },
                },
                { status: 400 },
              );
            }
          }

          let encryptedAccessToken: string;
          let encryptedVerifyToken: string | null;
          try {
            encryptedAccessToken = encrypt(access_token);
            encryptedVerifyToken = resolveVerifyTokenForSave(
              verify_token,
              existing?.verify_token ?? null,
            );
          } catch (err) {
            const message =
              err instanceof Error ? err.message : 'Unknown encryption error';
            console.error('Encryption failed:', message);
            return Response.json(
              { error: t('whatsappConfig.encryptFailed') },
              { status: 500 },
            );
          }

          const sameNumber =
            existing?.phone_number_id === phone_number_id &&
            existing?.registered_at != null;

          let registeredAt: Date | null =
            sameNumber && existing?.registered_at
              ? new Date(existing.registered_at)
              : null;
          let registrationError: string | null = null;
          let registrationMeta: ReturnType<typeof metaErrorPayload> | null =
            null;
          let registrationSkipped = false;

          const needsRegistration =
            !sameNumber || (typeof pin === 'string' && pin.length > 0);
          if (needsRegistration) {
            if (!pin) {
              registrationSkipped = true;
            } else {
              try {
                await registerPhoneNumber({
                  phoneNumberId: phone_number_id,
                  accessToken: access_token,
                  pin,
                });
                registeredAt = new Date();
              } catch (err) {
                const explained = explainMetaError(err, 'register', metaCtx);
                registrationError = explained.summary;
                registrationMeta = metaErrorPayload(explained);
                console.error(
                  'Phone number /register failed:',
                  explained.metaMessage,
                  registrationMeta,
                );
              }
            }
          }

          let subscribedAppsAt: Date | null = null;
          if (waba_id) {
            try {
              await subscribeWabaToApp({
                wabaId: waba_id,
                accessToken: access_token,
              });
              subscribedAppsAt = new Date();
            } catch (err) {
              return metaFailure(err, 'subscribe_waba', metaCtx);
            }
          }

          const normalizedLabel =
            label !== undefined
              ? typeof label === 'string' && label.trim()
                ? label.trim().slice(0, 80)
                : null
              : undefined;

          const now = new Date();
          const baseRow = {
            phoneNumberId: phone_number_id,
            wabaId: waba_id || null,
            displayPhoneNumber: phoneInfo?.display_phone_number ?? null,
            verifiedName: phoneInfo?.verified_name ?? null,
            ...(normalizedLabel !== undefined ? { label: normalizedLabel } : {}),
            accessToken: encryptedAccessToken,
            verifyToken: encryptedVerifyToken,
            status: registrationError ? 'disconnected' : 'connected',
            connectedAt: registrationError ? null : now,
            registeredAt: registrationError ? null : registeredAt,
            subscribedAppsAt,
            lastRegistrationError: registrationError,
            updatedAt: now,
          };

          let savedConfigId: string | null = existing?.id ?? null;

          if (existing) {
            await ctx.db
              .update(whatsappConfig)
              .set(baseRow)
              .where(
                and(
                  eq(whatsappConfig.id, existing.id),
                  eq(whatsappConfig.accountId, ctx.accountId),
                ),
              );

            if (isDefault === true && !existing.is_default) {
              await setDefaultWhatsappConfig(ctx.db, ctx.accountId, existing.id);
            }
          } else {
            const [inserted] = await ctx.db
              .insert(whatsappConfig)
              .values({
                accountId: ctx.accountId,
                userId: ctx.userId,
                isDefault: workspaceConfigs.length === 0,
                ...baseRow,
              })
              .returning({ id: whatsappConfig.id });

            savedConfigId = inserted?.id ?? null;
            if (savedConfigId) {
              await ensureNumberSettings(ctx.db, ctx.accountId, savedConfigId);
            }
            if (
              isDefault === true &&
              workspaceConfigs.length > 0 &&
              savedConfigId
            ) {
              await setDefaultWhatsappConfig(
                ctx.db,
                ctx.accountId,
                savedConfigId,
              );
            }
          }

          if (registrationError) {
            return Response.json({
              success: false,
              saved: true,
              config_id: savedConfigId,
              registered: false,
              registration_error: registrationError,
              error: registrationError,
              meta: registrationMeta,
              phone_info: phoneInfo,
            });
          }

          return Response.json({
            success: true,
            saved: true,
            config_id: savedConfigId,
            registered: registeredAt != null,
            registration_skipped: registrationSkipped,
            phone_info: phoneInfo,
          });
        } catch (error) {
          if (
            error instanceof UnauthorizedError ||
            error instanceof ForbiddenError
          ) {
            return toErrorResponse(error);
          }
          if (error instanceof DbServiceError) {
            return Response.json(
              { error: error.message },
              { status: error.status },
            );
          }
          console.error('Error in WhatsApp config POST:', error);
          return Response.json(
            { error: t('common.internalServerError') },
            { status: 500 },
          );
        }
      },

      PATCH: async ({ request }) => {
        try {
          const ctx = await requireRole(request, 'admin');

          const limit = checkRateLimit(
            `whatsapp-admin:${ctx.userId}`,
            RATE_LIMITS.whatsappAdmin,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          const id = typeof body?.id === 'string' ? body.id.trim() : '';
          if (!id || !isUuid(id)) {
            return Response.json(
              { error: t('whatsappConfig.configNotFound') },
              { status: 400 },
            );
          }

          const { config: existing } = await resolveWhatsAppConfig(
            ctx.db,
            ctx.accountId,
            { configId: id, strict: true },
          );
          if (!existing) {
            return Response.json(
              { error: t('whatsappConfig.configNotFound') },
              { status: 404 },
            );
          }

          if (body?.is_default === true) {
            await setDefaultWhatsappConfig(ctx.db, ctx.accountId, id);
          }

          const patch: Partial<typeof whatsappConfig.$inferInsert> = {};
          if (body && 'label' in body) {
            patch.label =
              typeof body.label === 'string' && body.label.trim()
                ? body.label.trim().slice(0, 80)
                : null;
          }
          if (typeof body?.mirror_inbound_media === 'boolean') {
            patch.mirrorInboundMedia = body.mirror_inbound_media;
          }
          if (typeof body?.language_picker_enabled === 'boolean') {
            patch.languagePickerEnabled = body.language_picker_enabled;
          }

          if (Object.keys(patch).length > 0) {
            patch.updatedAt = new Date();
            await ctx.db
              .update(whatsappConfig)
              .set(patch)
              .where(
                and(
                  eq(whatsappConfig.id, id),
                  eq(whatsappConfig.accountId, ctx.accountId),
                ),
              );
          }

          return Response.json({ success: true });
        } catch (error) {
          if (
            error instanceof UnauthorizedError ||
            error instanceof ForbiddenError
          ) {
            return toErrorResponse(error);
          }
          if (error instanceof DbServiceError) {
            return Response.json(
              { error: error.message },
              { status: error.status },
            );
          }
          console.error('Error in WhatsApp config PATCH:', error);
          return Response.json(
            { error: t('common.internalServerError') },
            { status: 500 },
          );
        }
      },

      DELETE: async ({ request }) => {
        try {
          const ctx = await requireRole(request, 'admin');

          const requestedId = new URL(request.url).searchParams.get('id');

          if (requestedId) {
            if (!isUuid(requestedId)) {
              return Response.json(
                { error: t('whatsappConfig.configNotFound') },
                { status: 404 },
              );
            }
            await detachNumberFromRunsOn(ctx.db, ctx.accountId, requestedId);
            await ctx.db
              .delete(whatsappConfig)
              .where(
                and(
                  eq(whatsappConfig.id, requestedId),
                  eq(whatsappConfig.accountId, ctx.accountId),
                ),
              );

            return Response.json({ success: true });
          }

          const { configs } = await listWhatsAppConfigs(ctx.db, ctx.accountId);
          if (configs.length > 1) {
            return Response.json(
              { error: t('whatsappConfig.idRequiredToDelete') },
              { status: 400 },
            );
          }

          for (const only of configs) {
            if (only.id) {
              await detachNumberFromRunsOn(ctx.db, ctx.accountId, only.id);
            }
          }
          await ctx.db
            .delete(whatsappConfig)
            .where(eq(whatsappConfig.accountId, ctx.accountId));

          return Response.json({ success: true });
        } catch (error) {
          if (
            error instanceof UnauthorizedError ||
            error instanceof ForbiddenError
          ) {
            return toErrorResponse(error);
          }
          console.error('Error in WhatsApp config DELETE:', error);
          return Response.json(
            { error: t('common.internalServerError') },
            { status: 500 },
          );
        }
      },
    },
  },
});
