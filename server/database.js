const { neon } = require("@neondatabase/serverless");

let schemaPromise;

async function getDatabase() {
  if (!process.env.DATABASE_URL) throw new Error("The Vercel database is not configured. Connect Neon Postgres and add DATABASE_URL.");
  const sql = neon(process.env.DATABASE_URL);
  schemaPromise ||= Promise.all([
    sql`CREATE TABLE IF NOT EXISTS wallet_profiles (
      wallet_address TEXT PRIMARY KEY,
      role TEXT NOT NULL CHECK (role IN ('buyer', 'seller')),
      roles TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    sql`CREATE TABLE IF NOT EXISTS wallet_challenges (
      wallet_address TEXT PRIMARY KEY,
      message TEXT NOT NULL,
      nonce TEXT NOT NULL,
      chain_id INTEGER NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
  ]).catch((error) => { schemaPromise = null; throw error; });
  await schemaPromise;
  return sql;
}

module.exports = { getDatabase };
