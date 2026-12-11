import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const initialSql = readFileSync(
  join(root, "drizzle", "0000_initial_schema.sql"),
  "utf8",
);
const triggersSql = readFileSync(
  join(root, "drizzle", "0001_triggers_and_functions.sql"),
  "utf8",
);
const accountsSchemaTs = readFileSync(
  join(root, "src", "db", "schema", "accounts.ts"),
  "utf8",
);
const accountMembersTs = readFileSync(
  join(root, "src", "db", "services", "account-members.ts"),
  "utf8",
);
const conversationsServiceTs = readFileSync(
  join(root, "src", "db", "services", "conversations.ts"),
  "utf8",
);
const storageUploadTs = readFileSync(
  join(root, "src", "routes", "api", "storage", "upload.ts"),
  "utf8",
);
const storageObjectTs = readFileSync(
  join(root, "src", "routes", "api", "storage", "object.ts"),
  "utf8",
);

function functionBody(sql: string, functionName: string): string {
  const header = new RegExp(
    `create\\s+or\\s+replace\\s+function\\s+(?:public\\.)?${functionName}\\s*\\(`,
    "i",
  );
  const start = sql.search(header);
  if (start === -1) {
    throw new Error(`${functionName} is not defined in triggers migration`);
  }
  const bodyStart = sql.indexOf("$$", start);
  const bodyEnd = sql.indexOf("$$", bodyStart + 2);
  return sql.slice(bodyStart + 2, bodyEnd);
}

const membershipCheck =
  /select\s+1\s+from\s+profiles\s+where\s+user_id\s*=\s*new\.assigned_agent_id\s+and\s+account_id\s*=\s*new\.account_id/i;

describe("account membership integrity invariants (Drizzle + triggers + services)", () => {
  it("enforces one profile per user and one owned account per user in schema & SQL", () => {
    expect(accountsSchemaTs).toContain(
      'uniqueIndex("idx_accounts_one_per_owner").on(table.ownerUserId)',
    );
    expect(initialSql).toContain(
      'CREATE UNIQUE INDEX "idx_accounts_one_per_owner" ON "accounts" USING btree ("owner_user_id")',
    );
    expect(initialSql).toMatch(
      /CONSTRAINT "profiles_user_id_unique" UNIQUE\("user_id"\)/,
    );
  });

  it("guards role changes and ownership transfers in account-members service", () => {
    expect(accountMembersTs).toContain("Cannot change your own role");
    expect(accountMembersTs).toContain(
      "Use transfer_account_ownership to promote to owner",
    );
    expect(accountMembersTs).toContain(
      "Use transfer_account_ownership to demote an owner",
    );
    expect(accountMembersTs).toContain(
      'caller.accountRole !== "owner" && caller.accountRole !== "admin"',
    );
    expect(accountMembersTs).toContain('caller.accountRole !== "owner"');
  });

  it("unassigns a removed member's conversations in removeAccountMember", () => {
    expect(accountMembersTs).toMatch(
      /tx\s*\.\s*update\(conversations\)\s*\.\s*set\(\{\s*assignedAgentId:\s*null/s,
    );
    expect(accountMembersTs).toContain(
      "eq(conversations.accountId, oldAccountId)",
    );
    expect(accountMembersTs).toContain(
      "eq(conversations.assignedAgentId, targetUserId)",
    );
  });

  it("only notifies assignees who belong to the conversation's account", () => {
    expect(conversationsServiceTs).toContain(
      "eq(profiles.userId, validAssigneeId)",
    );
    expect(conversationsServiceTs).toContain(
      "eq(profiles.accountId, args.accountId)",
    );
    expect(conversationsServiceTs).toMatch(
      /if\s*\(\s*!member\s*\)\s*\{\s*validAssigneeId\s*=\s*null;\s*\}/,
    );
    expect(conversationsServiceTs).toContain('type: "conversation_assigned"');
  });

  it("drops assignees who are not members of the conversation's account via DB trigger", () => {
    expect(triggersSql).toMatch(
      /create\s+trigger\s+enforce_conversation_assignee_membership\s+before\s+insert\s+or\s+update\s+of\s+assigned_agent_id,\s*account_id\s+on\s+public\.conversations/i,
    );
    expect(
      functionBody(triggersSql, "enforce_conversation_assignee_membership"),
    ).toMatch(membershipCheck);
  });

  it("restricts non-avatar media writes and deletes to agents and above", () => {
    for (const source of [storageUploadTs, storageObjectTs]) {
      expect(source).toContain('await requireRole(request, "agent")');
      expect(source).toContain('"avatars"');
    }
    expect(storageObjectTs).toContain("isAuthorizedPathForBucket");
  });
});
