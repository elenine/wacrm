"use client";

import { useState } from "react";
import { AlertTriangle, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "use-intl";
import { useAuth } from "@/hooks/use-auth";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function NumberDangerTab({
  numberId,
  numberName,
  onDeleted,
}: {
  numberId: string;
  numberName: string;
  onDeleted: () => void;
}) {
  const t = useTranslations("Settings.numbers");
  const { refreshProfile } = useAuth();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function handleDelete() {
    setDeleting(true);
    try {
      await apiFetch(`/api/whatsapp/config?id=${encodeURIComponent(numberId)}`, {
        method: "DELETE",
      });
      toast.success(t("danger.deletedToast", { name: numberName }));
      setConfirmOpen(false);
      await refreshProfile();
      onDeleted();
    } catch (err) {
      toast.error(
        err instanceof ApiClientError ? err.message : t("danger.deleteFailed"),
      );
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Card className="border-destructive/40">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-destructive">
          <AlertTriangle className="size-4" />
          {t("danger.title")}
        </CardTitle>
        <CardDescription>{t("danger.desc")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1 text-sm">
          <p className="font-medium text-foreground">
            {t("danger.removeTitle")}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("danger.removeDesc")}
          </p>
        </div>
        <Button
          variant="destructive"
          onClick={() => setConfirmOpen(true)}
          className="shrink-0"
        >
          <Trash2 className="size-4" />
          {t("danger.removeBtn")}
        </Button>
      </CardContent>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("danger.confirmTitle")}</DialogTitle>
            <DialogDescription>
              {t("danger.confirmDesc", { name: numberName })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setConfirmOpen(false)}
              disabled={deleting}
            >
              {t("cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleDelete()}
              disabled={deleting}
            >
              {deleting ? <Loader2 className="size-4 animate-spin" /> : null}
              {t("danger.confirmBtn")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
