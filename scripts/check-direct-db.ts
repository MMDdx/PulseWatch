import "dotenv/config";
import { Pool } from "pg";

const connectionString = process.env.DIRECT_URL;

if (!connectionString) {
  throw new Error("DIRECT_URL is not configured.");
}

const pool = new Pool({
  connectionString,
  connectionTimeoutMillis: 15000,
  max: 1,
});

try {
  const result = await pool.query(`
    SELECT
      current_database() AS database,
      current_user AS username,
      NOW() AS server_time
  `);

  console.log("PostgreSQL connection successful!");
  console.log(result.rows[0]);
} catch (error) {
  console.error("PostgreSQL connection failed:");

  if (error instanceof Error) {
    console.error(error.message);
  } else {
    console.error(error);
  }

  process.exitCode = 1;
} finally {
  await pool.end();
}
