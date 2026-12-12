"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useMemo,
  type ReactNode,
} from "react";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import { DEFAULT_CURRENCY } from "@/lib/currency";
import {
  canEditSettings as canEditSettingsFor,
  canManageMembers as canManageMembersFor,
  canSendMessages as canSendMessagesFor,
  isAccountRole,
  type AccountRole,
} from "@/lib/auth/roles";

export type ClientNumberRole = "viewer" | "agent" | "manager";
export type ClientEffectiveNumberRole = ClientNumberRole | "admin";
export type WorkspaceRole = "owner" | "admin" | "member";

export interface AuthNumberSummary {
  id: string;
  label: string | null;
  display_phone_number: string | null;
  verified_name: string | null;
  status: string;
  is_default: boolean;
  color: string;
  avatar_url: string | null;
  my_role: ClientEffectiveNumberRole;
  business_hours_enabled: boolean;
  open_now: boolean;
  reply_target_minutes: number | null;
  unread_count?: number;
}

function clientNumberRoleRank(role: ClientEffectiveNumberRole): number {
  switch (role) {
    case "admin":
      return 4;
    case "manager":
      return 3;
    case "agent":
      return 2;
    case "viewer":
      return 1;
  }
}

export function hasMinClientNumberRole(
  role: ClientEffectiveNumberRole | null | undefined,
  min: ClientNumberRole,
): boolean {
  if (!role) return false;
  return clientNumberRoleRank(role) >= clientNumberRoleRank(min);
}

export interface AuthUser {
  id: string;
  email: string;
  email_verified_at?: string | null;
  must_change_password?: boolean;
  created_at?: string | null;
}

export interface AuthProfile {
  id: string;
  user_id?: string;
  full_name: string | null;
  email: string;
  avatar_url: string | null;
  role: string | null;
  beta_features: string[];
  account_id: string | null;
  account_role: AccountRole | null;
}

export interface AccountSummary {
  id: string;
  name: string;
  default_currency: string;
  reply_target_minutes?: number;
}

export type AccountStatus = "loading" | "ready" | "unlinked" | "error";

interface AuthContextValue {
  user: AuthUser | null;
  profile: AuthProfile | null;
  loading: boolean;
  profileLoading: boolean;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  accountStatus: AccountStatus;
  accountStatusDetail: string | null;
  accountId: string | null;
  accountRole: AccountRole | null;
  workspaceRole: WorkspaceRole | null;
  isWorkspaceAdmin: boolean;
  mustChangePassword: boolean;
  numbers: AuthNumberSummary[];
  numberRole: (configId: string | null | undefined) => ClientEffectiveNumberRole | null;
  hasAnyNumberRole: (min: ClientNumberRole) => boolean;
  account: AccountSummary | null;
  defaultCurrency: string;
  isOwner: boolean;
  isAdmin: boolean;
  isAgent: boolean;
  isViewer: boolean;
  canManageMembers: boolean;
  canEditSettings: boolean;
  canSendMessages: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

interface MeResponse {
  user: AuthUser;
  profile: AuthProfile;
  account: AccountSummary;
  workspace_role?: WorkspaceRole;
  numbers?: AuthNumberSummary[];
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [profile, setProfile] = useState<AuthProfile | null>(null);
  const [account, setAccount] = useState<AccountSummary | null>(null);
  const [workspaceRole, setWorkspaceRole] = useState<WorkspaceRole | null>(null);
  const [numbers, setNumbers] = useState<AuthNumberSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [profileLoading, setProfileLoading] = useState(true);
  const [statusDetail, setStatusDetail] = useState<string | null>(null);

