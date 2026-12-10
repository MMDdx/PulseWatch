import "dotenv/config";
import { Pool } from "pg";

const pool = new Pool({
  connectionString: process.env.DIRECT_URL,
  connectionTimeoutMillis: 15000,
  max: 1,
});

try {
  const migration = await pool.query(
    `
      SELECT migration_name, finished_at, rolled_back_at
      FROM "_prisma_migrations"
      WHERE migration_name = $1
    `,
    ["20261210155652_add_incident_acknowledgement"],
  );

  const columns = await pool.query(`
    SELECT column_name, data_type, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'Incident'
      AND column_name IN (
        'acknowledgedAt',
        'acknowledgedById'
      )
    ORDER BY column_name
  `);

  console.log("Migration record:");
  console.log(migration.rows);

  console.log("\nAcknowledgment columns:");
  console.log(columns.rows);

  const applied =
    migration.rows.length === 1 &&
    migration.rows[0].finished_at !== null &&
    migration.rows[0].rolled_back_at === null;

  const columnsExist = columns.rows.length === 2;

  console.log(
    "\nMigration verification:",
    applied && columnsExist ? "SUCCESS" : "NEEDS INVESTIGATION",
  );
} catch (error) {
  console.error("Verification failed:", error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
