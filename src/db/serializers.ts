import type {
  accountInvitations,
  aiConfigs,
  aiKnowledgeDocuments,
  apiKeys,
  automationLogs,
  automations,
  automationSteps,
  broadcastRecipients,
  broadcasts,
  contactCustomValues,
  contactNotes,
  contacts,
  conversations,
  customFields,
  deals,
  flowNodes,
  flowRunEvents,
  flowRuns,
  flows,
  messageReactions,
  messages,
  messageTemplates,
  notifications,
  pipelines,
  pipelineStages,
  profiles,
  quickReplies,
  tags,
  webhookEndpoints,
  whatsappConfig,
} from "@/db/schema";

const iso = (d: Date | string | null | undefined): string | null =>
  d instanceof Date ? d.toISOString() : (d ?? null);

const isoReq = (d: Date | string | null | undefined): string =>
  iso(d) ?? new Date(0).toISOString();

export function serializeProfile(r: typeof profiles.$inferSelect) {
  return {
    id: r.id,
    user_id: r.userId,
    full_name: r.fullName,
    email: r.email,
    avatar_url: r.avatarUrl ?? undefined,
    role: r.role ?? "user",
    beta_features: r.betaFeatures ?? [],
    account_id: r.accountId,
    account_role: r.accountRole,
    created_at: isoReq(r.createdAt),
    updated_at: iso(r.updatedAt) ?? undefined,
  };
}

export function serializeInvitation(r: typeof accountInvitations.$inferSelect) {
  return {
    id: r.id,
    account_id: r.accountId,
    role: r.role,
    created_by_user_id: r.createdByUserId ?? null,
    label: r.label ?? null,
    number_access: Array.isArray(r.numberAccess) ? r.numberAccess : [],
    created_at: isoReq(r.createdAt),
    expires_at: isoReq(r.expiresAt),
    accepted_at: iso(r.acceptedAt),
    accepted_by_user_id: r.acceptedByUserId ?? null,
  };
}

export function serializeApiKey(r: typeof apiKeys.$inferSelect) {
  return {
    id: r.id,
    account_id: r.accountId,
    created_by: r.createdBy ?? null,
    name: r.name,
    key_prefix: r.keyPrefix,
    scopes: r.scopes ?? [],
    last_used_at: iso(r.lastUsedAt),
    expires_at: iso(r.expiresAt),
    revoked_at: iso(r.revokedAt),
    created_at: isoReq(r.createdAt),
  };
}

export function serializeTag(r: typeof tags.$inferSelect) {
  return {
    id: r.id,
    user_id: r.userId,
    account_id: r.accountId,
    name: r.name,
    color: r.color,
    created_at: isoReq(r.createdAt),
  };
}

export function serializeContact(r: typeof contacts.$inferSelect) {
  return {
    id: r.id,
    user_id: r.userId,
    account_id: r.accountId,
    phone: r.phone,
    phone_normalized: r.phoneNormalized ?? undefined,
    wa_user_id: r.waUserId ?? null,
    wa_parent_user_id: r.waParentUserId ?? null,
    wa_username: r.waUsername ?? null,
    name: r.name ?? undefined,
    email: r.email ?? undefined,
    company: r.company ?? undefined,
    avatar_url: r.avatarUrl ?? undefined,
    preferred_language: (r.preferredLanguage as "en" | "si" | "ta" | null) ?? null,
    language_prompted_at: iso(r.languagePromptedAt),
    created_at: isoReq(r.createdAt),
    updated_at: isoReq(r.updatedAt),
  };
}

export function serializeCustomField(r: typeof customFields.$inferSelect) {
  return {
    id: r.id,
    user_id: r.userId,
    account_id: r.accountId,
    field_name: r.fieldName,
    field_type: r.fieldType,
    field_options: (r.fieldOptions as Record<string, unknown> | null) ?? undefined,
    created_at: isoReq(r.createdAt),
  };
}

export function serializeCustomValue(r: typeof contactCustomValues.$inferSelect) {
  return {
    id: r.id,
    contact_id: r.contactId,
    custom_field_id: r.customFieldId,
    value: r.value ?? undefined,
  };
}

export function serializeContactNote(r: typeof contactNotes.$inferSelect) {
  return {
    id: r.id,
    contact_id: r.contactId,
    user_id: r.userId,
    note_text: r.noteText,
    created_at: isoReq(r.createdAt),
  };
}

