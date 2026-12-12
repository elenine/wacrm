import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const initialSql = readFileSync(
  join(root, "drizzle", "0000_initial_schema.sql"),
  "utf8",
);
// Account-scoped tables may be added by later migrations too.
const allMigrationsSql = readdirSync(join(root, "drizzle"))
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(join(root, "drizzle", name), "utf8"))
  .join("\n");
const invitationsTs = readFileSync(
  join(root, "src", "db", "services", "invitations.ts"),
  "utf8",
);
const accountMembersTs = readFileSync(
  join(root, "src", "db", "services", "account-members.ts"),
  "utf8",
);

const schemaDir = join(root, "src", "db", "schema");
const schemaSources = readdirSync(schemaDir)
  .filter((name) => name.endsWith(".ts") && name !== "index.ts")
  .map((name) => readFileSync(join(schemaDir, name), "utf8"))
  .join("\n");

const tablesWithoutDomainData = new Set([
  "profiles",
  "account_invitations",
  "member_presence",
  // Per-number grants only reference users that live in the same account.
  "whatsapp_number_members",
]);

function accountScopedSqlTables(): Set<string> {
  const tables = new Set<string>();
  const fkPattern =
    /ALTER TABLE\s+"(\w+)"\s+ADD CONSTRAINT\s+"[^"]+"\s+FOREIGN KEY\s+\("account_id"\)\s+REFERENCES\s+"public"\."accounts"\("id"\)/gi;
  for (const match of allMigrationsSql.matchAll(fkPattern)) {
    tables.add(match[1].toLowerCase());
  }
  return tables;
}

function accountDomainTablesInService(): Set<string> {
  const blockMatch = invitationsTs.match(
    /const\s+ACCOUNT_DOMAIN_TABLES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/,
  );
  if (!blockMatch) {
    throw new Error("ACCOUNT_DOMAIN_TABLES not found in invitations.ts");
  }
  return new Set(
    [...blockMatch[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]),
  );
}

describe("redeemInvitation Drizzle invariants", () => {
  const sqlTables = accountScopedSqlTables();
  const checkedTables = accountDomainTablesInService();

  it("finds the account-scoped tables in the drizzle migrations", () => {
    expect(sqlTables).toContain("contacts");
    expect(sqlTables).toContain("api_keys");
    expect(sqlTables).toContain("quick_replies");
    expect(sqlTables).toContain("pending_message_statuses");
  });

  it("matches every account_id column defined in src/db/schema/*.ts", () => {
    const schemaAccountTables = new Set<string>();
    const tableRe =
      /pgTable\(\s*"([a-z_]+)"[\s\S]*?uuid\("account_id"\)[\s\S]*?\)/g;
    // Match each pgTable block individually
    for (const match of schemaSources.matchAll(/export const \w+ = pgTable\(\s*"([a-z_]+)"/g)) {
      const tableName = match[1];
      const start = match.index ?? 0;
      const nextExport = schemaSources.indexOf("export const ", start + 1);
      const block = schemaSources.slice(
        start,
        nextExport === -1 ? undefined : nextExport,
      );
      if (block.includes('uuid("account_id")')) {
        schemaAccountTables.add(tableName);
      }
    }
    void tableRe;
    expect([...schemaAccountTables].sort()).toEqual([...sqlTables].sort());
  });

  it("checks every account-scoped table for data before deleting the old account", () => {
    const missing = [...sqlTables]
      .filter((table) => !tablesWithoutDomainData.has(table))
      .filter((table) => !checkedTables.has(table));
    expect(missing).toEqual([]);
  });

  it("refuses when the old account has other members", () => {
    expect(invitationsTs).toContain("eq(profiles.accountId, callerAccount.oldAccountId)");
    expect(invitationsTs).toContain("ne(profiles.userId, callerUserId)");
    expect(invitationsTs).toContain("Your account has other members");
  });

  it("forbids non-owner invitation roles in schema check constraint", () => {
    expect(initialSql).toContain(
      `CONSTRAINT "account_invitations_role_check" CHECK ("account_invitations"."role" <> 'owner')`,
    );
  });
});

describe("account-members transaction locking invariants", () => {
  it.each([
    "setMemberRole",
    "removeAccountMember",
    "transferAccountOwnership",
  ])("%s locks the caller and target profiles in userId order", (fnName) => {
    const start = accountMembersTs.indexOf(`export async function ${fnName}`);
    expect(start).toBeGreaterThan(-1);
    const nextFn = accountMembersTs.indexOf("export async function ", start + 1);
    const body = accountMembersTs.slice(start, nextFn === -1 ? undefined : nextFn);

    expect(body).toContain("inArray(profiles.userId,");
    expect(body).toContain(".orderBy(asc(profiles.userId))");
    expect(body).toContain('.for("update")');
  });
});
