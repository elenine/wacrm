import { DbServiceError } from "@/db/services/errors";
import { getT } from "@/lib/i18n/translate";
import { isNumberRole, type NumberRole } from "@/lib/auth/number-access";
import type { AccountRole } from "@/lib/auth/roles";

const t = getT("LibErrors.numbers");

export const MIN_MEMBER_PASSWORD_LENGTH = 6;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface NumberGrantInput {
  whatsappConfigId: string;
  role: NumberRole;
}

/**
 * Parse the wire shape `[{ whatsapp_config_id, role }]`, drop duplicates
 * (last one wins) and make sure every id belongs to the account.
 */
export function parseNumberGrants(
  raw: unknown,
  validConfigIds: readonly string[],
): NumberGrantInput[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new DbServiceError(400, "invalid_grants", t("grantInvalid"));
  }
  const valid = new Set(validConfigIds);
  const byId = new Map<string, NumberGrantInput>();
  for (const item of raw) {
    const id = (item as { whatsapp_config_id?: unknown })?.whatsapp_config_id;
    const role = (item as { role?: unknown })?.role;
    if (typeof id !== "string" || !valid.has(id) || !isNumberRole(role)) {
      throw new DbServiceError(400, "invalid_grants", t("grantInvalid"));
    }
    byId.set(id, { whatsappConfigId: id, role });
  }
  return [...byId.values()];
}

/** Stored account role of a Member, derived from their per-number grants. */
export function deriveMemberAccountRole(
  grants: readonly { role: NumberRole }[],
): Extract<AccountRole, "agent" | "viewer"> {
  return grants.some((g) => g.role === "agent" || g.role === "manager")
    ? "agent"
    : "viewer";
}

export interface MemberCreateInput {
  fullName: string;
  email: string;
  password: string;
  requirePasswordChange: boolean;
  workspaceRole: "admin" | "member";
  grants: NumberGrantInput[];
}

/** Validate the body of POST /api/account/members. Throws DbServiceError(400). */
export function parseMemberCreateBody(
  body: unknown,
  validConfigIds: readonly string[],
): MemberCreateInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const fullName = typeof b.full_name === "string" ? b.full_name.trim() : "";
  if (!fullName || fullName.length > 120) {
    throw new DbServiceError(400, "invalid_name", t("memberNameRequired"));
  }
  const email =
    typeof b.email === "string" ? b.email.trim().toLowerCase() : "";
  if (!EMAIL_RE.test(email) || email.length > 254) {
    throw new DbServiceError(400, "invalid_email", t("memberEmailInvalid"));
  }
  const password = typeof b.password === "string" ? b.password : "";
  if (password.length < MIN_MEMBER_PASSWORD_LENGTH || password.length > 200) {
    throw new DbServiceError(
      400,
      "invalid_password",
      t("memberPasswordShort", { min: MIN_MEMBER_PASSWORD_LENGTH }),
    );
  }
  const workspaceRole = b.workspace_role === "admin" ? "admin" : b.workspace_role === "member" ? "member" : null;
  if (!workspaceRole) {
    throw new DbServiceError(400, "invalid_role", t("memberRoleInvalid"));
  }
  const grants =
    workspaceRole === "admin" ? [] : parseNumberGrants(b.numbers, validConfigIds);
  if (workspaceRole === "member" && grants.length === 0) {
    throw new DbServiceError(400, "needs_number", t("memberNeedsNumber"));
  }
  return {
    fullName,
    email,
    password,
    requirePasswordChange: b.require_password_change !== false,
    workspaceRole,
    grants,
  };
}
