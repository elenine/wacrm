import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { contactTags, contacts, tags } from "@/db/schema/crm";
import { isUuid } from "@/lib/api/v1/pagination";
import { isUniqueViolation } from "@/lib/contacts/dedupe";
import { getT } from "@/lib/i18n/translate";

const t = getT("LibErrors");

export class ContactTagWriteError extends Error {
  readonly status: number;

  constructor(message: string, status = 500) {
    super(message);
    this.name = "ContactTagWriteError";
    this.status = status;
  }
}

interface ContactTagWriteInput {
  accountId: string;
  contactId: string;
  tagId: string;
}

async function assertContactAndTagOwnership(
  db: Db,
  input: ContactTagWriteInput,
): Promise<void> {
  if (!isUuid(input.contactId)) {
    throw new ContactTagWriteError(t("tags.invalidContactId"), 400);
  }
  if (!isUuid(input.tagId)) {
    throw new ContactTagWriteError(t("tags.invalidTagId"), 400);
  }

  let contactRow: { id: string } | undefined;
  let tagRow: { id: string } | undefined;
  try {
    const [[c], [tg]] = await Promise.all([
      db
        .select({ id: contacts.id })
        .from(contacts)
        .where(
          and(
            eq(contacts.id, input.contactId),
            eq(contacts.accountId, input.accountId),
          ),
        )
        .limit(1),
      db
        .select({ id: tags.id })
        .from(tags)
        .where(
          and(eq(tags.id, input.tagId), eq(tags.accountId, input.accountId)),
        )
        .limit(1),
    ]);
    contactRow = c;
    tagRow = tg;
  } catch {
    throw new ContactTagWriteError(t("tags.verifyFailed"));
  }

  if (!contactRow) {
    throw new ContactTagWriteError(t("tags.contactNotFound"), 404);
  }
  if (!tagRow) {
    throw new ContactTagWriteError(t("tags.tagNotFound"), 404);
  }
}

/**
 * Add a tag exactly once. The unique constraint on
 * (contact_id, tag_id) is the concurrency-safe source of truth: a
 * duplicate insert is a no-op and must not emit a tag_added event.
 */
export async function addContactTagIfAbsent(
  db: Db,
  input: ContactTagWriteInput,
): Promise<boolean> {
  await assertContactAndTagOwnership(db, input);

  try {
    const inserted = await db
      .insert(contactTags)
      .values({ contactId: input.contactId, tagId: input.tagId })
      .onConflictDoNothing({
        target: [contactTags.contactId, contactTags.tagId],
      })
      .returning({ id: contactTags.id });

    return inserted.length > 0;
  } catch (err) {
    if (isUniqueViolation(err)) return false;
    const message = err instanceof Error ? err.message : String(err);
    throw new ContactTagWriteError(t("tags.addFailed", { message }));
  }
}

export async function removeContactTag(
  db: Db,
  input: ContactTagWriteInput,
): Promise<void> {
  await assertContactAndTagOwnership(db, input);

  try {
    await db
      .delete(contactTags)
      .where(
        and(
          eq(contactTags.contactId, input.contactId),
          eq(contactTags.tagId, input.tagId),
        ),
      );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new ContactTagWriteError(t("tags.removeFailed", { message }));
  }
}
