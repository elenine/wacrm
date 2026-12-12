import { eq, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { NumberAccess, NumberScope } from "@/lib/auth/number-access";

/**
 * Rows (flows / automations) visible in a scope: workspace-wide ones plus
 * any whose "Runs on" list overlaps the scope. `undefined` = no filter.
 */
export function runsOnFilterSql(
  appliesToAll: AnyColumn,
  configIds: AnyColumn,
  access: NumberAccess,
  scope: NumberScope,
): SQL | undefined {
  if (access.isAdmin && scope.all) return undefined;
  if (scope.ids.length === 0) return sql`false`;
  const arr = sql`ARRAY[${sql.join(
    scope.ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]::uuid[]`;
  return or(eq(appliesToAll, true), sql`${configIds} && ${arr}`);
}