export function serializeConversation(r: typeof conversations.$inferSelect) {
  return {
    id: r.id,
    user_id: r.userId,
    account_id: r.accountId,
    contact_id: r.contactId,
    whatsapp_config_id: r.whatsappConfigId ?? null,
    status: r.status,
    assigned_agent_id: r.assignedAgentId ?? undefined,
    last_message_text: r.lastMessageText ?? undefined,
    last_message_at: iso(r.lastMessageAt) ?? undefined,
    unread_count: r.unreadCount ?? 0,
    ai_autoreply_disabled: r.aiAutoreplyDisabled,
    ai_reply_count: r.aiReplyCount,
    ai_handoff_summary: r.aiHandoffSummary ?? null,
    first_inbound_at: iso(r.firstInboundAt),
    last_inbound_at: iso(r.lastInboundAt),
    last_reply_at: iso(r.lastReplyAt),
    closed_at: iso(r.closedAt),
    created_at: isoReq(r.createdAt),
    updated_at: isoReq(r.updatedAt),
  };
}

export function serializeMessage(r: typeof messages.$inferSelect) {
  return {
    id: r.id,
    conversation_id: r.conversationId,
    sender_type: r.senderType,
    sender_id: r.senderId ?? undefined,
    content_type: r.contentType,
    content_text: r.contentText ?? undefined,
    media_url: r.mediaUrl ?? undefined,
    media_type: r.mediaType ?? null,
    template_name: r.templateName ?? undefined,
    message_id: r.messageId ?? undefined,
    status: r.status,
    reply_to_message_id: r.replyToMessageId ?? undefined,
    interactive_reply_id: r.interactiveReplyId ?? undefined,
    interactive_payload: r.interactivePayload ?? undefined,
    ai_generated: r.aiGenerated,
    error_code: r.errorCode ?? null,
    error_title: r.errorTitle ?? null,
    error_details: r.errorDetails ?? null,
    created_at: isoReq(r.createdAt),
  };
}

export function serializeReaction(r: typeof messageReactions.$inferSelect) {
  return {
    id: r.id,
    message_id: r.messageId,
    conversation_id: r.conversationId,
    actor_type: r.actorType,
    actor_id: r.actorId ?? undefined,
    emoji: r.emoji,
    created_at: isoReq(r.createdAt),
  };
}

export function serializeNotification(r: typeof notifications.$inferSelect) {
  return {
    id: r.id,
    account_id: r.accountId,
    user_id: r.userId,
    type: r.type,
    conversation_id: r.conversationId ?? undefined,
    contact_id: r.contactId ?? undefined,
    actor_user_id: r.actorUserId ?? undefined,
    title: r.title,
    body: r.body ?? undefined,
    read_at: iso(r.readAt) ?? undefined,
    created_at: isoReq(r.createdAt),
  };
}

export function serializeWhatsappConfig(r: typeof whatsappConfig.$inferSelect) {
  return {
    id: r.id,
    user_id: r.userId,
    account_id: r.accountId,
    label: r.label ?? null,
    display_phone_number: r.displayPhoneNumber ?? null,
    verified_name: r.verifiedName ?? null,
    is_default: r.isDefault,
    phone_number_id: r.phoneNumberId,
    waba_id: r.wabaId ?? undefined,
    access_token: r.accessToken,
    verify_token: r.verifyToken ?? undefined,
    status: r.status,
    connected_at: iso(r.connectedAt) ?? undefined,
    registered_at: iso(r.registeredAt) ?? undefined,
    subscribed_apps_at: iso(r.subscribedAppsAt) ?? undefined,
    last_registration_error: r.lastRegistrationError ?? undefined,
    mirror_inbound_media: r.mirrorInboundMedia,
    language_picker_enabled: r.languagePickerEnabled,
    created_at: iso(r.createdAt) ?? undefined,
    updated_at: iso(r.updatedAt) ?? undefined,
  };
}

export function serializeWhatsappSummary(
  r: typeof whatsappConfig.$inferSelect,
) {
  return {
    id: r.id,
    label: r.label ?? null,
    display_phone_number: r.displayPhoneNumber ?? null,
    verified_name: r.verifiedName ?? null,
    phone_number_id: r.phoneNumberId,
    waba_id: r.wabaId ?? undefined,
    status: r.status as "connected" | "disconnected",
    is_default: r.isDefault,
    created_at: iso(r.createdAt) ?? undefined,
  };
}

