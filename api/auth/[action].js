const { randomBytes } = require("node:crypto");
const { ethers } = require("ethers");
const { getDatabase } = require("../../server/database");
const { clearSession, issueSession, json, sameOrigin } = require("../../server/session");

module.exports = async function walletAuth(req, res, forcedAction = null) {
  if (!sameOrigin(req)) return json(res, 403, { error: "Cross-origin requests are not allowed." });
  const action = forcedAction || (Array.isArray(req.query.action) ? req.query.action[0] : req.query.action);
  if (action === "logout") {
    if (req.method !== "POST") return json(res, 405, { error: "Use POST." });
    clearSession(res);
    return json(res, 200, { authenticated: false });
  }
  if (req.method !== "POST") return json(res, 405, { error: "Use POST." });

  const { address, chainId, signature } = req.body || {};
  if (!ethers.isAddress(address || "")) return json(res, 400, { error: "A valid wallet address is required." });
  const wallet = ethers.getAddress(address).toLowerCase();

  try {
    const sql = await getDatabase();
    if (action === "challenge") {
      const numericChainId = Number(chainId);
      if (!Number.isSafeInteger(numericChainId) || numericChainId < 1) return json(res, 400, { error: "A valid chain ID is required." });
      const nonce = randomBytes(24).toString("hex");
      const message = `Sign in to inst\n\nWallet: ${wallet}\nChain ID: ${numericChainId}\nNonce: ${nonce}`;
      await sql`INSERT INTO wallet_challenges (wallet_address, message, nonce, chain_id, expires_at)
        VALUES (${wallet}, ${message}, ${nonce}, ${numericChainId}, NOW() + INTERVAL '5 minutes')
        ON CONFLICT (wallet_address) DO UPDATE SET message = EXCLUDED.message, nonce = EXCLUDED.nonce,
          chain_id = EXCLUDED.chain_id, expires_at = EXCLUDED.expires_at, created_at = NOW()`;
      return json(res, 200, { message });
    }
    if (action === "verify") {
      if (typeof signature !== "string") return json(res, 400, { error: "A wallet signature is required." });
      const rows = await sql`DELETE FROM wallet_challenges WHERE wallet_address = ${wallet}
        AND expires_at > NOW() RETURNING message, chain_id`;
      if (!rows.length) return json(res, 401, { error: "Login challenge expired. Reconnect your wallet and try again." });
      let signer;
      try { signer = ethers.verifyMessage(rows[0].message, signature).toLowerCase(); }
      catch { return json(res, 401, { error: "That wallet signature is invalid." }); }
      if (signer !== wallet) return json(res, 401, { error: "That signature does not match the connected wallet." });
      issueSession(res, wallet);
      return json(res, 200, { authenticated: true });
    }
    return json(res, 404, { error: "Unknown wallet authentication action." });
  } catch (error) {
    console.error("Wallet authentication failed", error);
    return json(res, 500, { error: error.message || "Wallet sign-in could not be completed." });
  }
};
