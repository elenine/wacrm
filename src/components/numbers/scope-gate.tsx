"use client";

import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Ban, Inbox } from "lucide-react";
import { useTranslations } from "use-intl";
import { useAuth } from "@/hooks/use-auth";
import { useNumberScope } from "@/hooks/use-number-scope";
import { Button, buttonVariants } from "@/components/ui/button";
import { NumberBadge } from "./number-badge";

export function ScopeGate({ children }: { children: ReactNode }) {
  const t = useTranslations("Numbers");
  const { profileLoading, isWorkspaceAdmin } = useAuth();
  const { numbers, denied, clearDenied } = useNumberScope();

  if (denied) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center justify-center rounded-xl border border-border bg-card px-6 py-12 text-center">
        <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <Ban className="size-6" />
        </div>
        <h2 className="text-base font-semibold text-foreground">
          {t("scopeDeniedTitle")}
        </h2>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {t("scopeDeniedDesc")}
        </p>
        {numbers.length > 0 ? (
          <div className="mt-3 flex flex-wrap justify-center gap-1.5">
            {numbers.slice(0, 4).map((n) => (
              <NumberBadge key={n.id} number={n} size="xs" />
            ))}
          </div>
        ) : null}
        <Button className="mt-5" onClick={clearDenied}>
          {t("switchToMyNumbers")}
        </Button>
      </div>
    );
  }

  if (!profileLoading && !isWorkspaceAdmin && numbers.length === 0) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center justify-center rounded-xl border border-border bg-card px-6 py-12 text-center">
        <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Inbox className="size-6" />
        </div>
        <h2 className="text-base font-semibold text-foreground">
          {t("noAccessEmptyTitle")}
        </h2>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {t("noAccessEmptyDesc")}
        </p>
        <Link
          to="/settings"
          search={{ tab: "profile" }}
          className={buttonVariants({ variant: "outline", className: "mt-5" })}
        >
          {t("goToProfile")}
        </Link>
      </div>
    );
  }

  return <>{children}</>;
}
