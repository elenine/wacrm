import { useCallback, useEffect, useState } from "react";
import { Outlet, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { AuthProvider, useAuth } from "@/hooks/use-auth";
import { NumberScopeProvider } from "@/hooks/use-number-scope";
import { RealtimeProvider } from "@/hooks/use-realtime-provider";
import { ForcePasswordDialog } from "@/components/auth/force-password-dialog";
import { Sidebar } from "@/components/layout/sidebar";
import { Header } from "@/components/layout/header";
import { AccountAccessAlert } from "@/components/layout/account-access-alert";
import { PresenceHeartbeat } from "@/components/presence/presence-heartbeat";
import { BrowserNotificationsListener } from "@/components/notifications/browser-notifications-listener";

export const Route = createFileRoute("/_dashboard")({
  head: () => ({
    meta: [{ name: "robots", content: "noindex, nofollow" }],
  }),
  component: DashboardLayout,
});

function DashboardShellInner({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const navigate = useNavigate();
  const t = useTranslations("DashboardShell");

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);

  useEffect(() => {
    if (!loading && !user) {
      void navigate({ to: "/login", replace: true });
    }
  }, [user, loading, navigate]);

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <p className="text-sm text-muted-foreground">{t("loading")}</p>
        </div>
      </div>
    );
  }

  if (!user) return null;

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      <ForcePasswordDialog />
      <PresenceHeartbeat />
      <BrowserNotificationsListener />
      <Sidebar open={sidebarOpen} onClose={closeSidebar} />
      <div className="flex flex-1 flex-col overflow-hidden">
        <Header onOpenSidebar={() => setSidebarOpen(true)} />
        <main className="flex-1 overflow-y-auto p-4 sm:p-6">
          <AccountAccessAlert />
          {children}
        </main>
      </div>
    </div>
  );
}

function DashboardLayout() {
  return (
    <AuthProvider>
      <RealtimeProvider>
        <NumberScopeProvider>
          <DashboardShellInner>
            <Outlet />
          </DashboardShellInner>
        </NumberScopeProvider>
      </RealtimeProvider>
    </AuthProvider>
  );
}