export function serializeTemplate(r: typeof messageTemplates.$inferSelect) {
  return {
    id: r.id,
    user_id: r.userId,
    account_id: r.accountId,
    waba_id: r.wabaId ?? null,
    name: r.name,
    category: r.category,
    language: r.language ?? undefined,
    header_type: r.headerType ?? undefined,
    header_content: r.headerContent ?? undefined,
    header_handle: r.headerHandle ?? undefined,
    header_media_url: r.headerMediaUrl ?? undefined,
    body_text: r.bodyText,
    footer_text: r.footerText ?? undefined,
    buttons: r.buttons ?? undefined,
    sample_values: r.sampleValues ?? undefined,
    status: r.status ?? undefined,
    meta_template_id: r.metaTemplateId ?? undefined,
    rejection_reason: r.rejectionReason ?? undefined,
    quality_score: r.qualityScore ?? undefined,
    submission_error: r.submissionError ?? undefined,
    last_submitted_at: iso(r.lastSubmittedAt) ?? undefined,
    created_at: isoReq(r.createdAt),
    updated_at: iso(r.updatedAt) ?? undefined,
  };
}

export function serializeQuickReply(r: typeof quickReplies.$inferSelect) {
  return {
    id: r.id,
    account_id: r.accountId,
    user_id: r.userId,
    title: r.title,
    kind: r.kind,
    content_text: r.contentText ?? null,
    interactive_payload: r.interactivePayload ?? null,
    created_at: isoReq(r.createdAt),
    updated_at: isoReq(r.updatedAt),
  };
}

export function serializePipeline(r: typeof pipelines.$inferSelect) {
  return {
    id: r.id,
    user_id: r.userId,
    account_id: r.accountId,
    name: r.name,
    created_at: isoReq(r.createdAt),
  };
}

export function serializePipelineStage(r: typeof pipelineStages.$inferSelect) {
  return {
    id: r.id,
    pipeline_id: r.pipelineId,
    name: r.name,
    position: r.position,
    color: r.color,
    created_at: isoReq(r.createdAt),
  };
}

export function serializeDeal(r: typeof deals.$inferSelect) {
  return {
    id: r.id,
    user_id: r.userId,
    account_id: r.accountId,
    pipeline_id: r.pipelineId,
    stage_id: r.stageId,
    contact_id: r.contactId ?? null,
    conversation_id: r.conversationId ?? undefined,
    assigned_to: r.assignedTo ?? undefined,
    title: r.title,
    value: Number(r.value ?? 0),
    currency: r.currency ?? undefined,
    notes: r.notes ?? undefined,
    expected_close_date: r.expectedCloseDate ?? undefined,
    status: r.status ?? "open",
    closed_at: iso(r.closedAt),
    created_at: isoReq(r.createdAt),
    updated_at: iso(r.updatedAt) ?? undefined,
  };
}

export function serializeBroadcast(r: typeof broadcasts.$inferSelect) {
  return {
    id: r.id,
    user_id: r.userId,
    account_id: r.accountId,
    whatsapp_config_id: r.whatsappConfigId ?? null,
    name: r.name,
    template_name: r.templateName,
    template_language: r.templateLanguage,
    template_variables: r.templateVariables ?? undefined,
    audience_filter: r.audienceFilter ?? undefined,
    scheduled_at: iso(r.scheduledAt) ?? undefined,
    status: r.status,
    total_recipients: r.totalRecipients ?? 0,
    sent_count: r.sentCount ?? 0,
    delivered_count: r.deliveredCount ?? 0,
    read_count: r.readCount ?? 0,
    replied_count: r.repliedCount ?? 0,
    failed_count: r.failedCount ?? 0,
    delivery_locked_at: iso(r.deliveryLockedAt),
    delivery_lease_until: iso(r.deliveryLeaseUntil),
    created_at: isoReq(r.createdAt),
    updated_at: iso(r.updatedAt) ?? undefined,
  };
}

export function serializeBroadcastRecipient(
  r: typeof broadcastRecipients.$inferSelect,
) {
  return {
    id: r.id,
    broadcast_id: r.broadcastId,
    contact_id: r.contactId ?? null,
    status: r.status,
    sent_at: iso(r.sentAt) ?? undefined,
    delivered_at: iso(r.deliveredAt) ?? undefined,
    read_at: iso(r.readAt) ?? undefined,
    replied_at: iso(r.repliedAt) ?? undefined,
    error_message: r.errorMessage ?? undefined,
    whatsapp_message_id: r.whatsappMessageId ?? undefined,
    template_params: (r.templateParams as string[] | null) ?? null,
    created_at: isoReq(r.createdAt),
  };
}

export function serializeAutomation(r: typeof automations.$inferSelect) {
  return {
    id: r.id,
    account_id: r.accountId,
    user_id: r.userId,
    name: r.name,
    description: r.description ?? undefined,
    trigger_type: r.triggerType,
    trigger_config: r.triggerConfig,
    is_active: r.isActive,
    applies_to_all_numbers: r.appliesToAllNumbers,
    whatsapp_config_ids: r.whatsappConfigIds ?? [],
    execution_count: r.executionCount,
    last_executed_at: iso(r.lastExecutedAt),
    created_at: isoReq(r.createdAt),
    updated_at: isoReq(r.updatedAt),
  };
}

