const apiBase = (import.meta.env.VITE_WALLET_AUTH_URL || (import.meta.env.PROD || import.meta.env.VERCEL === "1" ? "/api/auth" : "")).replace(/\/$/, "");
export const profileBackendConfigured = Boolean(apiBase);

const localKey = (wallet) => `inst:profile:${wallet.toLowerCase()}`;

async function readJson(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

async function createSession(address, signer, chainId) {
  const challenge = await readJson(await fetch(`${apiBase}/challenge`, {
    method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
    body: JSON.stringify({ address, chainId }),
  }));
  const signature = await signer.signMessage(challenge.message);
  await readJson(await fetch(`${apiBase}/verify`, {
    method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
    body: JSON.stringify({ address, signature }),
  }));
  return { authenticated: true };
}

export async function loadWalletProfile(address, signer, chainId) {
  if (!profileBackendConfigured) {
    let profile = null;
    try { profile = JSON.parse(localStorage.getItem(localKey(address)) || "null"); } catch { /* use onboarding */ }
    return { profile, session: null, mode: "local", notice: "Vercel database is not connected. This profile is stored in this browser only." };
  }
  if (!signer) throw new Error("Your wallet is connected, but could not sign the secure login message.");
  const session = await createSession(address, signer, chainId);
  const result = await readJson(await fetch("/api/profile", { credentials: "same-origin", cache: "no-store" }));
  const profile = result.profile || null;
  if (profile && profile.walletAddress.toLowerCase() !== address.toLowerCase()) throw new Error("The saved profile does not match the connected wallet.");
  return { profile, session, mode: "vercel", notice: "Wallet verified. Profile connected to the Vercel database." };
}

export async function saveWalletProfile(address, role, session, currentProfile = null) {
  const existing = (() => { try { return JSON.parse(localStorage.getItem(localKey(address)) || "null"); } catch { return null; } })();
  const registeredRole = currentProfile?.role || existing?.role;
  if (registeredRole && registeredRole !== role) {
    throw new Error(`This wallet is registered as a ${registeredRole}. Use its ${registeredRole} portal, or connect a different wallet.`);
  }
  const profile = { walletAddress: address.toLowerCase(), role, roles: [role] };
  if (profileBackendConfigured && session?.authenticated) {
    const result = await readJson(await fetch("/api/profile", {
      method: "PUT", credentials: "same-origin", headers: { "content-type": "application/json" },
      body: JSON.stringify({ role }),
    }));
    return { ...result.profile, mode: "vercel" };
  }
  const localProfile = { ...profile, createdAt: existing?.createdAt || new Date().toISOString() };
  localStorage.setItem(localKey(address), JSON.stringify(localProfile));
  return { ...localProfile, mode: "local" };
}

export async function signOutWalletProfile() {
  if (!profileBackendConfigured) return;
  await fetch(`${apiBase}/logout`, { method: "POST", credentials: "same-origin" }).catch(() => {});
}
