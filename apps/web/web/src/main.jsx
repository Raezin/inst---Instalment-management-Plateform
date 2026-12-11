import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ethers } from "ethers";
import { loadWalletProfile, profileBackendConfigured, saveWalletProfile, signOutWalletProfile } from "./profileStore.js";

const ZERO = ethers.ZeroAddress;
const short = (a = "") => a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—";
const score = (n) => (Number(n) / 100).toFixed(1);
const amount = (v, dec = 18) => Number(ethers.formatUnits(v ?? 0n, dec)).toLocaleString(undefined, { maximumFractionDigits: 2 });
const units = (v, dec = 18) => ethers.parseUnits(String(v || 0), dec);
const dayText = (sec, day = 86400) => {
  const d = Number(sec) / day;
  if (d < 1) return `${Math.max(1, Math.round(d * 24))} hours`;
  const n = Math.abs(d - Math.round(d)) < .05 ? String(Math.round(d)) : d.toFixed(1);
  return `${n} ${Math.round(d) === 1 && Math.abs(d - 1) < .05 ? "day" : "days"}`;
};
const relative = (ts, now, day) => {
  const diff = Number(ts) - Number(now);
  if (Math.abs(diff) < day * .05) return "now";
  return diff > 0 ? `in ${dayText(diff, day)}` : `${dayText(-diff, day)} ago`;
};

