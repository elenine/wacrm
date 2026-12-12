"use client";

/**
 * Editor toolbar — flow name / description, status chip, dirty
 * indicator, and the action buttons (Save, Activate/Pause, Delete,
 * View runs, Back).
 *
 * Restyled to the Flow Builder design handoff: a single compact
 * toolbar row (back · icon · inline-editable name · status chip ·
 * edited dot on the left; Runs · Delete · Activate · Save on the
 * right) followed by a subtle, full-width description "note" line.
 * Replaces the old three-row stack so the editor reads as one app
 * chrome bar above the canvas/list stage.
 *
 * Lifted out of flow-builder.tsx so the same toolbar renders above
 * both views in FlowEditorShell. Without this, canvas users had no
 * way to save without toggling to list view.
 *
 * Reads everything from the editor context (`useFlowEditor`) so it
 * stays in sync with whichever view is mutating state, and routes
 * router navigation locally (back to /flows, View runs to
 * /flows/[id]/runs) — those don't belong in the hook.
 */

import { useNavigate } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import {
  ArrowLeft,
  CircleDot,
  History,
  Loader2,
  PauseCircle,
  PlayCircle,
  Save,
  Trash2,
  Workflow,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  RunsOnBadges,
  RunsOnPicker,
} from "@/components/numbers/runs-on-picker";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  useFlowEditor,
  type BuilderState,
} from "./flow-editor-state";

export function EditorHeader() {
  const navigate = useNavigate();
  const t = useTranslations("Flows.header");
  const {
    flow,
    canEdit,
    state,
    setState,
    dirty,
    saving,
    activating,
    canActivate,
    save,
    setStatus,
    forceActivate,
    keywordConflicts,
    clearKeywordConflicts,
    deleteFlow,
  } = useFlowEditor();

  return (
    <div className="flex flex-col gap-1.5 px-6 pt-5">
      <div className="flex flex-wrap items-center gap-3">
        {/* ---- left: back · icon · name · status · edited ---- */}
        <button
          type="button"
          onClick={() => void navigate({ to: "/flows" })}
          title={t("backToFlows")}
          aria-label={t("backToFlows")}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary">
          <Workflow className="h-[18px] w-[18px]" />
        </span>
        <input
          value={state.name}
          onChange={(e) => setState((s) => ({ ...s, name: e.target.value }))}
          placeholder={t("namePlaceholder")}
          spellCheck={false}
          aria-label={t("namePlaceholder")}
          disabled={!canEdit}
          className="min-w-[120px] max-w-[340px] rounded-lg border border-transparent bg-transparent px-2 py-1 text-lg font-bold leading-tight tracking-tight text-foreground outline-none transition-colors hover:bg-muted focus:border-primary focus:bg-transparent focus:shadow-[0_0_0_3px_var(--primary-soft)] disabled:opacity-75"
        />
        <StatusChip status={state.status} />
        <Popover>
          <PopoverTrigger
            type="button"
            className="inline-flex items-center rounded-md px-1 py-0.5 transition-colors hover:bg-muted"
          >
            <RunsOnBadges
              appliesToAll={state.applies_to_all_numbers}
              selectedIds={state.whatsapp_config_ids}
            />
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 p-3">
            <RunsOnPicker
              appliesToAll={state.applies_to_all_numbers}
              selectedIds={state.whatsapp_config_ids}
              disabled={!canEdit}
              onChange={(next) =>
                setState((s) => ({
                  ...s,
                  applies_to_all_numbers: next.appliesToAll,
                  whatsapp_config_ids: next.selectedIds,
                }))
              }
            />
          </PopoverContent>
        </Popover>
        {dirty && (
          <span
            className="inline-flex shrink-0 items-center gap-1.5 text-[10px] font-medium uppercase tracking-wide text-amber-300"
            title={t("unsavedHint")}
            aria-live="polite"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
            {t("edited")}
          </span>
        )}

        {/* ---- right: runs · delete · activate · save ---- */}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              void navigate({ to: "/flows/$id/runs", params: { id: flow.id } })
            }
          >
            <History className="h-3.5 w-3.5" />
            {t("runs")}
            <span className="ml-0.5 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
              {flow.execution_count}
            </span>
          </Button>
          {canEdit && (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void deleteFlow()}
                className="text-red-400 hover:bg-red-500/10 hover:text-red-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t("delete")}
              </Button>
              {state.status === "active" ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void setStatus("draft")}
                  disabled={activating}
                >
                  {activating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <PauseCircle className="h-3.5 w-3.5" />
                  )}
                  {t("pause")}
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void setStatus("active")}
                  disabled={activating || !canActivate}
                  title={
                    !canActivate ? t("fixIssues") : undefined
                  }
                >
                  {activating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <PlayCircle className="h-3.5 w-3.5" />
                  )}
                  {t("activate")}
                </Button>
              )}
              <Button onClick={() => void save()} disabled={saving} size="sm">
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                {t("save")}
              </Button>
            </>
          )}
        </div>
      </div>

      {/* ---- description note (subtle, inline-editable) ---- */}
      <input
        value={state.description}
        disabled={!canEdit}
        onChange={(e) =>
          setState((s) => ({ ...s, description: e.target.value }))
        }
        placeholder={t("descriptionPlaceholder")}
        aria-label={t("descriptionLabel")}
        className="w-full max-w-[78ch] rounded-md border border-transparent bg-transparent px-2 py-1 text-[13px] text-muted-foreground outline-none transition-colors placeholder:text-muted-foreground/60 hover:bg-muted/50 focus:border-primary focus:bg-transparent focus:text-foreground disabled:opacity-75"
      />

      <Dialog
        open={!!keywordConflicts && keywordConflicts.length > 0}
        onOpenChange={(open) => {
          if (!open) clearKeywordConflicts();
        }}
      >
        <DialogContent className="bg-popover text-popover-foreground">
          <DialogHeader>
            <DialogTitle>{t("conflictTitle")}</DialogTitle>
            <DialogDescription className="text-muted-foreground">
              {t("conflictDescription")}
            </DialogDescription>
          </DialogHeader>
          {keywordConflicts && keywordConflicts.length > 0 && (
            <ul className="space-y-1.5 rounded-md border border-border bg-muted/40 p-3 text-xs">
              {keywordConflicts.map((c) => (
                <li key={`${c.flow_id}:${c.keyword}`} className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">{c.name}</span>
                  <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-amber-300">
                    {c.keyword}
                  </code>
                </li>
              ))}
            </ul>
          )}
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={clearKeywordConflicts}
              disabled={activating}
            >
              {t("conflictCancel")}
            </Button>
            <Button
              onClick={() => void forceActivate()}
              disabled={activating}
            >
              {activating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t("conflictProceed")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function StatusChip({ status }: { status: BuilderState["status"] }) {
  // Status labels live with the flows list so the chip and the list
  // badge can never drift apart.
  const t = useTranslations("Flows.list");
  const cfg = {
    draft: {
      // Neutral, not amber — amber is reserved for the adjacent
      // "Edited" dirty signal, so the two don't read as the same alert.
      cls: "border-border bg-muted text-muted-foreground",
      label: t("statusDraft"),
    },
    active: {
      cls: "border-emerald-600/40 bg-emerald-500/10 text-emerald-300",
      label: t("statusActive"),
    },
    archived: {
      cls: "border-border bg-muted/50 text-muted-foreground",
      label: t("statusArchived"),
    },
  }[status];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium",
        cfg.cls,
      )}
    >
      <CircleDot className="h-3 w-3" />
      {cfg.label}
    </span>
  );
}