export function serializeAutomationStep(r: typeof automationSteps.$inferSelect) {
  return {
    id: r.id,
    automation_id: r.automationId,
    parent_step_id: r.parentStepId ?? null,
    branch: r.branch ?? null,
    step_type: r.stepType,
    step_config: r.stepConfig,
    position: r.position,
    created_at: isoReq(r.createdAt),
  };
}

export function serializeAutomationLog(r: typeof automationLogs.$inferSelect) {
  return {
    id: r.id,
    automation_id: r.automationId,
    user_id: r.userId,
    account_id: r.accountId,
    contact_id: r.contactId ?? null,
    trigger_event: r.triggerEvent,
    steps_executed: r.stepsExecuted,
    status: r.status,
    error_message: r.errorMessage ?? null,
    created_at: isoReq(r.createdAt),
  };
}

export function serializeFlow(r: typeof flows.$inferSelect) {
  return {
    id: r.id,
    user_id: r.userId,
    account_id: r.accountId,
    name: r.name,
    description: r.description ?? null,
    status: r.status,
    trigger_type: r.triggerType,
    trigger_config: r.triggerConfig,
    entry_node_id: r.entryNodeId ?? null,
    applies_to_all_numbers: r.appliesToAllNumbers,
    whatsapp_config_ids: r.whatsappConfigIds ?? [],
    fallback_policy: r.fallbackPolicy,
    execution_count: r.executionCount,
    last_executed_at: iso(r.lastExecutedAt),
    created_at: isoReq(r.createdAt),
    updated_at: isoReq(r.updatedAt),
  };
}

export function serializeFlowNode(r: typeof flowNodes.$inferSelect) {
  return {
    id: r.id,
    flow_id: r.flowId,
    node_key: r.nodeKey,
    node_type: r.nodeType,
    config: r.config,
    position_x: r.positionX,
    position_y: r.positionY,
    created_at: isoReq(r.createdAt),
  };
}

export function serializeFlowRun(r: typeof flowRuns.$inferSelect) {
  return {
    id: r.id,
    flow_id: r.flowId,
    user_id: r.userId,
    account_id: r.accountId,
    contact_id: r.contactId ?? null,
    conversation_id: r.conversationId ?? null,
    status: r.status,
    current_node_key: r.currentNodeKey ?? null,
    last_prompt_message_id: r.lastPromptMessageId ?? null,
    vars: r.vars,
    reprompt_count: r.repromptCount,
    transition_seq: r.transitionSeq,
    started_at: isoReq(r.startedAt),
    last_advanced_at: isoReq(r.lastAdvancedAt),
    ended_at: iso(r.endedAt),
    end_reason: r.endReason ?? null,
  };
}

export function serializeFlowRunEvent(r: typeof flowRunEvents.$inferSelect) {
  return {
    id: r.id,
    flow_run_id: r.flowRunId,
    event_type: r.eventType,
    node_key: r.nodeKey ?? null,
    payload: r.payload,
    created_at: isoReq(r.createdAt),
  };
}

export function serializeAiConfig(r: typeof aiConfigs.$inferSelect) {
  return {
    id: r.id,
    account_id: r.accountId,
    created_by: r.createdBy ?? null,
    provider: r.provider,
    model: r.model,
    base_url: r.baseUrl ?? null,
    api_key: r.apiKey,
    embeddings_api_key: r.embeddingsApiKey ?? null,
    system_prompt: r.systemPrompt ?? null,
    is_active: r.isActive,
    auto_reply_enabled: r.autoReplyEnabled,
    auto_reply_max_per_conversation: r.autoReplyMaxPerConversation,
    handoff_agent_id: r.handoffAgentId ?? null,
    created_at: isoReq(r.createdAt),
    updated_at: isoReq(r.updatedAt),
  };
}

export function serializeKnowledgeDocument(
  r: typeof aiKnowledgeDocuments.$inferSelect,
) {
  return {
    id: r.id,
    account_id: r.accountId,
    created_by: r.createdBy ?? null,
    title: r.title,
    content: r.content,
    created_at: isoReq(r.createdAt),
    updated_at: isoReq(r.updatedAt),
  };
}

export function serializeWebhookEndpoint(
  r: typeof webhookEndpoints.$inferSelect,
) {
  return {
    id: r.id,
    account_id: r.accountId,
    created_by: r.createdBy ?? null,
    url: r.url,
    secret: r.secret,
    events: r.events ?? [],
    is_active: r.isActive,
    last_delivery_at: iso(r.lastDeliveryAt),
    failure_count: r.failureCount,
    created_at: isoReq(r.createdAt),
  };
}
