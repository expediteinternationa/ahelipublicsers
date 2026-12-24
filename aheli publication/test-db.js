require("dotenv").config();

const { Pool } = require("pg");

async function checkPostgreSQL() {
  if (!process.env.DATABASE_URL) {
    throw new Error("Set DATABASE_URL before checking the PostgreSQL connection.");
  }

  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const result = await pool.query(`
      SELECT current_database() AS database, version()
    `);
    console.log("Connected to PostgreSQL.");
    console.log("Database:", result.rows[0].database);
    console.log("Version:", result.rows[0].version);
    const tables = await pool.query(`
      SELECT tablename
      FROM pg_tables
      WHERE schemaname = 'public'
      ORDER BY tablename
    `);
    console.log("Existing tables:", tables.rows.map((row) => row.tablename));
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  checkPostgreSQL().catch((error) => {
    console.error("PostgreSQL connection failed:", error.message);
    process.exitCode = 1;
  });
}