  const loadMe = useCallback(async () => {
    setProfileLoading(true);
    setStatusDetail(null);
    try {
      const data = await apiFetch<MeResponse>("/api/auth/me");
      const role = isAccountRole(data.profile?.account_role)
        ? data.profile.account_role
        : null;
      const derivedWorkspaceRole: WorkspaceRole | null =
        data.workspace_role ??
        (role === "owner" || role === "admin" ? role : role ? "member" : null);
      setUser(data.user ?? null);
      setProfile(
        data.profile
          ? {
              ...data.profile,
              beta_features: data.profile.beta_features ?? [],
              account_role: role,
            }
          : null,
      );
      setAccount(
        data.account
          ? {
              ...data.account,
              default_currency:
                data.account.default_currency ?? DEFAULT_CURRENCY,
            }
          : null,
      );
      setWorkspaceRole(derivedWorkspaceRole);
      setNumbers(Array.isArray(data.numbers) ? data.numbers : []);
      if (data.profile && (!data.profile.account_id || !role)) {
        setStatusDetail("Profile is missing account linkage");
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        setUser(null);
        setProfile(null);
        setAccount(null);
        setWorkspaceRole(null);
        setNumbers([]);
      } else {
        setStatusDetail(
          err instanceof Error ? err.message : "Failed to load session",
        );
      }
    } finally {
      setLoading(false);
      setProfileLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  const signOut = useCallback(async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } catch {
      // Redirect even if cookie clearing encountered an error.
    }
    setUser(null);
    setProfile(null);
    setAccount(null);
    setWorkspaceRole(null);
    setNumbers([]);
    window.location.href = "/login";
  }, []);

  const refreshProfile = useCallback(async () => {
    await loadMe();
  }, [loadMe]);

  const derived = useMemo(() => {
    const role = profile?.account_role ?? null;
    const isWorkspaceAdmin =
      workspaceRole === "owner" || workspaceRole === "admin";
    return {
      accountRole: role,
      accountId: profile?.account_id ?? null,
      workspaceRole,
      isWorkspaceAdmin,
      mustChangePassword: Boolean(user?.must_change_password),
      isOwner: role === "owner",
      isAdmin: role === "admin",
      isAgent: role === "agent",
      isViewer: role === "viewer",
      canManageMembers: role ? canManageMembersFor(role) : false,
      canEditSettings: role ? canEditSettingsFor(role) : false,
      canSendMessages: role ? canSendMessagesFor(role) : false,
    };
  }, [profile?.account_role, profile?.account_id, workspaceRole, user?.must_change_password]);

  const numberRole = useCallback(
    (configId: string | null | undefined): ClientEffectiveNumberRole | null => {
      if (derived.isWorkspaceAdmin) return "admin";
      if (!configId) {
        const def = numbers.find((n) => n.is_default) ?? numbers[0];
        return def?.my_role ?? null;
      }
      return numbers.find((n) => n.id === configId)?.my_role ?? null;
    },
    [derived.isWorkspaceAdmin, numbers],
  );

  const hasAnyNumberRole = useCallback(
    (min: ClientNumberRole): boolean => {
      if (derived.isWorkspaceAdmin) return true;
      return numbers.some((n) => hasMinClientNumberRole(n.my_role, min));
    },
    [derived.isWorkspaceAdmin, numbers],
  );

  const accountStatus: AccountStatus = !user
    ? "loading"
    : profileLoading
      ? "loading"
      : !profile
        ? "error"
        : derived.accountId && derived.accountRole
          ? "ready"
          : "unlinked";

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        loading,
        profileLoading,
        signOut,
        refreshProfile,
        account,
        defaultCurrency: account?.default_currency ?? DEFAULT_CURRENCY,
        accountStatus,
        accountStatusDetail: statusDetail,
        numbers,
        numberRole,
        hasAnyNumberRole,
        ...derived,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    return {
      user: null,
      profile: null,
      loading: false,
      profileLoading: false,
      signOut: async () => {
        window.location.href = "/login";
      },
      refreshProfile: async () => {},
      account: null,
      defaultCurrency: DEFAULT_CURRENCY,
      accountStatus: "loading",
      accountStatusDetail: null,
      accountId: null,
      accountRole: null,
      workspaceRole: null,
      isWorkspaceAdmin: false,
      mustChangePassword: false,
      numbers: [],
      numberRole: () => null,
      hasAnyNumberRole: () => false,
      isOwner: false,
      isAdmin: false,
      isAgent: false,
      isViewer: false,
      canManageMembers: false,
      canEditSettings: false,
      canSendMessages: false,
    };
  }
  return ctx;
}
