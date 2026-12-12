import { and, count, eq, gt, isNull } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import {
  accountInvitations,
  customFields,
  messageTemplates,
  profiles,
  tags,
  whatsappConfig,
} from "@/db/schema";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { loadNumberAccess } from "@/lib/auth/number-access";
import { canManageMembers } from "@/lib/auth/roles";

export const Route = createFileRoute("/api/settings/overview")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const allowInvites = canManageMembers(ctx.role);

          const [
            membersRes,
            invitesRes,
            templatesTotalRes,
            templatesPendingRes,
            tagsRes,
            fieldsRes,
            allWhatsappRows,
          ] = await Promise.all([
            ctx.db
              .select({ value: count() })
              .from(profiles)
              .where(eq(profiles.accountId, ctx.accountId)),

            allowInvites
              ? ctx.db
                  .select({ value: count() })
                  .from(accountInvitations)
                  .where(
                    and(
                      eq(accountInvitations.accountId, ctx.accountId),
                      isNull(accountInvitations.acceptedAt),
                      gt(accountInvitations.expiresAt, new Date()),
                    ),
                  )
              : Promise.resolve(null),

            ctx.db
              .select({ value: count() })
              .from(messageTemplates)
              .where(eq(messageTemplates.accountId, ctx.accountId)),

            ctx.db
              .select({ value: count() })
              .from(messageTemplates)
              .where(
                and(
                  eq(messageTemplates.accountId, ctx.accountId),
                  eq(messageTemplates.status, "PENDING"),
                ),
              ),

            ctx.db
              .select({ value: count() })
              .from(tags)
              .where(eq(tags.accountId, ctx.accountId)),

            ctx.db
              .select({ value: count() })
              .from(customFields)
              .where(eq(customFields.accountId, ctx.accountId)),

            ctx.db
              .select({
                id: whatsappConfig.id,
                label: whatsappConfig.label,
                phone_number_id: whatsappConfig.phoneNumberId,
                display_phone_number: whatsappConfig.displayPhoneNumber,
                verified_name: whatsappConfig.verifiedName,
                status: whatsappConfig.status,
                is_default: whatsappConfig.isDefault,
              })
              .from(whatsappConfig)
              .where(eq(whatsappConfig.accountId, ctx.accountId)),
          ]);

          // Members only see (and count) the numbers they can access, without
          // the Meta phone_number_id.
          const numberAccess = await loadNumberAccess(ctx);
          const whatsappRows = allWhatsappRows
            .filter((r) => numberAccess.roles.has(r.id))
            .map((r) =>
              numberAccess.isAdmin ? r : { ...r, phone_number_id: "" },
            );
          const connectedCount = whatsappRows.filter(
            (r) => r.status === "connected",
          ).length;

          return Response.json({
            counts: {
              members: membersRes[0]?.value ?? 0,
              pendingInvites: invitesRes ? (invitesRes[0]?.value ?? 0) : null,
              templates: templatesTotalRes[0]?.value ?? 0,
              templatesPending: templatesPendingRes[0]?.value ?? 0,
              tags: tagsRes[0]?.value ?? 0,
              customFields: fieldsRes[0]?.value ?? 0,
            },
            whatsapp: {
              configured: whatsappRows.length > 0,
              connected: connectedCount > 0,
              connectedCount,
              configs: whatsappRows,
            },
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