function App() {
  const [env, setEnv] = useState(null);
  const [bootError, setBootError] = useState("");
  const [account, setAccount] = useState("");
  const [signer, setSigner] = useState(null);
  const [devAccounts, setDevAccounts] = useState([]);
  const [page, setPage] = useState("customer");
  const [invoiceRoute, setInvoiceRoute] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [agentEvents, setAgentEvents] = useState(() => {
    try { return JSON.parse(localStorage.getItem("inst:agent-events") || "[]"); } catch { return []; }
  });
  const agentEventsRef = useRef(agentEvents);
  const profileAttemptRef = useRef(new Map());
  const [agentOpen, setAgentOpen] = useState(false);
  const [profile, setProfile] = useState(null);
  const [profileSession, setProfileSession] = useState(null);
  const [profileMode, setProfileMode] = useState("local");
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileRetry, setProfileRetry] = useState(0);
  const [confirmAction, setConfirmAction] = useState(null);
  const [now, setNow] = useState(Math.floor(Date.now() / 1000));

  const notify = useCallback((message, kind = "info", hash = "") => {
    const event = { id: `${Date.now()}-${Math.random()}`, message, kind, hash, at: Date.now() };
    const next = [...agentEventsRef.current, event].slice(-40);
    agentEventsRef.current = next;
    setAgentEvents(next);
    try { localStorage.setItem("inst:agent-events", JSON.stringify(next)); } catch { /* the in-memory activity feed still works */ }
  }, []);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const cfg = await (await fetch("/config.json")).json();
        if (cfg.error) throw new Error(cfg.error);
        const rpc = new ethers.JsonRpcProvider(cfg.chain.rpc, cfg.chain.id, { staticNetwork: true });
        const contracts = {};
        for (const [key, address] of Object.entries(cfg.addresses)) contracts[key] = new ethers.Contract(address, cfg.abis[key], rpc);
        const [dec, day, minStake, ...tiers] = await Promise.all([
          contracts.token.decimals(), contracts.trust.DAY(), contracts.merchants.MIN_STAKE(),
          ...[1, 2, 3, 4].map((tier) => contracts.manager.tierParams(tier)),
        ]);
        const config = { cfg, rpc, contracts, dec: Number(dec), day: Number(day), minStake, tiers: [null, ...tiers] };
        if (!live) return;
        setEnv(config);
        if (cfg.chain.dev) {
          const accounts = await rpc.send("eth_accounts", []);
          if (live) {
            setDevAccounts(accounts.slice(0, 10));
            if (accounts.length > 1) {
              setAccount(accounts[1]);
              setSigner(await rpc.getSigner(1));
            }
          }
        }
      } catch (error) { if (live) setBootError(error.message || "Could not load the chain configuration."); }
    })();
    return () => { live = false; };
  }, []);

  useEffect(() => {
    const route = () => {
      const hash = location.hash.slice(1);
      const invoice = hash.match(/^invoice=(\d+)$/);
      const next = hash === "buy" ? "customer" : hash === "sell" ? "seller" : hash;
      const requestedRole = (invoice || next === "customer") ? "buyer" : next === "seller" ? "seller" : "";

      if (profile && requestedRole && requestedRole !== profile.role) {
        const home = profile.role === "seller" ? "seller" : "customer";
        setInvoiceRoute("");
        setPage(home);
        history.replaceState(null, "", `#${home}`);
        notify(`This wallet is registered for the ${profile.role} portal only.`, "error");
        return;
      }

      if (invoice) { setInvoiceRoute(invoice[1]); setPage("customer"); return; }
      setInvoiceRoute("");
      if (["customer", "seller", "pool", "activity"].includes(next)) setPage(next);
    };
    route();
    window.addEventListener("hashchange", route);
    return () => window.removeEventListener("hashchange", route);
  }, [profile, notify]);

  useEffect(() => {
    if (!account || !env) { setProfile(null); setProfileSession(null); setProfileLoading(false); return undefined; }
    let active = true;
    setProfileLoading(true);
    setProfileError("");
    const walletKey = account.toLowerCase();
    let attempt = profileAttemptRef.current.get(walletKey);
    if (!attempt) {
      attempt = loadWalletProfile(account, signer, env.cfg.chain.id);
      profileAttemptRef.current.set(walletKey, attempt);
    }
    attempt
      .then(({ profile: saved, session, mode, notice }) => {
        if (!active) return;
        setProfile(saved);
        setProfileSession(session);
        setProfileMode(mode);
        if (saved) {
          const home = saved.role === "seller" ? "seller" : "customer";
          if (!location.hash.startsWith("#invoice=")) setPage(home);
        }
        if (notice) notify(notice, "info");
      })
      .catch((error) => {
        if (!active) return;
        setProfile(null);
        setProfileSession(null);
        setProfileError(error.message || "Could not load this wallet profile.");
        notify(error.message || "Could not verify wallet login.", "error");
      })
      .finally(() => {
        if (profileAttemptRef.current.get(walletKey) === attempt) profileAttemptRef.current.delete(walletKey);
        if (active) setProfileLoading(false);
      });
    return () => { active = false; };
  }, [account, signer, env, profileRetry, notify]);

  useEffect(() => {
    if (!env) return undefined;
    let alive = true;
    const update = async () => {
      try {
        const block = await env.rpc.send("eth_getBlockByNumber", ["pending", false]);
        if (alive && block?.timestamp) setNow(parseInt(block.timestamp, 16));
      } catch { /* the latest block remains a useful fallback */ }
    };
    update();
    const timer = setInterval(update, 4000);
    return () => { alive = false; clearInterval(timer); };
  }, [env, refreshKey]);

  useEffect(() => {
    if (!env || env.cfg.chain.dev || !window.ethereum?.on) return undefined;
    const onAccountsChanged = async (accounts) => {
      if (!accounts.length) { setAccount(""); setSigner(null); setProfile(null); setProfileSession(null); void signOutWalletProfile(); return; }
      try { const provider = new ethers.BrowserProvider(window.ethereum); setSigner(await provider.getSigner()); setAccount(accounts[0]); setRefreshKey((key) => key + 1); }
      catch (error) { notify(friendlyError(error), "error"); }
    };
    const onChainChanged = () => window.location.reload();
    window.ethereum.on("accountsChanged", onAccountsChanged);
    window.ethereum.on("chainChanged", onChainChanged);
    return () => { window.ethereum.removeListener?.("accountsChanged", onAccountsChanged); window.ethereum.removeListener?.("chainChanged", onChainChanged); };
  }, [env, notify]);

  const setRoute = (next) => {
    const requestedRole = next === "seller" ? "seller" : next === "customer" ? "buyer" : "";
    if (profile && requestedRole && profile.role !== requestedRole) {
      notify(`This wallet is registered for the ${profile.role} portal only.`, "error");
      return;
    }
    setPage(next);
    setInvoiceRoute("");
    history.replaceState(null, "", `#${next}`);
  };

  const connect = async () => {
    try {
      if (!window.ethereum) throw new Error("Install a browser wallet to connect.");
      const firstProvider = new ethers.BrowserProvider(window.ethereum);
      await firstProvider.send("eth_requestAccounts", []);
      const wanted = `0x${env.cfg.chain.id.toString(16)}`;
      const current = await firstProvider.send("eth_chainId", []);
      if (current.toLowerCase() !== wanted.toLowerCase()) {
        try { await firstProvider.send("wallet_switchEthereumChain", [{ chainId: wanted }]); }
        catch {
          await firstProvider.send("wallet_addEthereumChain", [{ chainId: wanted, chainName: env.cfg.chain.name, rpcUrls: [env.cfg.chain.rpc], nativeCurrency: { name: env.cfg.chain.currency, symbol: env.cfg.chain.currency, decimals: 18 }, blockExplorerUrls: env.cfg.chain.explorer ? [env.cfg.chain.explorer] : [] }]);
        }
      }
      const provider = new ethers.BrowserProvider(window.ethereum);
      const nextSigner = await provider.getSigner();
      setSigner(nextSigner); setAccount(await nextSigner.getAddress());
      notify("Wallet connected.", "success");
    } catch (error) { notify(friendlyError(error), "error"); }
  };

  const disconnect = () => {
    void signOutWalletProfile();
    setAccount(""); setSigner(null); setProfile(null); setProfileSession(null);
    setProfileError(""); setPage("customer"); setInvoiceRoute("");
    history.replaceState(null, "", location.pathname);
  };

  const selectDevAccount = async (index) => {
    const next = await env.rpc.getSigner(Number(index));
    setSigner(next); setAccount(devAccounts[Number(index)]);
  };

  const send = async (contractKey, method, args = []) => {
    if (!signer) throw new Error("Connect a wallet first.");
    const contract = env.contracts[contractKey].connect(signer);
    const gas = await contract[method].estimateGas(...args);
    const tx = await contract[method](...args, { gasLimit: gas * 3n / 2n + 60000n });
    notify("Waiting for confirmation…", "info", tx.hash);
    const receipt = await tx.wait();
    setRefreshKey((key) => key + 1);
    return receipt;
  };

  const approve = async (spender, needed) => {
    const current = await env.contracts.token.allowance(account, spender);
    if (current < needed) await send("token", "approve", [spender, needed]);
  };

  const act = async (label, operation) => {
    if (busy) return;
    setBusy(true);
    try { const result = await operation(); notify(label, "success", result?.hash || ""); }
    catch (error) { console.error(error); notify(friendlyError(error), "error"); }
    finally { setBusy(false); setRefreshKey((key) => key + 1); }
  };

  const chooseRole = async (role) => {
    setProfileSaving(true);
    try {
      const saved = await saveWalletProfile(account, role, profileSession);
      setProfile(saved);
      setProfileMode(saved.mode || profileMode);
      setPage(role === "seller" ? "seller" : "customer");
      setInvoiceRoute("");
      history.replaceState(null, "", role === "seller" ? "#seller" : "#customer");
      notify(role === "seller" ? "Seller workspace ready." : "Buyer workspace ready.", "success");
    } catch (error) {
      setProfileError(error.message || "Could not save this profile.");
      notify(error.message || "Could not save this profile.", "error");
    } finally { setProfileSaving(false); }
  };

  const retryProfile = () => { setProfileError(""); setProfileRetry((key) => key + 1); };

  if (!account && !invoiceRoute) return <LandingPage env={env} onConnect={connect} loading={!env && !bootError} error={bootError} />;
  if (bootError) return <div className="boot-error"><div className="brand"><span className="brand-mark"/> inst</div><h1>Can’t reach the Pay Later contracts</h1><p>{bootError}</p><p className="muted">Start the configured chain and check the local deployment file, then reload this page.</p></div>;
  if (!env) return <div className="boot-loading"><span className="brand-mark"/><span>Preparing your workspace…</span></div>;
  if (account && profileLoading) return <ProfileLoadingPage account={account} />;
  if (account && !profile) return <RoleOnboarding account={account} error={profileError} saving={profileSaving} blocked={Boolean(profileError && profileBackendConfigured)} onRetry={retryProfile} onChoose={chooseRole} />;

  const pageTabs = [
    { id: profile?.role === "seller" ? "seller" : "customer", label: profile?.role === "seller" ? "Seller portal" : "Buyer portal", icon: "01" },
    { id: "pool", label: "Pool", icon: "02" }, { id: "activity", label: "Activity", icon: "03" },
  ];
  const portalHome = profile?.role === "seller" ? "seller" : "customer";
  const visiblePage = page === "seller" && profile?.role === "buyer" ? "customer" : page === "customer" && profile?.role === "seller" ? "seller" : page;
  const pageName = visiblePage === "customer" ? "Buyer" : visiblePage === "seller" ? "Seller" : visiblePage === "pool" ? "Pool" : "Activity";
  const accountControl = env.cfg.chain.dev
    ? <select id="acctSel" aria-label="Account" value={Math.max(0, devAccounts.indexOf(account))} disabled={!devAccounts.length} onChange={(e) => selectDevAccount(e.target.value)}>{devAccounts.map((a, i) => <option value={i} key={a}>Account {i} · {short(a)}</option>)}</select>
    : account ? <div className="wallet-controls"><button className="wallet-chip" onClick={connect} title="Reconnect wallet"><span className="wallet-dot"/>{short(account)}</button><button className="logout-chip" onClick={disconnect}>Log out</button></div>
      : <button className="btn connect-button" id="connect" onClick={connect}>Connect wallet</button>;

  return <div className="app">
    <aside className="rail">
      <a className="brand" href={`#${portalHome}`} onClick={(e) => { e.preventDefault(); setRoute(portalHome); }}><span className="brand-mark"/><span>inst</span></a>
      <div className="nav-group-label">YOUR PORTAL</div>
      <nav id="nav" aria-label="Portal and account tools">
        {pageTabs.map((item) => <button key={item.id} data-tab={item.id === "pool" ? "lend" : item.id} aria-current={visiblePage === item.id ? "page" : undefined} onClick={() => setRoute(item.id)}><span className="nav-icon">{item.icon}</span><span>{item.label}</span></button>)}
      </nav>
      <div className="nav-group-label nav-tools-label">TOOLS</div>
      {env.cfg.chain.dev && <DevClock env={env} now={now} onWarp={() => setRefreshKey((key) => key + 1)} />}
      <div className="rail-foot">{env.cfg.demo ? "Demo clock · test tokens" : "Testnet · no real funds"}</div>
    </aside>
    <main>
      <header className="top">
        <div className="top-context"><div className="netchip" id="netchip"><span className="dot"/>{env.cfg.chain.name}{env.cfg.demo ? " · demo clock" : ""}</div><span className="top-page">{pageName} workspace</span></div>
        <div className="top-right"><span className={`portal-chip ${profile?.role || "buyer"}`}>{profile?.role === "seller" ? "SELLER PORTAL" : "BUYER PORTAL"}</span><div id="acct">{accountControl}</div>{account && <Balance env={env} account={account} send={send} act={act} refreshKey={refreshKey}/>}</div>
      </header>
      <div id="view" className="view" aria-live="polite">
        {visiblePage === "customer" && <CustomerPage env={env} account={account} now={now} refreshKey={refreshKey} act={act} send={send} approve={approve} startInvoice={invoiceRoute} busy={busy} />}
        {visiblePage === "seller" && <SellerPage env={env} account={account} now={now} refreshKey={refreshKey} act={act} send={send} approve={approve} busy={busy} requestConfirm={setConfirmAction} />}
        {visiblePage === "pool" && <PoolPage env={env} account={account} refreshKey={refreshKey} act={act} send={send} approve={approve} busy={busy} />}
        {visiblePage === "activity" && <ActivityPage env={env} account={account} refreshKey={refreshKey} />}
      </div>
    </main>
    {account && <AgentDock account={account} page={visiblePage} events={agentEvents} open={agentOpen} onToggle={() => setAgentOpen((value) => !value)} onNavigate={setRoute} explorer={env.cfg.chain.explorer} />}
    {confirmAction && <ConfirmDialog action={confirmAction} onClose={() => setConfirmAction(null)} onConfirm={() => { const action = confirmAction.run; setConfirmAction(null); action(); }} />}
  </div>;
}

