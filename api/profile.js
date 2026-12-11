const { ethers } = require("ethers");
const { getDatabase } = require("../server/database");
const { json, readSession, sameOrigin } = require("../server/session");

const selectProfile = (rows) => rows.length ? {
  walletAddress: rows[0].wallet_address,
  role: rows[0].role,
  roles: [rows[0].role],
  createdAt: rows[0].created_at,
  updatedAt: rows[0].updated_at,
} : null;

module.exports = async function profile(req, res) {
  if (!sameOrigin(req)) return json(res, 403, { error: "Cross-origin requests are not allowed." });
  const wallet = readSession(req);
  if (!wallet) return json(res, 401, { error: "Sign in with your wallet to access this profile." });
  if (req.method !== "GET" && req.method !== "PUT") return json(res, 405, { error: "Use GET or PUT." });

  try {
    const sql = await getDatabase();
    if (req.method === "GET") {
      const rows = await sql`SELECT wallet_address, role, roles, created_at, updated_at
        FROM wallet_profiles WHERE wallet_address = ${wallet} LIMIT 1`;
      return json(res, 200, { profile: selectProfile(rows) });
    }

    const { role } = req.body || {};
    if (!['buyer', 'seller'].includes(role)) {
      return json(res, 400, { error: "Choose a buyer or seller workspace." });
    }
    const rows = await sql`INSERT INTO wallet_profiles (wallet_address, role, roles)
      VALUES (${wallet}, ${role}, ARRAY[${role}]::TEXT[])
      ON CONFLICT (wallet_address) DO UPDATE SET roles = ARRAY[wallet_profiles.role]::TEXT[], updated_at = NOW()
      WHERE wallet_profiles.role = EXCLUDED.role
      RETURNING wallet_address, role, roles, created_at, updated_at`;
    if (!rows.length) {
      const existing = await sql`SELECT wallet_address, role, roles, created_at, updated_at
        FROM wallet_profiles WHERE wallet_address = ${wallet} LIMIT 1`;
      const profile = selectProfile(existing);
      if (!profile) return json(res, 409, { error: "A profile already exists for this wallet. Reload and sign in again." });
      return json(res, 409, {
        error: `This wallet is registered as a ${profile.role}. It can only use the ${profile.role} portal.`,
        profile,
      });
    }
    return json(res, 200, { profile: selectProfile(rows) });
  } catch (error) {
    console.error("Wallet profile request failed", error);
    return json(res, 500, { error: error.message || "The Vercel profile store is unavailable." });
  }
};
