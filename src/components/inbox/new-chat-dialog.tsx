"use client";

import { useEffect, useMemo, useState } from "react";
import { apiFetch } from "@/lib/api-client";
import { formatWhatsAppAccountLabel } from "@/lib/whatsapp/config-lookup";
import { contactHandle } from "@/lib/whatsapp/wa-identity";
import {
  extractTemplateVariables,
  extractVariableIndices,
} from "@/lib/whatsapp/template-validators";
import type {
  Contact,
  Conversation,
  MessageTemplate,
  WhatsAppAccountSummary,
} from "@/types";
import { useTranslations } from "use-intl";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  ArrowLeft,
  ChevronRight,
  Loader2,
  MessageSquarePlus,
  Search,
} from "lucide-react";

interface NewChatDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  whatsappAccounts: WhatsAppAccountSummary[];
  initialConfigId?: string | null;
  conversations: Conversation[];
  onSelectExistingConversation: (conv: Conversation) => void;
  onConversationCreated: (conversationId: string) => Promise<void> | void;
}

export function NewChatDialog({
  open,
  onOpenChange,
  whatsappAccounts,
  initialConfigId = null,
  conversations,
  onSelectExistingConversation,
  onConversationCreated,
}: NewChatDialogProps) {
  const t = useTranslations("Inbox.newChat");
  const tPicker = useTranslations("Inbox.templatePicker");

  const [contacts, setContacts] = useState<Contact[]>([]);
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [loading, setLoading] = useState(false);
  const [contactSearch, setContactSearch] = useState("");
  const [selectedContact, setSelectedContact] = useState<Contact | null>(null);
  const [selectedConfigId, setSelectedConfigId] = useState<string>("");
  const [selectedTemplate, setSelectedTemplate] = useState<MessageTemplate | null>(
    null,
  );
  const [params, setParams] = useState<string[]>([]);
  const [headerText, setHeaderText] = useState("");
  const [buttonParams, setButtonParams] = useState<Record<number, string>>({});
  const [sending, setSending] = useState(false);

  const defaultConfigId = useMemo(
    () =>
      (initialConfigId &&
      whatsappAccounts.some((a) => a.id === initialConfigId)
        ? initialConfigId
        : undefined) ??
      whatsappAccounts.find((a) => a.status === "connected")?.id ??
      whatsappAccounts[0]?.id ??
      "",
    [whatsappAccounts, initialConfigId],
  );

  const effectiveConfigId =
    selectedConfigId && whatsappAccounts.some((a) => a.id === selectedConfigId)
      ? selectedConfigId
      : defaultConfigId;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const [contactsRes, templatesRes] = await Promise.all([
          apiFetch<{ contacts?: Contact[] }>("/api/contacts?limit=300"),
          apiFetch<{ templates?: MessageTemplate[] }>(
            "/api/whatsapp/templates?status=APPROVED",
          ),
        ]);
        if (cancelled) return;
        const sortedContacts = (contactsRes.contacts ?? [])
          .slice()
          .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
        setContacts(sortedContacts);
        setTemplates(templatesRes.templates ?? []);
      } catch (err) {
        if (!cancelled) {
          console.error("Failed to load contacts/templates for new chat:", err);
          setContacts([]);
          setTemplates([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  function resetAll() {
    setContactSearch("");
    setSelectedContact(null);
    setSelectedConfigId("");
    setSelectedTemplate(null);
    setParams([]);
    setHeaderText("");
    setButtonParams({});
  }

  function handleOpenChange(next: boolean) {
    if (!next) resetAll();
    onOpenChange(next);
  }

  const selectedAccount = useMemo(
    () => whatsappAccounts.find((a) => a.id === effectiveConfigId) ?? null,
    [whatsappAccounts, effectiveConfigId],
  );

  const filteredContacts = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    const addressable = contacts.filter(
      (c) => Boolean(c.phone?.trim()) || Boolean(c.wa_user_id?.trim()),
    );
    if (!q) return addressable.slice(0, 50);
    return addressable
      .filter((c) => {
        const name = c.name?.toLowerCase() ?? "";
        const phone = c.phone?.toLowerCase() ?? "";
        const handle = contactHandle(c).toLowerCase();
        return name.includes(q) || phone.includes(q) || handle.includes(q);
      })
      .slice(0, 50);
  }, [contacts, contactSearch]);

  const existingConversation = useMemo(() => {
    if (!selectedContact || !effectiveConfigId) return null;
    return (
      conversations.find(
        (c) =>
          c.contact_id === selectedContact.id &&
          (c.whatsapp_config_id === effectiveConfigId ||
            (whatsappAccounts.length <= 1 && !c.whatsapp_config_id)),
      ) ?? null
    );
  }, [conversations, selectedContact, effectiveConfigId, whatsappAccounts.length]);

  const availableTemplates = useMemo(() => {
    const wabaId = selectedAccount?.waba_id;
    if (!wabaId) return templates;
    return templates.filter((tmpl) => tmpl.waba_id === wabaId || !tmpl.waba_id);
  }, [templates, selectedAccount]);

  const slots = useMemo(() => {
    if (!selectedTemplate) return null;
    const bodyVars = extractTemplateVariables(selectedTemplate.body_text);
    const headerVar =
      selectedTemplate.header_type === "text" && selectedTemplate.header_content
        ? (extractTemplateVariables(selectedTemplate.header_content)[0] ?? null)
        : null;
    const urlButtonSlots: { index: number; text: string; url: string }[] = [];
    (selectedTemplate.buttons ?? []).forEach((b, i) => {
      if (b.type === "URL" && extractVariableIndices(b.url).length > 0) {
        urlButtonSlots.push({ index: i, text: b.text, url: b.url });
      }
    });
    return { bodyVars, headerVar, urlButtonSlots };
  }, [selectedTemplate]);

  const canSend =
    !!selectedContact &&
    !!effectiveConfigId &&
    !!selectedTemplate &&
    !!slots &&
    slots.bodyVars.every((_, i) => (params[i] ?? "").trim().length > 0) &&
    (slots.headerVar === null || headerText.trim().length > 0) &&
    slots.urlButtonSlots.every(
      (s) => (buttonParams[s.index] ?? "").trim().length > 0,
    );

  async function handleSend(
    template: MessageTemplate,
    values: {
      body: string[];
      headerText?: string;
      buttonParams?: Record<number, string>;
    },
  ) {
    if (!selectedContact || !effectiveConfigId || sending) return;
    setSending(true);
    try {
      const res = await fetch("/api/whatsapp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contact_id: selectedContact.id,
          whatsapp_config_id: effectiveConfigId,
          message_type: "template",
          template_name: template.name,
          template_language: template.language,
          template_message_params: {
            body: values.body,
            headerText: values.headerText,
            buttonParams: values.buttonParams,
          },
          template_params: values.body,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        conversation_id?: string;
      };
      if (!res.ok) {
        throw new Error(payload?.error || `HTTP ${res.status}`);
      }
      toast.success(t("sentSuccess"));
      if (payload.conversation_id) {
        await onConversationCreated(payload.conversation_id as string);
      }
      handleOpenChange(false);
    } catch (err) {
      toast.error(
        t("sendFailed", {
          reason: err instanceof Error ? err.message : t("unknownError"),
        }),
      );
    } finally {
      setSending(false);
    }
  }

  function handlePickTemplate(tmpl: MessageTemplate) {
    const bodyVars = extractTemplateVariables(tmpl.body_text);
    const headerVar =
      tmpl.header_type === "text" && tmpl.header_content
        ? (extractTemplateVariables(tmpl.header_content)[0] ?? null)
        : null;
    const hasUrlVar = (tmpl.buttons ?? []).some(
      (b) => b.type === "URL" && extractVariableIndices(b.url).length > 0,
    );
    if (bodyVars.length === 0 && headerVar === null && !hasUrlVar) {
      void handleSend(tmpl, { body: [] });
      return;
    }
    setSelectedTemplate(tmpl);
    setParams(new Array(bodyVars.length).fill(""));
    setHeaderText("");
    setButtonParams({});
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="border-border bg-popover sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-popover-foreground">
            <MessageSquarePlus className="h-4 w-4 text-primary" />
            {t("title")}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {t("description")}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
          </div>
        ) : (
          <div className="space-y-4">
            {whatsappAccounts.length > 1 && (
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">
                  {t("whatsappAccount")}
                </Label>
                <Select
                  value={effectiveConfigId}
                  onValueChange={(val) => {
                    setSelectedConfigId(val || "");
                    setSelectedTemplate(null);
                  }}
                >
                  <SelectTrigger className="w-full border-border bg-muted text-foreground">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="border-border bg-popover">
                    {whatsappAccounts.map((acc) => (
                      <SelectItem
                        key={acc.id}
                        value={acc.id}
                        className="text-popover-foreground"
                      >
                        {formatWhatsAppAccountLabel(acc)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {!selectedContact ? (
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">
                  {t("contact")}
                </Label>
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={contactSearch}
                    onChange={(e) => setContactSearch(e.target.value)}
                    placeholder={t("searchContact")}
                    className="border-border bg-muted pl-9 text-sm text-foreground"
                  />
                </div>
                <div className="max-h-60 space-y-1 overflow-y-auto rounded-md border border-border p-1">
                  {filteredContacts.length === 0 ? (
                    <p className="py-6 text-center text-xs text-muted-foreground">
                      {t("noContacts")}
                    </p>
                  ) : (
                    filteredContacts.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setSelectedContact(c)}
                        className="flex w-full items-center justify-between rounded px-2.5 py-2 text-left text-sm hover:bg-muted"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium text-foreground">
                            {c.name || contactHandle(c)}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">
                            {contactHandle(c)}
                          </p>
                        </div>
                        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                      </button>
                    ))
                  )}
                </div>
              </div>
            ) : existingConversation ? (
              <div className="space-y-3 rounded-md border border-border bg-background/50 p-4">
                <div>
                  <p className="text-sm font-medium text-foreground">
                    {selectedContact.name || contactHandle(selectedContact)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t("existingThreadHint")}
                  </p>
                </div>
                <Button
                  type="button"
                  onClick={() => {
                    onSelectExistingConversation(existingConversation);
                    handleOpenChange(false);
                  }}
                  className="w-full"
                >
                  {t("openConversation")}
                </Button>
              </div>
            ) : !selectedTemplate ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label className="text-xs text-muted-foreground">
                    {t("chooseTemplate")}
                  </Label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedContact(null)}
                    className="h-6 px-2 text-xs"
                  >
                    {selectedContact.name || contactHandle(selectedContact)}
                  </Button>
                </div>
                <div className="max-h-60 space-y-2 overflow-y-auto">
                  {availableTemplates.length === 0 ? (
                    <p className="rounded-md border border-border p-4 text-center text-xs text-muted-foreground">
                      {t("noTemplatesForAccount")}
                    </p>
                  ) : (
                    availableTemplates.map((tmpl) => (
                      <button
                        key={tmpl.id}
                        type="button"
                        disabled={sending}
                        onClick={() => handlePickTemplate(tmpl)}
                        className="w-full rounded-md border border-border bg-background/50 p-3 text-left transition-colors hover:border-primary/40 hover:bg-popover"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-medium text-popover-foreground">
                            {tmpl.name}
                          </span>
                          <Badge className="border border-primary/30 bg-primary/20 text-[10px] text-primary">
                            {tmpl.category}
                          </Badge>
                        </div>
                        <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                          {tmpl.body_text}
                        </p>
                      </button>
                    ))
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {slots?.headerVar && (
                  <div className="space-y-1">
                    <Label className="text-xs text-popover-foreground">
                      {tPicker("headerVarLabel", { var: `{{${slots.headerVar}}}` })}
                    </Label>
                    <Input
                      value={headerText}
                      onChange={(e) => setHeaderText(e.target.value)}
                      placeholder={tPicker("headerValuePlaceholder")}
                      className="border-border bg-muted text-foreground"
                    />
                  </div>
                )}
                {slots?.bodyVars.map((v, i) => (
                  <div key={v} className="space-y-1">
                    <Label className="text-xs text-popover-foreground">
                      {tPicker("bodyVarLabel", { var: `{{${v}}}` })}
                    </Label>
                    <Input
                      value={params[i] ?? ""}
                      onChange={(e) => {
                        const next = [...params];
                        next[i] = e.target.value;
                        setParams(next);
                      }}
                      placeholder={tPicker("bodyValuePlaceholder", {
                        val: `{{${v}}}`,
                      })}
                      className="border-border bg-muted text-foreground"
                    />
                  </div>
                ))}
                {slots?.urlButtonSlots.map((slot) => (
                  <div key={slot.index} className="space-y-1">
                    <Label className="text-xs text-popover-foreground">
                      {tPicker("urlButtonVarLabel", {
                        text: slot.text,
                        var: "{{1}}",
                      })}
                    </Label>
                    <Input
                      value={buttonParams[slot.index] ?? ""}
                      onChange={(e) =>
                        setButtonParams((prev) => ({
                          ...prev,
                          [slot.index]: e.target.value,
                        }))
                      }
                      placeholder={tPicker("urlSuffixValuePlaceholder")}
                      className="border-border bg-muted text-foreground"
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <DialogFooter className="gap-2">
          {selectedTemplate ? (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => setSelectedTemplate(null)}
                disabled={sending}
              >
                <ArrowLeft className="h-4 w-4" />
                {tPicker("back")}
              </Button>
              <Button
                type="button"
                disabled={!canSend || sending}
                onClick={() =>
                  void handleSend(selectedTemplate, {
                    body: params,
                    ...(headerText.trim() ? { headerText: headerText.trim() } : {}),
                    ...(Object.keys(buttonParams).length > 0
                      ? {
                          buttonParams: Object.fromEntries(
                            Object.entries(buttonParams).map(([k, v]) => [
                              Number(k),
                              v.trim(),
                            ]),
                          ),
                        }
                      : {}),
                  })
                }
              >
                {sending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t("sending")}
                  </>
                ) : (
                  t("sendAndOpen")
                )}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
            >
              {t("cancel")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