function LandingPage({ env, onConnect, loading, error }) {
  const chainName = env?.cfg?.chain?.name || "QDay Aevum Testnet";
  const disabled = Boolean(loading || error || !env);
  const visualRef = useRef(null);
  useEffect(() => {
    const visual = visualRef.current;
    if (!visual || !window.matchMedia("(pointer: fine)").matches || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
    const move = (event) => {
      const bounds = visual.getBoundingClientRect();
      const x = Math.max(-1, Math.min(1, (event.clientX - bounds.left - bounds.width / 2) / (bounds.width / 2)));
      const y = Math.max(-1, Math.min(1, (event.clientY - bounds.top - bounds.height / 2) / (bounds.height / 2)));
      visual.style.setProperty("--tilt-x", `${x * 8}deg`);
      visual.style.setProperty("--tilt-y", `${y * -6}deg`);
      visual.style.setProperty("--card-x", `${x * 12}px`);
      visual.style.setProperty("--card-y", `${y * 8}px`);
      visual.style.setProperty("--card-x-neg", `${x * -12}px`);
      visual.style.setProperty("--card-y-neg", `${y * -8}px`);
      visual.style.setProperty("--pointer-x", `${50 + x * 13}%`);
      visual.style.setProperty("--pointer-y", `${50 + y * 13}%`);
    };
    const reset = () => {
      visual.style.setProperty("--tilt-x", "0deg");
      visual.style.setProperty("--tilt-y", "0deg");
      visual.style.setProperty("--card-x", "0px");
      visual.style.setProperty("--card-y", "0px");
      visual.style.setProperty("--card-x-neg", "0px");
      visual.style.setProperty("--card-y-neg", "0px");
      visual.style.setProperty("--pointer-x", "50%");
      visual.style.setProperty("--pointer-y", "50%");
    };
    visual.addEventListener("pointermove", move);
    visual.addEventListener("pointerleave", reset);
    return () => { visual.removeEventListener("pointermove", move); visual.removeEventListener("pointerleave", reset); };
  }, []);
  return <div className="landing-page">
    <header className="landing-nav"><a className="landing-brand" href="#top"><span className="brand-mark"/>inst<span className="brand-divider"/>PAY LATER PROTOCOL</a><nav><a href="#how-it-works">How it works</a><a href="#for-business">For business</a><button className="btn landing-connect" disabled={disabled} onClick={onConnect}>{loading ? "Preparing network…" : error ? "Network unavailable" : "Connect wallet"} <span>↗</span></button></nav></header>
    <main id="top" className="landing-main">
      <section className="landing-hero">
        <div className="landing-copy"><span className="landing-kicker"><i/> A CLEARER WAY TO PAY ON AEVUM</span><h1>Big plans.<br/><em>Smaller payments.</em></h1><p>Instalments with the terms in the open. Buyers get room to pay over time, sellers get paid up front, and every step stays visible on-chain.</p>{error && <div className="landing-network-error">Network setup needs attention. {error}<button onClick={() => window.location.reload()}>Retry ↻</button></div>}<div className="landing-actions"><button className="btn landing-connect" disabled={disabled} onClick={onConnect}>{loading ? "Preparing network…" : error ? "Network unavailable" : "Connect wallet"} <span>↗</span></button><a className="landing-secondary" href="#how-it-works">Explore how it works <span>↓</span></a></div><div className="landing-proof"><span><b>01</b> Buyer-first plans</span><span><b>02</b> Seller-set terms</span><span><b>03</b> On-chain receipts</span></div></div>
        <div className="landing-visual" ref={visualRef} aria-hidden="true"><div className="visual-orbit orbit-one"/><div className="visual-orbit orbit-two"/><div className="visual-halo"/><div className="visual-core"><span className="core-caption">PURCHASE TOTAL</span><strong>240<span>.00</span></strong><small>tUSD8</small><div className="core-divider"/><div className="core-plan"><span><i/> 4 scheduled payments</span><b>60.00 <small>each</small></b></div></div><div className="float-card card-trust"><span className="float-icon">✳</span><div><small>TRUST TIER</small><b>Flexible checkout</b></div><span className="float-status">VERIFIED</span></div><div className="float-card card-payout"><span className="float-icon payout-icon">↗</span><div><small>SELLER PAYOUT</small><b>Settles at checkout</b></div><span className="payout-check">✓</span></div><div className="visual-spark spark-a"/><div className="visual-spark spark-b"/></div>
      </section>
      <section id="how-it-works" className="landing-flow"><div className="landing-section-heading"><span className="landing-kicker">ONE FLOW, TWO SIDES</span><h2>Fair terms for both sides.</h2><p>A predictable checkout for buyers. Reliable payouts and control for sellers.</p></div><div className="landing-role-grid"><article className="landing-role buyer-role"><span className="role-number">01 / BUYER</span><div className="role-illustration buyer-illustration"><span>↘</span><i/><b>pay in parts</b></div><h3>Keep your cash flow yours.</h3><p>Choose a plan your on-chain trust tier supports, see every due date before confirming, and build trust as you repay.</p><button disabled={disabled} onClick={onConnect} className="role-link">Open buyer workspace <span>↗</span></button></article><article id="for-business" className="landing-role seller-role"><span className="role-number">02 / SELLER</span><div className="role-illustration seller-illustration"><span>◈</span><i/><b>paid up front</b></div><h3>Sell with confidence.</h3><p>Set your terms, share a single-use invoice, and receive funds when the buyer checks out.</p><button disabled={disabled} onClick={onConnect} className="role-link">Open seller workspace <span>↗</span></button></article></div></section>
      <section className="landing-bottom"><div><span className="landing-kicker"><i/> {loading ? "CONNECTING TO NETWORK" : error ? "NETWORK NEEDS ATTENTION" : "NETWORK READY"}</span><h2>Start with your wallet.<br/><em>Stay in control.</em></h2><p>Connect to {chainName}. Your wallet approves every on-chain action.</p></div><button className="btn landing-connect" disabled={disabled} onClick={onConnect}>Enter inst <span>↗</span></button></section>
      <footer className="landing-footer"><span>© 2026 inst protocol</span><span>{chainName} · test tokens only</span><span>Clear terms. On-chain settlement.</span></footer>
    </main>
  </div>;
}

function ProfileLoadingPage({ account }) {
  return <div className="profile-gate"><span className="brand-mark"/><span className="landing-kicker">VERIFYING WALLET</span><h1>Preparing your workspace</h1><p>Confirm the gas-free sign-in request in your wallet to load your profile.</p><code>{short(account)}</code></div>;
}

function RoleOnboarding({ account, error, saving, blocked, onRetry, onChoose }) {
  return <div className="profile-gate role-gate"><a className="landing-brand" href="#"><span className="brand-mark"/>inst</a><span className="landing-kicker">YOUR WORKSPACE STARTS HERE</span><h1>Choose your portal</h1><p>This wallet can use one portal only. Choose carefully; use a different wallet if you need the other role.</p><div className="onboarding-address"><span className="wallet-dot"/>{short(account)}<span>CONNECTED</span></div>{error && <div className="profile-error"><b>We couldn’t verify your profile.</b><span>{error}</span>{blocked && <button className="btn quiet" onClick={onRetry}>Retry wallet sign-in</button>}</div>}<div className="role-choice-grid"><button disabled={saving || blocked} onClick={() => onChoose("buyer")}><span className="choice-icon">◉</span><small>PERSONAL CHECKOUT</small><b>I’m buying</b><span>Use the buyer portal for invoices, payment plans, due dates, and repayments.</span><i>Register as buyer ↗</i></button><button disabled={saving || blocked} onClick={() => onChoose("seller")}><span className="choice-icon seller-choice-icon">▣</span><small>MERCHANT PORTAL</small><b>I’m selling</b><span>Use the seller portal to register your business, issue invoices, and manage payouts.</span><i>Register as seller ↗</i></button></div><div className="profile-note">{saving ? "Saving your portal…" : "Your role is tied to this wallet and cannot be switched later."}</div>{!blocked && <div className="local-mode-note">Vercel database is not connected yet. This local demo saves the role in this browser only.</div>}</div>;
}

function AgentDock({ account, page, events, open, onToggle, onNavigate, explorer }) {
  const context = page === "seller"
    ? { label: "Seller actions", text: "I can guide you through invoice setup and seller controls. You approve every transaction in your wallet.", action: "Review invoices", target: "seller" }
    : page === "pool"
      ? { label: "Pool actions", text: "Review liquidity, utilization, and your withdrawable position. Deposits and withdrawals always need your wallet approval.", action: "Review pool", target: "pool" }
      : page === "activity"
        ? { label: "Activity guide", text: "On-chain receipts live in the activity view. App confirmations and errors stay in this feed.", action: "See buyer plans", target: "customer" }
        : { label: "Buyer actions", text: "I can guide you through payment plans and trust details. Payments always wait for your wallet approval.", action: "Review payment plans", target: "customer" };
  return <>
    {open && <aside className="agent-panel" aria-label="Inst deterministic agent"><header><span className="agent-avatar">✳</span><div><b>inst agent</b><small>RULE-BASED · ACTIVE</small></div><button aria-label="Close agent" onClick={onToggle}>×</button></header><div className="agent-context"><span className="agent-pulse"/><div><b>{context.label}</b><p>{context.text}</p><button className="agent-action" onClick={() => { onNavigate(context.target); if (context.target === page) document.getElementById(page === "seller" ? "mInvoices" : page === "pool" ? "lStats" : "plans")?.scrollIntoView({ behavior: "smooth", block: "start" }); }}>{context.action} <span>↗</span></button></div></div><div className="agent-log-heading"><span>RECENT UPDATES</span><small>{events.length}</small></div><div className="agent-log" aria-live="polite">{events.length ? [...events].reverse().slice(0, 12).map((event) => <article key={event.id} className={`agent-event ${event.kind}`}><i/><div><b>{event.message}</b><small>{new Date(event.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}{event.hash && <> · <a href={explorer ? `${explorer}/tx/${event.hash}` : undefined} target={explorer ? "_blank" : undefined} rel="noreferrer">View transaction ↗</a></>}</small></div></article>) : <div className="agent-empty">No updates yet. Actions and confirmations will appear here.</div>}</div><footer>Deterministic rules only. No AI. No transaction executes without wallet approval.</footer><span className="agent-wallet">MONITORING {short(account)}</span></aside>}
    <button className={`agent-launcher ${open ? "open" : ""}`} onClick={onToggle} aria-label={open ? "Close inst agent" : "Open inst agent"}><span>✳</span><b>Agent</b>{events.length > 0 && <i>{Math.min(events.length, 99)}</i>}</button>
  </>;
}

function ConfirmDialog({ action, onClose, onConfirm }) {
  return <div className="confirm-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="confirm-card" role="dialog" aria-modal="true" aria-labelledby="confirm-title"><span className="confirm-icon">!</span><span className="landing-kicker">REVIEW THIS ACTION</span><h2 id="confirm-title">{action.title}</h2><p>{action.message}</p><div><button className="btn quiet" onClick={onClose}>Keep account</button><button className="btn danger" onClick={onConfirm}>{action.label}</button></div></section></div>;
}

function DevClock({ env, now, onWarp }) {
  const warp = async (days) => { await env.rpc.send("evm_increaseTime", [Math.round(days * env.day) + 1]); await env.rpc.send("evm_mine", []); onWarp(); };
  return <div className="dev" id="dev"><div className="box"><span>Test clock · {new Date(now * 1000).toLocaleTimeString()}</span>{[1, 3, 8].map((n) => <button data-warp={n} className="btn quiet" key={n} onClick={() => warp(n)}>+{n} day{n > 1 ? "s" : ""}</button>)}</div></div>;
}

function Balance({ env, account, send, act, refreshKey }) {
  const [balance, setBalance] = useState(0n);
  useEffect(() => { let live = true; env.contracts.token.balanceOf(account).then((n) => live && setBalance(n)).catch(() => {}); return () => { live = false; }; }, [env, account, refreshKey]);
  return <div className="bal" id="bal"><b className="num">{amount(balance, env.dec)}</b> tUSD8{env.cfg.mockToken && <button id="faucet" className="btn quiet" onClick={() => act("1,000 test tUSD8 added.", () => send("token", "mint", [account, units(1000, env.dec)]))}>Get 1,000 test tUSD8</button>}</div>;
}

function friendlyError(error) {
  const text = [error?.reason, error?.shortMessage, error?.message].filter(Boolean).join(" · ");
      if (/user rejected|ACTION_REJECTED|denied/i.test(text)) return "Request cancelled in your wallet.";
  if (/insufficient funds for gas|doesn't have enough funds/i.test(text)) return "Not enough gas token in this wallet to pay network fees.";
  if (/ERC20InsufficientBalance/i.test(text)) return "Not enough tUSD8 in this wallet.";
  const match = text.match(/reason string '([^']+)'|execution reverted: ([^|]+)/i);
  return (match?.[1] || match?.[2] || text || "Something went wrong.").replace(/^(Mgr|Merchant|Pool|Trust|Agent): /, "").replace(/^./, (c) => c.toUpperCase()).slice(0, 200);
}

function SectionTitle({ eyebrow, title, children }) {
  return <div className="section-title"><div>{eyebrow && <div className="eyebrow">{eyebrow}</div>}<h2>{title}</h2></div>{children && <div>{children}</div>}</div>;
}

function ConnectCard({ title, text }) {
  return <div className="connect-state"><div className="connect-icon">↗</div><div><b>{title}</b><p className="small muted">{text}</p></div></div>;
}

function Stat({ label, value, detail }) {
  return <div className="stat"><b className="num">{value}</b><span>{label}</span>{detail && <small>{detail}</small>}</div>;
}

function TrustRuler({ trust, tiers }) {
  const pct = Math.min(100, Math.max(0, trust.score / 100));
  const bars = [40, 15, 15, 15, 15].map((w, i) => <div key={i} className={`band ${i === 0 ? "b0" : ""} ${i === trust.tier ? trust.tier !== trust.base ? "cap" : "on" : ""}`} style={{ flex: w }} />);
  const tierCards = [1, 2, 3, 4].map((i) => {
    const item = tiers[i];
    return <li key={i} className={i === trust.tier ? trust.tier !== trust.base ? "cap" : "on" : ""}><b>Tier {i}</b>{Number(item.maxN)} payments · {Number(item.maxTotalDays)} days · owe {amount(item.maxOutstanding)} · {Number(item.depositBps) / 100}% down</li>;
  });
  return <div className="trust" id="ruler">
    <div className="trust-head"><div className="score">{score(trust.score)}<small>of 100</small></div><div className="verdict">{trust.tier ? `Your tier allows up to ${Number(tiers[trust.tier].maxN)} payments over ${Number(tiers[trust.tier].maxTotalDays)} days, with ${amount(tiers[trust.tier].maxOutstanding)} owed at once.` : "Installments are locked for this wallet. Pay in full to keep building trust."}</div></div>
    <div className="ruler"><div className="bands">{bars}</div><div className="marker" style={{ left: `${pct}%` }}><span>{score(trust.score)}</span></div><div className="ticks"><span style={{ left: "0%" }}>0</span><span style={{ left: "40%" }}>40 unlocks</span><span style={{ left: "55%" }}>55</span><span style={{ left: "70%" }}>70</span><span style={{ left: "85%" }}>85</span><span style={{ left: "100%" }}>100</span></div></div>
    <ul className="tiers">{tierCards}</ul>
    {trust.strikes > 0 && <div className={`banner ${trust.strikes > 1 ? "bad" : "warn"}`}>{trust.strikes > 1 ? "Two defaults permanently block installment plans for this wallet." : "One default is on record. A second default permanently blocks installments."}</div>}
    {trust.mod !== 0 && <div className={`banner ${trust.mod < 0 ? "warn" : "good"}`}>Temporary advisor adjustment: {trust.mod > 0 ? "+" : ""}{(trust.mod / 100).toFixed(1)} points.</div>}
  </div>;
}

function CustomerPage({ env, account, now, refreshKey, act, send, approve, startInvoice, busy }) {
  const { contracts: C, cfg, dec, day, tiers } = env;
  const [trust, setTrust] = useState(null);
  const [plans, setPlans] = useState([]);
  const [invoiceText, setInvoiceText] = useState("");
  const [invoice, setInvoice] = useState(null);
  const [invoiceError, setInvoiceError] = useState("");
  const [draft, setDraft] = useState({ n: 3, gap: 1, down: 40 });
  const [preview, setPreview] = useState(null);
  const [loadingInvoice, setLoadingInvoice] = useState(false);

  const refresh = useCallback(async () => {
    if (!account) { setTrust(null); setPlans([]); return; }
    try {
      const [rawScore, strikes, started, effectiveTier, debt, outstanding, active] = await Promise.all([
        C.trust.scoreOf(account), C.trust.strikesOf(account), C.trust.plansStartedOf(account), C.manager.effectiveTier(account), C.manager.debt(account), C.manager.outstanding(account), C.manager.activePlans(account),
      ]);
      const base = Number(await C.trust.tierOf(rawScore));
      let mod = 0;
      try { const attestation = await C.agent.attestationOf(account); if (Number(attestation[1]) >= now) mod = Number(attestation[0]); } catch { /* advisor is optional */ }
      setTrust({ score: Number(rawScore), strikes: Number(strikes), started: Number(started), tier: Number(effectiveTier), base, debt, outstanding, active: Number(active), mod });
      const logs = await C.manager.queryFilter(C.manager.filters.PlanCreated(null, null, account), cfg.fromBlock);
      const cards = await Promise.all(logs.map(async (log) => {
        const id = Number(log.args.planId);
        const p = await C.manager.plans(id);
        const [due, dueAmount, fee, state] = await C.manager.nextDue(id);
        return { id, merchant: p.merchant, remaining: p.remaining, paid: Number(p.paid), count: Number(p.n), late: Number(p.lateCount), status: Number(p.status), due: Number(due), dueAmount, fee, state: Number(state) };
      }));
      setPlans(cards.reverse());
    } catch (error) { console.error(error); }
  }, [C, cfg.fromBlock, account, now]);

  useEffect(() => { refresh(); const timer = setInterval(refresh, 7000); return () => clearInterval(timer); }, [refresh, refreshKey]);

  const loadInvoice = async (idValue) => {
    const value = String(idValue || "").trim();
    if (!/^\d+$/.test(value)) { setInvoiceError("Enter the invoice number your seller shared."); setInvoice(null); return; }
    setLoadingInvoice(true); setInvoiceError("");
    try {
      const p = await C.manager.invoices(value);
      if (p.merchant === ZERO) throw new Error(`No invoice with number ${value}.`);
      setInvoice({ id: Number(value), merchant: p.merchant, buyer: p.buyer, price: p.price, expiry: Number(p.expiry), maxDays: Number(p.maxDays), used: p.used });
      setInvoiceText(value);
    } catch (error) { setInvoice(null); setInvoiceError(error.message || "Could not load that invoice."); }
    finally { setLoadingInvoice(false); }
  };

  useEffect(() => { if (startInvoice) loadInvoice(startInvoice); }, [startInvoice, C]);

  useEffect(() => {
    let live = true;
    (async () => {
      if (!invoice || !trust || trust.tier < 1 || invoice.maxDays === 0 || invoice.used) { setPreview(null); return; }
      try {
        const p = await C.manager.previewPlan(invoice.price, draft.n, draft.gap * day, draft.down * 100);
        const [deposit, financed, fee, feeBps, installment] = p;
        const P = tiers[trust.tier];
        const warnings = [];
        const allowed = Math.min(Number(P.maxTotalDays), invoice.maxDays);
        if (draft.n * draft.gap > allowed) warnings.push(`Total plan length is over your ${allowed} day limit for this seller.`);
        if (trust.outstanding + financed > P.maxOutstanding) warnings.push(`This would put you above your tier limit of ${amount(P.maxOutstanding, dec)} tUSD8.`);
        if (trust.active >= Number(P.maxActive)) warnings.push("You have reached the maximum number of open plans for your tier.");
        if (trust.started === 0 && financed > units(30, dec)) warnings.push("A first plan can finance at most 30 tUSD8. Increase the down payment.");
        if (fee >= financed) warnings.push("The seller fee would exceed the amount financed. Increase the down payment.");
        if (trust.debt > 0n) warnings.push("Repay your outstanding debt before starting an installment plan.");
        if (live) setPreview({ deposit, financed, fee, feeBps, installment, last: financed - installment * BigInt(draft.n - 1), warnings });
      } catch (error) { if (live) setPreview({ warnings: [friendlyError(error)] }); }
    })();
    return () => { live = false; };
  }, [C, invoice, trust, draft, day, dec, tiers]);

  const configurePlan = (key, value) => setDraft((current) => {
    const next = { ...current, [key]: Number(value) };
    if (key === "n" && invoice && trust?.tier) {
      const allowed = Math.min(Number(tiers[trust.tier].maxTotalDays), invoice.maxDays);
      next.gap = Math.min(next.gap, Math.max(1, Math.floor(allowed / next.n)));
    }
    return next;
  });

  const invoiceProblem = invoice && (invoice.used ? "This invoice has already been paid or cancelled." : invoice.expiry < now ? "This invoice has expired. Ask the seller for a new one." : invoice.buyer !== ZERO && account && invoice.buyer.toLowerCase() !== account.toLowerCase() ? "This invoice was issued to a different wallet." : "");

  const doFullPayment = () => act("Paid in full. Your trust score was updated.", async () => {
    await approve(cfg.addresses.manager, invoice.price);
    const receipt = await send("manager", "buyFull", [invoice.id]); setInvoice(null); setInvoiceText(""); history.replaceState(null, "", "#customer"); return receipt;
  });
  const doInstallments = () => act("Plan started. The seller has been paid.", async () => {
    const financed = invoice.price - (invoice.price * BigInt(draft.down * 100)) / 10000n;
    await approve(cfg.addresses.manager, invoice.price + financed / 10n);
    const receipt = await send("manager", "buyInstallments", [invoice.id, draft.n, draft.gap * day, draft.down * 100]); setInvoice(null); setInvoiceText(""); history.replaceState(null, "", "#customer"); return receipt;
  });

  return <>
    <section className="section buy-hero"><div className="eyebrow">CUSTOMER WORKSPACE <span className="live-mark"/> ON-CHAIN</div><h1>Pay over time.<br/><em>Keep the terms clear.</em></h1><p className="muted">Review an invoice, choose a schedule that fits, and see every payment before you commit. Paying on time builds your trust profile.</p><div className="hero-notes"><span><b>0%</b> buyer interest</span><span><b>Clear</b> payment schedule</span><span><b>On-chain</b> payment history</span></div>
      {account && trust ? <><div className="customer-summary"><div><span>YOUR TRUST SCORE</span><b>{score(trust.score)}<small> / 100</small></b></div><div><span>CURRENT TIER</span><b>{trust.tier ? `Tier ${trust.tier}` : "Full payment"}</b></div><div><span>OPEN PLANS</span><b>{trust.active}</b></div><div><span>AMOUNT OWED</span><b>{amount(trust.outstanding, dec)} <small>tUSD8</small></b></div></div><TrustRuler trust={trust} tiers={tiers}/><div id="debt">{trust.debt > 0n && <div className="banner bad"><b>Outstanding debt: {amount(trust.debt, dec)} tUSD8</b><p>Repay this balance before starting another plan. Full payment remains available.</p><button className="btn danger" disabled={busy} onClick={() => act("Debt repaid.", async () => { await approve(cfg.addresses.manager, trust.debt); return send("manager", "repayDebt", [account, trust.debt]); })}>Repay balance</button></div>}</div></> : account ? <div className="connect-state">Loading your on-chain customer profile…</div> : <ConnectCard title="Connect a wallet to unlock your customer dashboard" text="Load an invoice without connecting to review its price and seller. Connect to see your trust score, personal plan limits, payment schedule, and account activity."/>}
    </section>

    <div className="customer-grid">
      <section className="section customer-panel"><SectionTitle eyebrow="SECURE CHECKOUT" title="Pay an invoice"><span className="chip">One-time invoice</span></SectionTitle><p className="muted small">Paste the invoice number from your seller, or open the seller's direct link.</p>
        <form id="invForm" className="invoice-loader" onSubmit={(e) => { e.preventDefault(); loadInvoice(invoiceText); }}><input id="invId" inputMode="numeric" value={invoiceText} onChange={(e) => setInvoiceText(e.target.value)} placeholder="Invoice number" aria-label="Invoice number"/><button className="btn" disabled={loadingInvoice}>{loadingInvoice ? "Loading…" : "Review invoice"}</button></form>
        {invoiceError && <div className="banner warn">{invoiceError}</div>}
        {invoice && <div className="invoice-detail" id="invoice"><div className="invoice-detail-head"><div><div className="eyebrow">INVOICE #{invoice.id}</div><h3>Purchase summary</h3></div><span className={`chip ${invoiceProblem ? "warn" : "good"}`}>{invoiceProblem ? "Unavailable" : "Ready to review"}</span></div>
          <div className="invoice-facts"><div><span>Total price</span><b>{amount(invoice.price, dec)} tUSD8</b></div><div><span>Seller wallet</span><b>{short(invoice.merchant)}</b></div><div><span>Seller's longest plan</span><b>{invoice.maxDays ? dayText(invoice.maxDays * day, day) : "Full payment only"}</b></div><div><span>Invoice expiry</span><b>{relative(invoice.expiry, now, day)}</b></div></div>
          {invoiceProblem ? <div className="banner warn">{invoiceProblem}</div> : !account ? <ConnectCard title="Connect to choose your payment method" text="Your invoice is valid. Connect your wallet to see your personal terms and pay."/> : <>
            <div className="pay-option"><div><b>Pay in full</b><span>Pay the invoice now. No interest.</span></div><b>{amount(invoice.price, dec)} <small>tUSD8</small></b></div>
            <button id="buyFull" className="btn quiet full-width" disabled={busy} onClick={doFullPayment}>Pay in full</button>
            {invoice.maxDays === 0 || !trust?.tier ? <div className="banner warn">{invoice.maxDays === 0 ? "This seller accepts full payment only." : "Installments are locked for this wallet. Full payment is still available."}</div> : <div className="installment-builder"><div className="builder-heading"><div><div className="eyebrow">FLEXIBLE CHECKOUT</div><h3>Split into installments</h3></div><span className="chip good">No buyer interest</span></div>
              <label className="range-field"><span>Number of payments <b>{draft.n}</b></span><input id="nIn" type="range" min="2" max={Math.max(2, Math.min(Number(tiers[trust.tier].maxN), Math.floor(Math.min(Number(tiers[trust.tier].maxTotalDays), invoice.maxDays))))} value={Math.min(draft.n, Math.max(2, Math.min(Number(tiers[trust.tier].maxN), Math.floor(Math.min(Number(tiers[trust.tier].maxTotalDays), invoice.maxDays)))))} onChange={(e) => configurePlan("n", e.target.value)}/></label>
              <label className="range-field"><span>Days between payments <b>{draft.gap} {draft.gap === 1 ? "day" : "days"}</b></span><input id="gIn" type="range" min="1" max={Math.max(1, Math.min(Number(tiers[trust.tier].maxGapDays), Math.floor(Math.min(Number(tiers[trust.tier].maxTotalDays), invoice.maxDays) / draft.n)))} value={draft.gap} onChange={(e) => configurePlan("gap", e.target.value)}/></label>
              <label className="range-field"><span>Pay up front <b>{draft.down}%</b></span><input id="dIn" type="range" min={Math.max(Number(tiers[trust.tier].depositBps) / 100, trust.started === 0 ? 40 : 0)} max="90" value={draft.down} onChange={(e) => configurePlan("down", e.target.value)}/></label>
              <div id="preview">{preview ? <><table className="sched payment-schedule"><tbody><tr><td><b>Pay now</b></td><td><b>{amount(preview.deposit, dec)} tUSD8</b></td></tr>{Array.from({ length: draft.n }, (_, i) => <tr key={i}><td>Payment {i + 1} · in {(i + 1) * draft.gap} days</td><td>{amount(i === draft.n - 1 ? preview.last : preview.installment, dec)} tUSD8</td></tr>)}<tr><td>Plan length</td><td>{draft.n * draft.gap} days</td></tr><tr><td>Seller fee</td><td>{(Number(preview.feeBps) / 100).toFixed(1)}% · paid by seller</td></tr></tbody></table>{preview.warnings.map((warning) => <div className="banner warn" key={warning}>{warning}</div>)}</> : <div className="muted small">Preparing your personal schedule…</div>}</div>
              <p className="small muted">Late payments may incur a fee and lower your trust score. Review each due date before confirming.</p><button id="buyInst" className="btn full-width" disabled={busy || !preview || preview.warnings.length > 0} onClick={doInstallments}>Confirm installment plan</button>
            </div>}
          </>}
        </div>}
      </section>
      <section className="section customer-panel"><SectionTitle eyebrow="YOUR ACCOUNT" title="Payment plans"><span className="chip">{plans.filter((p) => p.status === 1).length} active</span></SectionTitle>{!account ? <ConnectCard title="Connect to see your plans" text="Your due dates, remaining balance, and payment actions are tied to your wallet."/> : plans.length === 0 ? <div id="plans" className="empty-state"><span>◎</span><b>No plans yet</b><p>When you start an installment plan, your next due date and payment progress will show here.</p></div> : <div id="plans" className="plan-list">{plans.map((p) => <PlanCard key={p.id} plan={p} env={env} now={now} busy={busy} act={act} send={send} approve={approve}/>)}</div>}</section>
    </div>
  </>;
}

function PlanCard({ plan: p, env, now, busy, act, send, approve }) {
  const status = p.status === 2 ? "Paid off" : p.status === 3 ? "Defaulted" : ["On schedule", "Grace period", "Late · fee applies", "Overdue · can be defaulted"][p.state];
  const style = p.status === 2 || p.state === 0 ? "good" : p.status === 3 || p.state === 3 ? "bad" : "warn";
  return <article className="plan-card"><div className="plan-head"><div><span className="eyebrow">PLAN #{p.id}</span><div className="plan-subtitle">Seller {short(p.merchant)}</div></div><span className={`chip ${style}`}>{status}</span></div>
    <div className="plan-track" aria-label={`${p.paid} of ${p.count} payments paid`}>{Array.from({ length: p.count }, (_, i) => <span key={i} className={i < p.paid ? "done" : ""}/>)}</div>
    <div className="plan-facts"><span>Payments <b>{p.paid} / {p.count}</b></span><span>Remaining <b>{amount(p.remaining, env.dec)} tUSD8</b></span><span>Next due <b>{p.status === 1 ? relative(p.due, now, env.day) : "—"}</b></span></div>
    {p.status === 1 && <div className="plan-next"><span>Next payment</span><b>{amount(p.dueAmount + p.fee, env.dec)} tUSD8{p.fee > 0n && <small> (incl. {amount(p.fee, env.dec)} late fee)</small>}</b></div>}
    {p.status === 1 && <div className="row plan-actions">{p.state < 3 ? <button className="btn" disabled={busy} data-pay={p.id} onClick={() => act("Payment received.", async () => { await approve(env.cfg.addresses.manager, p.dueAmount + p.fee); return send("manager", "payInstallment", [p.id]); })}>Pay this installment</button> : <button className="btn danger" disabled={busy} data-default={p.id} onClick={() => act("Plan marked as defaulted.", () => send("manager", "markDefault", [p.id]))}>Mark as defaulted</button>}</div>}
  </article>;
}

async function copyValue(text) {
  try { await navigator.clipboard.writeText(text); }
  catch { const field = document.createElement("textarea"); field.value = text; field.style.position = "fixed"; field.style.opacity = "0"; document.body.appendChild(field); field.select(); document.execCommand("copy"); field.remove(); }
}

function SellerPage({ env, account, now, refreshKey, act, send, approve, busy, requestConfirm }) {
  const { contracts: C, cfg, dec, day, minStake } = env;
  const [merchant, setMerchant] = useState(null);
  const [invoices, setInvoices] = useState([]);
  const [sales, setSales] = useState({ count: 0, received: 0n });
  const [price, setPrice] = useState("50");
  const [expiration, setExpiration] = useState(day);
  const [buyer, setBuyer] = useState("");
  const [payout, setPayout] = useState("");
  const [maxDays, setMaxDays] = useState("180");
  const [stakeAdd, setStakeAdd] = useState("50");
  const [createdLink, setCreatedLink] = useState("");
  const [formError, setFormError] = useState("");
  const initializedFor = useRef("");

  const refresh = useCallback(async () => {
    if (!account) { setMerchant(null); setInvoices([]); setSales({ count: 0, received: 0n }); return; }
    try {
      const payoutAddress = await C.merchants.payoutOf(account);
      const initializeDraft = initializedFor.current !== account;
      if (payoutAddress === ZERO) { if (initializeDraft) { setPayout(account); initializedFor.current = account; } setMerchant({ registered: false }); setInvoices([]); return; }
      const [stake, exposure, days, active, invoiceLogs, fullSales, planEvents] = await Promise.all([
        C.merchants.stakeOf(account), C.merchants.exposureOf(account), C.merchants.maxDaysOf(account), C.merchants.isActive(account),
        C.manager.queryFilter(C.manager.filters.InvoiceCreated(null, account), cfg.fromBlock),
        C.manager.queryFilter(C.manager.filters.FullPurchase(null, null, account), cfg.fromBlock),
        C.manager.queryFilter(C.manager.filters.PlanCreated(null, null, null), cfg.fromBlock),
      ]);
      if (initializeDraft) { setPayout(payoutAddress); setMaxDays(String(days)); initializedFor.current = account; }
      setMerchant({ registered: true, stake, exposure, days: Number(days), active });
      const list = await Promise.all([...invoiceLogs].reverse().map(async (log) => {
        const id = Number(log.args.invoiceId), item = await C.manager.invoices(id);
        return { id, price: item.price, expiry: Number(item.expiry), used: item.used };
      }));
      setInvoices(list);
      const plans = planEvents.filter((event) => String(event.args.merchant).toLowerCase() === account.toLowerCase());
      const received = [...fullSales, ...plans].reduce((sum, event) => sum + event.args.price - event.args.fee, 0n);
      setSales({ count: fullSales.length + plans.length, received });
    } catch (error) { console.error(error); }
  }, [C, cfg.fromBlock, account]);
  useEffect(() => { refresh(); const timer = setInterval(refresh, 9000); return () => clearInterval(timer); }, [refresh, refreshKey]);

  const createInvoice = () => {
    setFormError("");
    if (!Number(price) || Number(price) < 5) { setFormError("Invoices must be at least 5 tUSD8."); return; }
    if (buyer && !ethers.isAddress(buyer.trim())) { setFormError("Enter a valid buyer wallet address or leave it blank."); return; }
    act("Invoice created. Share the link with your customer.", async () => {
      const id = await C.manager.nextInvoiceId();
      const receipt = await send("manager", "createInvoice", [units(price, dec), now + Number(expiration), buyer.trim() || ZERO]);
      const url = `${location.origin}/#invoice=${id}`;
      setCreatedLink(url);
      return receipt;
    });
  };

  const register = () => {
    setFormError("");
    if (!ethers.isAddress(payout.trim())) { setFormError("Enter a valid payout wallet address."); return; }
    if (Number(maxDays) < 0 || Number(maxDays) > 730) { setFormError("Choose a plan limit between 0 and 730 days."); return; }
    act("You are registered as a seller.", async () => { await approve(cfg.addresses.merchants, minStake); return send("merchants", "register", [payout.trim(), Number(maxDays)]); });
  };

  const submitSettings = (method, args, success) => act(success, () => send("merchants", method, args));

  return <>
    <section className="section seller-hero"><div className="eyebrow">SELLER WORKSPACE <span className="live-mark"/> MERCHANT PORTAL</div><h1>Sell more.<br/><em>Get paid up front.</em></h1><p className="muted">Your merchant workspace for instant payouts, flexible seller-set terms, and shareable checkout links.</p><div className="seller-steps"><div><span>01</span><b>Set your terms</b><small>Choose your longest plan and payout wallet.</small></div><div><span>02</span><b>Create an invoice</b><small>Set the price and share a single-use link.</small></div><div><span>03</span><b>Get paid</b><small>The pool pays you at checkout.</small></div></div></section>
    {!account ? <section className="section seller-panel"><ConnectCard title="Connect your seller wallet" text="Register your business, create checkout invoices, and manage your payout details from this workspace."/></section> : merchant?.registered === false ? <section className="section seller-panel seller-onboarding"><SectionTitle eyebrow="GET STARTED" title="Set up your seller profile"><span className="chip">One-time setup</span></SectionTitle><p className="muted">Stake at least {amount(minStake, dec)} tUSD8 to activate your merchant account. Choose where payouts should be sent and the longest plan period you accept.</p>
      {formError && <div className="banner warn">{formError}</div>}<div className="seller-form-grid"><label className="field"><span>Payout wallet</span><input id="rPayout" value={payout} onChange={(e) => setPayout(e.target.value)} placeholder="0x…"/></label><label className="field"><span>Longest plan offered</span><div className="input-suffix"><input id="rDays" type="number" min="0" max="730" value={maxDays} onChange={(e) => setMaxDays(e.target.value)}/><span>days</span></div><small>Zero means full payment only. Maximum is 730 days.</small></label></div><div className="stake-callout"><b>Seller stake: {amount(minStake, dec)} tUSD8</b><span>Stake protects the pool from defaults tied to your orders. You can add more later.</span></div><button id="rBtn" className="btn" disabled={busy} onClick={register}>Approve stake and register</button>
    </section> : merchant?.registered && <>
      <section id="mStats" className="seller-dashboard-stats"><Stat label="Customer orders" value={sales.count}/><Stat label="Paid out to you" value={`${amount(sales.received, dec)} tUSD8`}/><Stat label="Seller stake" value={`${amount(merchant.stake, dec)} tUSD8`} detail={merchant.active ? "Accepting new orders" : `stake below minimum of ${amount(minStake, dec)} tUSD8`}/><Stat label="Open exposure" value={`${amount(merchant.exposure, dec)} tUSD8`} detail={`10× stake limit · ${amount(merchant.stake * 10n, dec)}`}/></section>
      {!merchant.active && <div className="banner warn seller-status-banner"><b>Orders are paused because your active stake is below the minimum.</b><span>Add stake below to accept new purchases again.</span></div>}
      <div className="seller-content-grid">
        <section className="section seller-panel create-invoice-panel"><SectionTitle eyebrow="CHECKOUT LINKS" title="Create an invoice"><span className="chip good">Single use</span></SectionTitle><p className="muted small">Invoice terms are saved on-chain and stay fixed after creation.</p>
          {formError && <div className="banner warn">{formError}</div>}
          <label className="field"><span>Purchase price</span><div className="input-suffix"><input id="iPrice" type="number" min="5" step="0.01" value={price} onChange={(e) => setPrice(e.target.value)}/><span>tUSD8</span></div><small>Minimum invoice amount is 5 tUSD8.</small></label>
          <label className="field"><span>Invoice valid for</span><select id="iExp" value={expiration} onChange={(e) => setExpiration(Number(e.target.value))}>{[1, 7, 30].map((days) => <option value={days * day} key={days}>{days} {days === 1 ? "day" : "days"}</option>)}</select>{cfg.demo && <small>Local demo time is accelerated; invoice durations use the same day unit as the contracts.</small>}</label>
          <label className="field"><span>Lock this invoice to a customer <small>(optional)</small></span><input id="iBuyer" value={buyer} onChange={(e) => setBuyer(e.target.value)} placeholder="Customer wallet address"/></label>
          <button id="iBtn" className="btn full-width" disabled={busy || !merchant.active} onClick={createInvoice}>Create invoice link</button>
          <div id="iOut">{createdLink && <div className="invoice-share"><div><span className="eyebrow">NEW CHECKOUT LINK</span><a className="share-url" href={createdLink}>{createdLink}</a></div><button className="btn quiet" onClick={async () => { await copyValue(createdLink); }}>Copy link</button></div>}</div>
        </section>
        <section className="section seller-panel"><SectionTitle eyebrow="BUSINESS SETTINGS" title="Your terms"/><div className="settings-block"><label className="field"><span>Longest plan accepted</span><div className="inline-setting"><div className="input-suffix"><input id="sDays" type="number" min="0" max="730" value={maxDays === "" ? merchant.days : maxDays} onChange={(e) => setMaxDays(e.target.value)}/><span>days</span></div><button className="btn quiet" disabled={busy} onClick={() => submitSettings("setMaxDays", [Number(maxDays)], "Plan terms updated for new invoices.")}>Save</button></div><small>Only affects invoices you create after saving.</small></label>
          <label className="field"><span>Payout wallet</span><div className="inline-setting"><input id="sPayout" value={payout} onChange={(e) => setPayout(e.target.value)}/><button className="btn quiet" disabled={busy} onClick={() => ethers.isAddress(payout) ? submitSettings("setPayout", [payout], "Payout wallet updated.") : setFormError("Enter a valid payout wallet address.")}>Save</button></div></label>
          <label className="field"><span>Add to seller stake</span><div className="inline-setting"><div className="input-suffix"><input id="sStake" type="number" min="1" value={stakeAdd} onChange={(e) => setStakeAdd(e.target.value)}/><span>tUSD8</span></div><button className="btn quiet" disabled={busy} onClick={() => act("Stake added.", async () => { const value = units(stakeAdd, dec); await approve(cfg.addresses.merchants, value); return send("merchants", "addStake", [value]); })}>Add stake</button></div><small>Your open exposure is capped at ten times your stake.</small></label>
        </div></section>
      </div>
      {formError && <div className="banner warn">{formError}</div>}
      <section className="section seller-panel seller-close"><div><div className="eyebrow">ACCOUNT CONTROLS</div><h3>Close seller profile</h3><p className="small muted">Deregistering returns your remaining stake. Cancel open invoices and settle all financed exposure first.</p></div><button className="btn danger" disabled={busy || merchant.exposure > 0n || invoices.some((item) => !item.used && item.expiry >= now)} onClick={() => requestConfirm({ title: "Close seller profile?", message: `Your remaining stake of ${amount(merchant.stake, dec)} tUSD8 will be returned. This action requires a wallet confirmation.`, label: "Continue to wallet", run: () => act("Seller profile closed and stake returned.", () => send("merchants", "deregister", [])) })}>Deregister seller</button></section>
      <section className="section seller-panel seller-invoices" id="mInvoices"><SectionTitle eyebrow="ORDER MANAGEMENT" title="Your invoices"><span className="chip">{invoices.length} total</span></SectionTitle>{invoices.length ? <div className="table-wrap"><table className="sched"><thead><tr><th>Invoice</th><th>Price</th><th>Expires</th><th>Status</th><th>Actions</th></tr></thead><tbody>{invoices.map((item) => {
        const open = !item.used && item.expiry >= now;
        const state = item.used ? "Closed" : open ? "Open" : "Expired";
        const checkout = `${location.origin}/#invoice=${item.id}`;
        return <tr key={item.id}><td><b>#{item.id}</b></td><td>{amount(item.price, dec)} tUSD8</td><td>{relative(item.expiry, now, day)}</td><td><span className={`chip ${open ? "good" : item.used ? "" : "warn"}`}>{state}</span></td><td className="invoice-actions">{open && <><button className="btn quiet" onClick={async () => { await copyValue(checkout); }}>Copy link</button><button className="btn quiet" data-cancel={item.id} disabled={busy} onClick={() => act("Invoice cancelled.", () => send("manager", "cancelInvoice", [item.id]))}>Cancel</button></>}</td></tr>;
      })}</tbody></table></div> : <div className="empty-state"><span>↗</span><b>No invoices yet</b><p>Create your first invoice above. Each link is single use and can be shared directly with a customer.</p></div>}</section>
    </>}
  </>;
}

function PoolPage({ env, account, refreshKey, act, send, approve, busy }) {
  const { contracts: C, cfg, dec } = env;
  const [stats, setStats] = useState(null);
  const [depositValue, setDepositValue] = useState("1000");
  const refresh = useCallback(async () => {
    try {
      const [assets, receivables, idle, utilization, sharePrice, shares] = await Promise.all([
        C.pool.totalAssets(), C.pool.receivables(), C.pool.idle(), C.pool.utilizationBps(), C.pool.previewWithdraw(10n ** BigInt(dec)), account ? C.pool.sharesOf(account) : Promise.resolve(0n),
      ]);
      const myValue = await C.pool.previewWithdraw(shares);
      setStats({ assets, receivables, idle, utilization, sharePrice, shares, myValue });
    } catch (error) { console.error(error); }
  }, [C, dec, account]);
  useEffect(() => { refresh(); const timer = setInterval(refresh, 8000); return () => clearInterval(timer); }, [refresh, refreshKey]);

  return <>
    <section className="section pool-hero"><div className="eyebrow">SHARED LIQUIDITY</div><h1>Lend to the pool.</h1><p className="muted">The pool pays sellers at checkout and collects buyer installments. Seller fees and late fees accrue to lenders. Defaults can reduce share value.</p>{stats && <div className="pool-highlight"><div><span>POOL ASSETS</span><b>{amount(stats.assets, dec)} <small>tUSD8</small></b></div><div><span>AVAILABLE CASH</span><b>{amount(stats.idle, dec)} <small>tUSD8</small></b></div><div><span>UTILIZATION</span><b>{(Number(stats.utilization) / 100).toFixed(1)}<small>% / 80%</small></b></div></div>}</section>
    <div className="pool-grid"><section className="section"><SectionTitle eyebrow="YOUR POSITION" title="Pool overview"/><div className="stats" id="lStats">{stats ? <><Stat label="Lent out" value={`${amount(stats.receivables, dec)} tUSD8`}/><Stat label="Your pool shares" value={amount(stats.shares, dec)}/><Stat label="Your withdrawable value" value={`${amount(stats.myValue, dec)} tUSD8`}/><Stat label="Value of one share" value={Number(ethers.formatUnits(stats.sharePrice, dec)).toFixed(4)}/></> : <p className="muted">Loading pool data…</p>}</div><div className="risk-note"><b>Understand the risk</b><p>Withdrawals use idle cash only. If funds are tied up in buyer plans, they become available as installments are repaid. A default is written down across pool shares.</p></div></section>
      <section className="section"><SectionTitle eyebrow="MANAGE POSITION" title="Deposit or withdraw"/><label className="field"><span>Deposit amount</span><div className="input-suffix"><input id="lDep" type="number" min="1" value={depositValue} onChange={(e) => setDepositValue(e.target.value)}/><span>tUSD8</span></div></label><button id="lDepBtn" className="btn full-width" disabled={!account || busy} onClick={() => act("Deposited.", async () => { const value = units(depositValue, dec); await approve(cfg.addresses.pool, value); return send("pool", "deposit", [value]); })}>{account ? "Deposit to pool" : "Connect a wallet to deposit"}</button><div className="withdraw-box"><div className="eyebrow">WITHDRAW AVAILABLE CASH</div><p className="small muted" id="lNote">Withdrawals are limited by your shares and the pool's idle balance.</p><div className="row">{[25, 50, 100].map((share) => <button className="btn quiet" key={share} disabled={!account || busy || !stats?.shares} onClick={() => act("Withdrawn.", () => send("pool", "withdraw", [stats.shares * BigInt(share) / 100n]))}>{share === 100 ? "All" : `${share}%`}</button>)}</div><p className="small muted">Available now: {stats ? amount(stats.myValue < stats.idle ? stats.myValue : stats.idle, dec) : "—"} tUSD8</p></div></section></div>
  </>;
}

const ACTIVITY_FORMATTERS = {
  InvoiceCreated: (a) => `Invoice #${a.invoiceId} for ${amount(a.price)} created by ${short(a.merchant)}`,
  InvoiceCancelled: (a) => `Invoice #${a.invoiceId} cancelled`,
  FullPurchase: (a) => `${short(a.buyer)} paid ${amount(a.price)} in full to ${short(a.merchant)}`,
  PlanCreated: (a) => `${short(a.buyer)} started plan #${a.planId}: ${amount(a.price)} across ${a.n} payments`,
  InstallmentPaid: (a) => `Plan #${a.planId}: payment ${Number(a.index) + 1} of ${amount(a.amount)} received${a.lateFee > 0n ? ` · late fee ${amount(a.lateFee)}` : ""}`,
  CollectFailed: (a) => `Plan #${a.planId}: automatic collection failed`,
  PlanCompleted: (a) => `Plan #${a.planId} paid off by ${short(a.buyer)}`,
  PlanDefaulted: (a) => `Plan #${a.planId} defaulted · debt ${amount(a.debtAdded)}`,
  DebtRepaid: (a) => `${short(a.buyer)} repaid ${amount(a.amount)} of debt`,
  Deposited: (a) => `${short(a.lender)} deposited ${amount(a.amount)} into the pool`,
  Withdrawn: (a) => `${short(a.lender)} withdrew ${amount(a.amount)} from the pool`,
  TrustGain: (a) => `${short(a.user)} trust +${(Number(a.applied) / 100).toFixed(2)} · now ${score(a.newScore)}`,
  TrustPenalty: (a) => `${short(a.user)} trust −${(Number(a.amount) / 100).toFixed(2)} · now ${score(a.newScore)}`,
  StrikeAdded: (a) => `${short(a.user)} received strike ${a.strikes}`,
  Registered: (a) => `${short(a.merchant)} registered as a seller · ${a.maxDays} day limit`,
  Slashed: (a) => `${short(a.merchant)} lost ${amount(a.amount)} of stake after a default`,
};

function ActivityPage({ env, account, refreshKey }) {
  const { cfg, rpc, contracts: C } = env;
  const [mine, setMine] = useState(false);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    (async () => {
      setLoading(true);
      try {
        const addresses = ["manager", "pool", "trust", "merchants"].map((key) => cfg.addresses[key]);
        const interfaces = Object.fromEntries(["manager", "pool", "trust", "merchants"].map((key) => [cfg.addresses[key].toLowerCase(), C[key].interface]));
        const logs = await rpc.getLogs({ address: addresses, fromBlock: cfg.fromBlock, toBlock: "latest" });
        const parsed = [];
        for (const log of logs.reverse()) {
          let event;
          try { event = interfaces[log.address.toLowerCase()]?.parseLog(log); } catch { continue; }
          if (!event || !ACTIVITY_FORMATTERS[event.name]) continue;
          const item = { name: event.name, text: ACTIVITY_FORMATTERS[event.name](event.args), hash: log.transactionHash, block: log.blockNumber, args: event.args, fragment: event.fragment };
          parsed.push(item);
          if (parsed.length === 120) break;
        }
        if (live) setEvents(parsed);
      } catch (error) { console.error(error); }
      finally { if (live) setLoading(false); }
    })();
    return () => { live = false; };
  }, [rpc, cfg, C, refreshKey]);

  const shown = useMemo(() => !mine || !account ? events : events.filter((event) => event.fragment.inputs.some((input) => input.type === "address" && String(event.args[input.name]).toLowerCase() === account.toLowerCase())), [events, mine, account]);
  return <section className="section activity-page"><SectionTitle eyebrow="ON-CHAIN RECEIPTS" title="Protocol activity"><label className="filter-toggle"><input id="mine" type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)}/> Only show my activity</label></SectionTitle><p className="muted small">A public event feed from the contract deployment block. Each entry links to its transaction when an explorer is configured.</p>
    {loading ? <div className="empty-state"><b>Loading activity…</b></div> : shown.length ? <ul id="feed" className="activity-list">{shown.map((event, i) => <li key={`${event.hash}-${i}`}><span className={`activity-icon ${event.name.includes("Default") || event.name === "Slashed" ? "bad" : event.name.includes("TrustGain") || event.name === "PlanCompleted" ? "good" : ""}`}>{event.name.includes("Invoice") ? "▤" : event.name.includes("Deposited") || event.name.includes("Withdrawn") ? "$" : "↗"}</span><div className="activity-copy"><b>{event.text}</b><span>{event.name.replace(/([A-Z])/g, " $1").trim()} · block {event.block}</span></div><a className="activity-hash" href={cfg.chain.explorer ? `${cfg.chain.explorer}/tx/${event.hash}` : undefined} target={cfg.chain.explorer ? "_blank" : undefined} rel="noreferrer">{short(event.hash)} ↗</a></li>)}</ul> : <ul id="feed" className="activity-list"><li className="empty-state"><span>◷</span><b>No events to show</b><p>{mine ? "No activity is associated with this wallet yet." : "When buyers, sellers, and lenders transact, events appear here."}</p></li></ul>}
  </section>;
}

createRoot(document.getElementById("root")).render(<React.StrictMode><App/></React.StrictMode>);
