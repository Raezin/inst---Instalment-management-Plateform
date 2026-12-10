const { createHmac, timingSafeEqual } = require("node:crypto");
const { ethers } = require("ethers");

const COOKIE = "inst_session";
const SESSION_SECONDS = 7 * 24 * 60 * 60;

function json(res, status, data) {
  res.setHeader("Cache-Control", "no-store");
  res.status(status).json(data);
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const forwardedHost = req.headers["x-forwarded-host"] || req.headers.host || "";
  try { return new URL(origin).host.toLowerCase() === String(forwardedHost).split(",")[0].trim().toLowerCase(); }
  catch { return false; }
}

function issueSession(res, walletAddress) {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("Set AUTH_SECRET to a random value of at least 32 characters in Vercel environment variables.");
  const payload = Buffer.from(JSON.stringify({ sub: walletAddress, exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS })).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${COOKIE}=${payload}.${signature}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_SECONDS}${secure}`);
}

function clearSession(res) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

function readSession(req) {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) return null;
  const token = String(req.headers.cookie || "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  if (!token) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  const expected = createHmac("sha256", secret).update(payload).digest();
  let actual;
  try { actual = Buffer.from(signature, "base64url"); } catch { return null; }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const value = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!ethers.isAddress(value.sub) || Number(value.exp) <= Math.floor(Date.now() / 1000)) return null;
    return ethers.getAddress(value.sub).toLowerCase();
  } catch { return null; }
}

module.exports = { clearSession, issueSession, json, readSession, sameOrigin };
