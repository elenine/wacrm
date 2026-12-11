import { existsSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { migrate } from "drizzle-orm/neon-serverless/migrator";

function loadLocalEnv() {
  if (typeof process.loadEnvFile !== "function") return;
  for (const filename of [".env.local", ".env"]) {
    const filePath = join(process.cwd(), filename);
    if (existsSync(filePath)) {
      process.loadEnvFile(filePath);
    }
  }
}

async function main() {
  loadLocalEnv();
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.error("Missing DATABASE_URL in environment or .env.local");
    process.exit(1);
  }

  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await pool.query("CREATE EXTENSION IF NOT EXISTS vector;");
    const db = drizzle(pool);
    await migrate(db, { migrationsFolder: join(process.cwd(), "drizzle") });
    console.log("Drizzle migrations applied successfully.");
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(
    "Migration failed:",
    err instanceof Error ? err.message : String(err),
  );
  process.exit(1);
});
