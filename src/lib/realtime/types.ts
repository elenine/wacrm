export type RealtimeTable =
  | "messages"
  | "conversations"
  | "message_reactions"
  | "notifications"
  | "member_presence"
  | "flow_runs"
  | "number_access";

export type RealtimeEventType = "INSERT" | "UPDATE" | "DELETE";

export interface RealtimeBroadcastEvent<
  T extends Record<string, unknown> = Record<string, unknown>,
> {
  table: RealtimeTable;
  eventType: RealtimeEventType;
  new: T;
  old: Partial<T>;
  /**
   * Optional user scope — when set (e.g. for `notifications`), AccountRealtimeHub
   * only sends this event to WebSocket connections tagged with `targetUserId`.
   */
  targetUserId?: string;
  /**
   * Number the event belongs to. `undefined` = not number-scoped (delivered
   * to everyone in the account); `null` = scoped but number unknown
   * (delivered to admins only); a uuid = delivered to sockets with access.
   */
  whatsappConfigId?: string | null;
}
