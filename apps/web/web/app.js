(async () => {
  "use strict";
  const E = window.ethers;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ZERO = E.ZeroAddress;
  const S = { tab: "buy", signer: null, me: null, dec: 18, DAY: 86400, tiers: [], C: {}, readProv: null, rpc: null, wallet: null, now: 0, inv: null, build: null, busy: false, pendingInvoice: null, minStake: 0n };
  let cfg;

  // ------------------------------------------------------------------ helpers
  const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "");
  const T = (v) => { const n = Number(E.formatUnits(v, S.dec)); return n.toLocaleString(undefined, { maximumFractionDigits: 2 }); };
  const score = (c) => (Number(c) / 100).toFixed(1);
  const dayStr = (sec) => { const d = sec / S.DAY; return (Math.abs(d - Math.round(d)) < 0.05 ? Math.round(d) : d.toFixed(1)) + (Math.round(d) === 1 && Math.abs(d - 1) < 0.05 ? " day" : " days"); };
  const rel = (ts) => { const diff = Number(ts) - S.now; if (Math.abs(diff) < S.DAY * 0.05) return "now"; return diff > 0 ? "in " + dayStr(diff) : dayStr(-diff) + " ago"; };
  const setHTML = (el, html) => { if (el && el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; } };
  const link = (hash) => (cfg.chain.explorer ? `<a href="${esc(cfg.chain.explorer)}/tx/${hash}" target="_blank" rel="noopener">${short(hash)}</a>` : `<span title="${hash}">${short(hash)}</span>`);

  const FRIENDLY = {
    "Mgr: trust too low for installments": "Installments are locked: your trust score is below 40. Pay in full to build trust.",
    "Mgr: clear your debt first": "Repay your outstanding debt before starting a new plan.",
    "Mgr: permanently blocked": "This wallet has two defaults and can no longer use installments. Paying in full still works.",
    "Mgr: over your limit": "This purchase would put you over what your trust tier lets you owe at once.",
    "Mgr: too many active plans": "You have reached the number of open plans your tier allows.",
    "Mgr: merchant takes full payment only": "This seller only accepts full payment.",
    "Mgr: plan too long": "That plan is longer than your tier or this seller allows.",
    "Mgr: too many installments": "Your tier allows fewer payments than that.",
    "Mgr: gap out of range": "The time between payments is outside what your tier allows.",
    "Mgr: deposit out of range": "The down payment is outside the allowed range for your tier.",
    "Mgr: first plan too large": "A first plan can finance at most 30 tUSD8. Raise the down payment or pick a cheaper item.",
    "Mgr: invoice used or cancelled": "This invoice has already been paid or cancelled.",
    "Mgr: invoice expired": "This invoice has expired. Ask the seller for a new one.",
    "Mgr: invoice is for someone else": "This invoice was issued to a different wallet.",
    "Mgr: self-dealing": "Sellers cannot buy their own invoices.",
    "Mgr: paused": "New installment plans are paused. You can still pay in full and repay.",
    "Mgr: merchant inactive": "This seller's stake is below the minimum, so they cannot take new orders.",
    "Mgr: merchant exposure cap": "The pool has reached its limit for this seller. Try a smaller amount or another seller.",
    "Mgr: new-wallet cap": "The pool has reached its limit for new wallets right now.",
    "Mgr: long-plan cap": "The pool has reached its limit for long plans right now.",
    "Pool: utilization cap": "The pool has lent out its maximum share and cannot fund this plan right now.",
    "Pool: insufficient idle cash": "The pool does not have enough cash on hand for that right now.",
    "Merchant: exposure > stake cap": "This seller's open plans would exceed ten times their stake.",
    "Mgr: not defaultable yet": "This plan is not overdue enough to be marked as defaulted.",
    "Mgr: overdue too long, plan is defaultable": "This plan is overdue by more than 7 days and can only be marked as defaulted.",
  };
  function reason(e) {
    const m = [e.reason, e.shortMessage, e.info && e.info.error && e.info.error.message, e.message].filter(Boolean).join(" | ");
    if (/user rejected|ACTION_REJECTED|denied/i.test(m)) return "Request cancelled in your wallet.";
    let r = e.reason || (m.match(/reason string '([^']+)'/) || [])[1] || (m.match(/execution reverted: "?([^"|]+)"?/) || [])[1];
    if (/insufficient funds for gas|sender doesn't have enough funds/i.test(m)) return "Not enough gas token in this wallet to pay network fees.";
    if (/ERC20InsufficientBalance/i.test(m)) return "Not enough tUSD8 in this wallet.";
    if (!r) return m.slice(0, 200) || "Something went wrong.";
    return FRIENDLY[r] || r.replace(/^(Mgr|Merchant|Pool|Trust|Agent): /, "").replace(/^./, (c) => c.toUpperCase()) + ".";
  }

  function toast(msg, kind = "info", html = "") {
    const t = document.createElement("div");
    t.className = "toast " + kind;
    t.innerHTML = `<div>${esc(msg)}</div>${html ? `<div class="small muted">${html}</div>` : ""}`;
    $("#toasts").appendChild(t);
    setTimeout(() => t.remove(), kind === "error" ? 10000 : 6000);
  }

  async function copyText(value) {
    try { await navigator.clipboard.writeText(value); }
    catch (_) { const field = document.createElement("textarea"); field.value = value; field.style.position = "fixed"; field.style.opacity = "0"; document.body.appendChild(field); field.select(); document.execCommand("copy"); field.remove(); }
    toast("Invoice link copied.", "success");
  }

  async function chainNow() {
    try { const b = await S.rpc.send("eth_getBlockByNumber", ["pending", false]); if (b && b.timestamp) return parseInt(b.timestamp, 16); } catch (e) { /* fall through */ }
    return (await S.readProv.getBlock("latest")).timestamp;
  }

  // Sends a transaction with a gas buffer (estimates can miss a storage write when a trust "day" rolls over).
  async function send(contract, fn, args = [], note = "Confirm in your wallet…") {
    if (!S.signer) throw new Error("Connect a wallet first.");
    const c = contract.connect(S.signer);
    const gas = await c[fn].estimateGas(...args); // throws with the revert reason if it would fail
    const t = await c[fn](...args, { gasLimit: (gas * 3n) / 2n + 60000n });
    toast("Waiting for confirmation…", "info", link(t.hash));
    const r = await t.wait();
    return r;
  }
  async function ensureAllowance(spender, need) {
    const have = await S.C.token.allowance(S.me, spender);
    if (have >= need) return;
    await send(S.C.token, "approve", [spender, need]);
  }
  // wrapper for buttons: disables, runs, reports errors in plain words, refreshes
  async function act(btn, fn, okMsg) {
    if (btn) btn.disabled = true;
    S.busy = true;
    try { const r = await fn(); if (okMsg) toast(okMsg, "success", r && r.hash ? link(r.hash) : ""); return r; }
    catch (e) { console.error(e); toast(reason(e), "error"); }
    finally { S.busy = false; if (btn) btn.disabled = false; await refreshAll(); }
  }

  // ------------------------------------------------------------------ setup
  cfg = await (await fetch("/config.json")).json();
  S.rpc = new E.JsonRpcProvider(cfg.chain.rpc, cfg.chain.id, { staticNetwork: true });
  S.readProv = S.rpc;
  function makeContracts() {
    for (const k of Object.keys(cfg.addresses)) S.C[k] = new E.Contract(cfg.addresses[k], cfg.abis[k], S.readProv);
  }
  makeContracts();
  try {
    S.dec = Number(await S.C.token.decimals());
    S.DAY = Number(await S.C.trust.DAY());
    S.minStake = await S.C.merchants.MIN_STAKE();
    S.tiers = [null, ...(await Promise.all([1, 2, 3, 4].map((t) => S.C.manager.tierParams(t))))];
  } catch (e) {
    $("#view").innerHTML = `<div class="banner bad"><b>Cannot reach the contracts.</b><br>Check that the chain is running at ${esc(cfg.chain.rpc)} and that the addresses in the deployment file are current.<br><span class="small">${esc(reason(e))}</span></div>`;
    return;
  }

  $("#railFoot").innerHTML = cfg.demo ? "Demo clock: one “day” is 30 seconds. Testnet only." : "Testnet only. No real funds.";

  async function setSigner(signer, address) { S.signer = signer; S.me = address; await refreshAll(); }

  async function setupAccounts() {
    const box = $("#acct");
    if (cfg.chain.dev) {
      const accts = await S.rpc.send("eth_accounts", []);
      box.innerHTML = `<select id="acctSel" aria-label="Account">${accts.slice(0, 10).map((a, i) => `<option value="${i}">Account ${i} · ${short(a)}</option>`).join("")}</select>`;
      const sel = $("#acctSel");
      const pick = async () => setSigner(await S.rpc.getSigner(Number(sel.value)), accts[Number(sel.value)]);
      sel.onchange = pick;
      sel.value = "1";
      await pick();
    } else if (window.ethereum) {
      box.innerHTML = `<button class="btn" id="connect">Connect wallet</button>`;
      $("#connect").onclick = connectWallet;
    } else {
      box.innerHTML = `<span class="muted small">Install a browser wallet, then reload.</span>`;
    }
  }
  async function connectWallet() {
    try {
      const bp = new E.BrowserProvider(window.ethereum);
      await bp.send("eth_requestAccounts", []);
      const want = "0x" + cfg.chain.id.toString(16);
      const cur = await bp.send("eth_chainId", []);
      if (cur.toLowerCase() !== want) {
        try { await bp.send("wallet_switchEthereumChain", [{ chainId: want }]); }
        catch (e) {
          await bp.send("wallet_addEthereumChain", [{ chainId: want, chainName: cfg.chain.name, rpcUrls: [cfg.chain.rpc], nativeCurrency: { name: cfg.chain.currency, symbol: cfg.chain.currency, decimals: 18 }, blockExplorerUrls: cfg.chain.explorer ? [cfg.chain.explorer] : [] }]);
        }
      }
      const bp2 = new E.BrowserProvider(window.ethereum);
      const signer = await bp2.getSigner();
      S.readProv = bp2; makeContracts();
      await setSigner(signer, await signer.getAddress());
      $("#acct").innerHTML = `<span class="small">${short(S.me)}</span>`;
    } catch (e) { toast(reason(e), "error"); }
  }

  // ------------------------------------------------------------------ header
  async function refreshHeader() {
    S.now = await chainNow();
    $("#netchip").innerHTML = `<span class="dot"></span>${esc(cfg.chain.name)}${cfg.demo ? " · demo clock" : ""}`;
    if (!S.me) { $("#bal").innerHTML = ""; return; }
    const b = await S.C.token.balanceOf(S.me);
    const faucet = cfg.mockToken ? ` <button class="btn quiet" id="faucet">Get 1,000 test tUSD8</button>` : "";
    setHTML($("#bal"), `<b class="num">${T(b)}</b> tUSD8${faucet}`);
    const f = $("#faucet");
    if (f) f.onclick = () => act(f, () => send(S.C.token, "mint", [S.me, E.parseUnits("1000", S.dec)]), "1,000 test tUSD8 added.");
    if (cfg.chain.dev) {
      const mk = (label, days) => `<button class="btn quiet" data-warp="${days}">${label}</button>`;
      setHTML($("#dev"), `<div class="box"><span>Test chain clock: ${new Date(S.now * 1000).toLocaleTimeString()}</span>${mk("+1 day", 1)}${mk("+3 days", 3)}${mk("+8 days", 8)}</div>`);
      $$("[data-warp]").forEach((x) => (x.onclick = async () => { await S.rpc.send("evm_increaseTime", [Math.round(Number(x.dataset.warp) * S.DAY) + 1]); await S.rpc.send("evm_mine", []); toast(`Moved the test chain forward ${x.dataset.warp} day(s).`); await refreshAll(); }));
    }
  }

  // ------------------------------------------------------------------ router
  function go(tab) {
    S.tab = tab;
    $$("#nav button").forEach((b) => (b.getAttribute("data-tab") === tab ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
    ({ buy: renderBuy, sell: renderSell, lend: renderLend, activity: renderActivity })[tab]();
  }
  $$("#nav button").forEach((b) => (b.onclick = () => { history.replaceState(null, "", "#" + b.dataset.tab); go(b.dataset.tab); }));
  async function refreshAll() {
    try { await refreshHeader(); const live = { buy: refreshBuyLive, sell: refreshSellLive, lend: refreshLendLive, activity: refreshActivity }[S.tab]; if (live) await live(); }
    catch (e) { console.error(e); }
  }
  setInterval(() => { if (!S.busy) refreshAll(); }, 4000);

  // ------------------------------------------------------------------ BUY
  function renderBuy() {
    $("#view").innerHTML = `
      <div class="section buy-hero"><div class="eyebrow">CUSTOMER WORKSPACE <span class="live-mark"></span> ON-CHAIN</div><h1>Pay over time.<br><em>Keep the terms clear.</em></h1><p class="muted">Review an invoice, choose a schedule that fits, and see every payment before you commit. Paying on time builds your trust profile.</p><div class="hero-notes"><span><b>0%</b> buyer interest</span><span><b>Clear</b> payment schedule</span><span><b>On-chain</b> payment history</span></div><div id="ruler" class="trust"></div><div id="debt"></div></div>
      <div class="cols">
        <div class="section customer-checkout"><div class="eyebrow">CHECKOUT</div><h2>Pay a seller's invoice</h2><p class="muted small">Open the link from your seller, or enter the invoice number.</p>
          <form id="invForm" class="row"><input id="invId" inputmode="numeric" placeholder="Invoice number" aria-label="Invoice number" size="14"><button class="btn" type="submit">Load invoice</button></form>
          <div id="invoice"></div></div>
        <div class="section"><h2>Your plans</h2><div id="plans"></div></div>
      </div>`;
    $("#invForm").onsubmit = (e) => { e.preventDefault(); loadInvoice($("#invId").value.trim()); };
    if (S.inv) renderBuilder();
    refreshBuyLive();
    if (S.pendingInvoice) { $("#invId").value = S.pendingInvoice; loadInvoice(S.pendingInvoice); S.pendingInvoice = null; }
  }

  async function trustSnapshot() {
    const me = S.me;
    const [sc, strikes, started, tier, debt, outstanding, active] = await Promise.all([
      S.C.trust.scoreOf(me), S.C.trust.strikesOf(me), S.C.trust.plansStartedOf(me), S.C.manager.effectiveTier(me), S.C.manager.debt(me), S.C.manager.outstanding(me), S.C.manager.activePlans(me),
    ]);
    const base = Number(await S.C.trust.tierOf(sc));
    let mod = 0, exp = 0;
    try { const a = await S.C.agent.attestationOf(me); mod = Number(a[0]); exp = Number(a[1]); if (exp < S.now) mod = 0; } catch (e) { /* agent optional */ }
    return { score: Number(sc), strikes: Number(strikes), started: Number(started), tier: Number(tier), base, debt, outstanding, active: Number(active), mod, exp };
  }

  function rulerHTML(t) {
    const pct = Math.min(100, Math.max(0, t.score / 100));
    const tiers = [1, 2, 3, 4].map((i) => {
      const P = S.tiers[i];
      const cls = i === t.tier ? (t.tier !== t.base ? "cap" : "on") : "";
      return `<li class="${cls}"><b>Tier ${i}</b>${Number(P.maxN)} payments · ${Number(P.maxTotalDays)} days · owe up to ${T(P.maxOutstanding)} · ${Number(P.depositBps) / 100}% down</li>`;
    }).join("");
    const bands = [[40, "b0", 0], [15, "", 1], [15, "", 2], [15, "", 3], [15, "", 4]].map(([f, c, i]) => `<div class="band ${c} ${i && i === t.tier ? (t.tier !== t.base ? "cap" : "on") : ""}" style="flex:${f}"></div>`).join("");
    let verdict;
    if (t.tier === 0) verdict = t.score < 4000 ? `Installments are locked below 40. You can still pay in full, and each full payment slowly rebuilds trust.` : `The agent advisor has temporarily locked installments for this wallet.`;
    else { const P = S.tiers[t.tier]; verdict = `You can split a purchase into up to ${Number(P.maxN)} payments over ${Number(P.maxTotalDays)} days, owing up to ${T(P.maxOutstanding)} at once.`; }
    const agent = t.mod !== 0 ? `<div class="banner ${t.mod < 0 ? "warn" : "good"}">The risk advisor adjusted your score by <b>${t.mod > 0 ? "+" : ""}${(t.mod / 100).toFixed(1)}</b> until ${rel(t.exp)}. Your effective tier is <b>${t.tier || "locked"}</b>. It can never unlock a wallet below 40.</div>` : "";
    return `
      <div class="trust-head"><div class="score">${score(t.score)}<small>of 100</small></div><div class="verdict">${verdict}</div></div>
      <div class="ruler"><div class="bands">${bands}</div><div class="marker" style="left:${pct}%"><span>${score(t.score)}</span></div>
        <div class="ticks"><span style="left:0%">0</span><span style="left:40%">40 unlocks</span><span style="left:55%">55</span><span style="left:70%">70</span><span style="left:85%">85</span><span style="left:100%">100</span></div></div>
      <ul class="tiers">${tiers}</ul>${agent}
      ${t.strikes ? `<div class="banner ${t.strikes >= 2 ? "bad" : "warn"}">${t.strikes >= 2 ? "Two defaults: installments are permanently blocked for this wallet." : "One default on record. A second one blocks installments permanently."}</div>` : ""}`;
  }

  async function planCard(id) {
    const p = await S.C.manager.plans(id);
    const [due, amount, lateFee, state] = await S.C.manager.nextDue(id);
    const status = Number(p.status), n = Number(p.n), paid = Number(p.paid);
    let chip = `<span class="chip">Open</span>`, extra = "";
    if (status === 2) chip = `<span class="chip good">Paid off</span>`;
    else if (status === 3) chip = `<span class="chip bad">Defaulted</span>`;
    else {
      const st = Number(state);
      chip = [`<span class="chip good">On schedule</span>`, `<span class="chip warn">Grace period</span>`, `<span class="chip warn">Late, fee applies</span>`, `<span class="chip bad">Overdue, can be defaulted</span>`][st];
      extra = `<div class="row small"><span>Next payment <b class="num">${T(amount + lateFee)}</b>${lateFee > 0n ? ` (incl. ${T(lateFee)} late fee)` : ""}, due <b>${rel(due)}</b></span></div>
        <div class="row">${st < 3 ? `<button class="btn" data-pay="${id}">Pay now</button>` : `<button class="btn danger" data-default="${id}">Mark as defaulted</button>`}</div>`;
    }
    const pips = Array.from({ length: n }, (_, i) => `<span class="pip ${i < paid ? (Number(p.lateCount) && i < paid ? "paid" : "paid") : ""}"></span>`).join("");
    return `<div class="plan"><div class="plan-head"><b>Plan #${id} · seller ${short(p.merchant)}</b>${chip}</div>
      <div class="pips" title="${paid} of ${n} payments made">${pips}</div>
      <div class="small muted">${paid} of ${n} paid · still owed <span class="num">${T(p.remaining)}</span>${Number(p.lateCount) ? ` · ${Number(p.lateCount)} late` : ""}</div>${extra}</div>`;
  }

  async function refreshBuyLive() {
    if (S.tab !== "buy") return;
    if (!S.me) {
      setHTML($("#ruler"), `<div class="connect-state"><div class="connect-icon">↗</div><div><b>Connect a wallet to see your trust profile</b><p class="small muted">You can still load an invoice to review its price and seller. Payments and plan terms appear after you connect.</p></div></div>`);
      setHTML($("#plans"), `<p class="empty">Connect a wallet to view your payment plans.</p>`);
      setHTML($("#debt"), "");
      if (S.inv) renderBuilder();
      return;
    }
    const t = await trustSnapshot();
    S.trust = t;
    setHTML($("#ruler"), rulerHTML(t));
    setHTML($("#debt"), t.debt > 0n ? `<div class="banner bad"><b>You owe ${T(t.debt)}</b> after a default. Repay it to start earning trust again; new plans stay locked until then.<div class="row" style="margin-top:8px"><button class="btn" id="repay">Repay ${T(t.debt)}</button></div></div>` : "");
    const rp = $("#repay"); if (rp) rp.onclick = () => act(rp, async () => { await ensureAllowance(cfg.addresses.manager, t.debt); return send(S.C.manager, "repayDebt", [S.me, t.debt]); }, "Debt repaid.");
    const logs = await S.C.manager.queryFilter(S.C.manager.filters.PlanCreated(null, null, S.me), cfg.fromBlock);
    const ids = logs.map((l) => Number(l.args.planId)).reverse();
    const html = ids.length ? (await Promise.all(ids.map(planCard))).join("") : `<p class="empty">No plans yet. Load an invoice to start one.</p>`;
    setHTML($("#plans"), html);
    $$("[data-pay]").forEach((b) => (b.onclick = () => act(b, async () => {
      const id = Number(b.dataset.pay); const [, amount, lateFee] = await S.C.manager.nextDue(id);
      await ensureAllowance(cfg.addresses.manager, amount + lateFee); return send(S.C.manager, "payInstallment", [id]);
    }, "Payment received.")));
    $$("[data-default]").forEach((b) => (b.onclick = () => act(b, () => send(S.C.manager, "markDefault", [Number(b.dataset.default)]), "Plan marked as defaulted.")));
    if (S.inv) updatePreview();
  }

  async function loadInvoice(idStr) {
    const box = $("#invoice");
    if (!/^\d+$/.test(idStr)) { box.innerHTML = `<div class="banner warn">Enter the invoice number the seller gave you.</div>`; return; }
    const inv = await S.C.manager.invoices(idStr);
    if (inv.merchant === ZERO) { S.inv = null; box.innerHTML = `<div class="banner warn">No invoice with number ${esc(idStr)}.</div>`; return; }
    S.inv = { id: Number(idStr), merchant: inv.merchant, buyer: inv.buyer, price: inv.price, expiry: Number(inv.expiry), maxDays: Number(inv.maxDays), used: inv.used };
    await refreshBuyLive();
    renderBuilder();
  }

  function renderBuilder() {
    const inv = S.inv, box = $("#invoice");
    if (!inv || !box) return;
    const t = S.trust || { tier: 0, started: 0 };
    let problem = "";
    if (inv.used) problem = "This invoice has already been paid or cancelled.";
    else if (inv.expiry < S.now) problem = "This invoice has expired. Ask the seller for a new one.";
    else if (inv.buyer !== ZERO && inv.buyer.toLowerCase() !== (S.me || "").toLowerCase()) problem = "This invoice was issued to a different wallet.";
    const head = `<div class="stats"><div class="stat"><b class="num">${T(inv.price)}</b><span>Price (tUSD8)</span></div><div class="stat"><b>${short(inv.merchant)}</b><span>Seller</span></div><div class="stat"><b>${inv.maxDays ? dayStr(inv.maxDays * S.DAY) : "Full only"}</b><span>Longest plan the seller allows</span></div></div><p class="small muted">Expires ${rel(inv.expiry)}.</p>`;
    if (problem) { box.innerHTML = head + `<div class="banner warn">${problem}</div>`; return; }
    if (!S.me) { box.innerHTML = head + `<div class="connect-state"><div><b>Connect your wallet to continue</b><p class="small muted">The invoice is valid. Connect to see your personal terms and choose how to pay.</p></div></div>`; return; }

    let inst;
    if (t.tier === 0) inst = `<div class="banner warn">Installments are locked while your trust score is below 40. Pay in full to build it back up.</div>`;
    else if (inv.maxDays === 0) inst = `<div class="banner">This seller only accepts full payment.</div>`;
    else {
      const P = S.tiers[t.tier];
      const allowed = Math.min(Number(P.maxTotalDays), inv.maxDays);
      if (allowed < 2) inst = `<div class="banner">The seller's limit (${allowed} day) is too short for an installment plan.</div>`;
      else {
        const first = t.started === 0;
        const minDep = Math.max(Number(P.depositBps) / 100, first ? 40 : 0);
        const nMax = Math.min(Number(P.maxN), allowed);
        const n = Math.min(3, nMax);
        S.build = { allowed, minDep, nMax, gapCap: Number(P.maxGapDays), first, n, gap: 1, dep: minDep };
        S.build.gap = Math.max(1, Math.min(S.build.gapCap, Math.floor(allowed / n)));
        inst = `<h3 style="margin-top:6px">Split it</h3>
          <p class="small muted">${first ? "First plan: at least 40% down and at most 30 tUSD8 financed. " : ""}Your tier allows up to ${allowed} days in total for this seller.</p>
          <div class="field"><label>Number of payments: <b id="nVal"></b></label><input id="nIn" type="range" min="2" max="${nMax}" value="${n}"></div>
          <div class="field"><label>Days between payments: <b id="gVal"></b></label><input id="gIn" type="range" min="1" max="${S.build.gap}" value="${S.build.gap}"></div>
          <div class="field"><label>Pay up front: <b id="dVal"></b></label><input id="dIn" type="range" min="${minDep}" max="90" value="${minDep}"></div>
          <div id="preview"></div>
          <div class="row"><button class="btn" id="buyInst">Buy in installments</button></div>`;
      }
    }
    box.innerHTML = head + `<div class="section"><h3>Pay in full</h3><p class="small muted">Pay ${T(inv.price)} now. Full payments build trust, a little at a time.</p><button class="btn quiet" id="buyFull">Pay ${T(inv.price)} in full</button></div><div class="section" style="padding-top:12px">${inst}</div>`;
    delete box.dataset.h;
    $("#buyFull").onclick = (e) => act(e.target, async () => { await ensureAllowance(cfg.addresses.manager, inv.price); const r = await send(S.C.manager, "buyFull", [inv.id]); S.inv = null; $("#invoice").innerHTML = ""; return r; }, "Paid in full. Your trust score was updated.");
    if ($("#nIn")) {
      const upd = () => { const b = S.build; b.n = Number($("#nIn").value); const gm = Math.max(1, Math.min(b.gapCap, Math.floor(b.allowed / b.n))); $("#gIn").max = gm; if (Number($("#gIn").value) > gm) $("#gIn").value = gm; b.gap = Number($("#gIn").value); b.dep = Number($("#dIn").value); updatePreview(); };
      ["nIn", "gIn", "dIn"].forEach((id) => ($("#" + id).oninput = upd));
      $("#buyInst").onclick = (e) => act(e.target, async () => {
        const b = S.build, price = inv.price;
        const financed = price - (price * BigInt(b.dep * 100)) / 10000n;
        await ensureAllowance(cfg.addresses.manager, price + financed / 10n);
        const r = await send(S.C.manager, "buyInstallments", [inv.id, b.n, b.gap * S.DAY, b.dep * 100]);
        S.inv = null; $("#invoice").innerHTML = ""; return r;
      }, "Plan started. The seller has been paid.");
      upd();
    }
  }

  async function updatePreview() {
    const b = S.build, inv = S.inv; if (!b || !inv || !$("#preview")) return;
    $("#nVal").textContent = b.n; $("#gVal").textContent = b.gap + (b.gap === 1 ? " day" : " days"); $("#dVal").textContent = b.dep + "%";
    const [deposit, financed, fee, feeBps, inst] = await S.C.manager.previewPlan(inv.price, b.n, b.gap * S.DAY, b.dep * 100);
    const last = financed - inst * BigInt(b.n - 1);
    const rows = Array.from({ length: b.n }, (_, i) => `<tr><td>Payment ${i + 1}, after ${(i + 1) * b.gap} day${(i + 1) * b.gap === 1 ? "" : "s"}</td><td>${T(i === b.n - 1 ? last : inst)}</td></tr>`).join("");
    const warns = [];
    const P = S.tiers[S.trust.tier];
    if (b.n * b.gap > b.allowed) warns.push(`Total time ${b.n * b.gap} days is over your limit of ${b.allowed}.`);
    if (S.trust.outstanding + financed > P.maxOutstanding) warns.push(`This would put what you owe at ${T(S.trust.outstanding + financed)}, above your tier limit of ${T(P.maxOutstanding)}.`);
    if (S.trust.active >= Number(P.maxActive)) warns.push(`You already have ${S.trust.active} open plan(s), the most your tier allows.`);
    if (b.first && financed > 30n * 10n ** BigInt(S.dec)) warns.push("A first plan can finance at most 30 tUSD8. Raise the amount paid up front.");
    if (fee >= financed) warns.push("The seller's fee would exceed the financed amount. Raise the amount paid up front.");
    if (S.trust.debt > 0n) warns.push("Repay your debt first.");
    setHTML($("#preview"), `<table class="sched"><tr><td><b>Pay now</b></td><td><b>${T(deposit)}</b></td></tr>${rows}<tr><td class="muted">Plan length</td><td>${b.n * b.gap} days</td></tr></table>
      <p class="small muted">No interest for you. The seller pays a ${(Number(feeBps) / 100).toFixed(1)}% fee (${T(fee)}). A payment more than a day late adds a 5% fee and lowers your trust.</p>
      ${warns.map((w) => `<div class="banner warn">${esc(w)}</div>`).join("")}`);
    $("#buyInst").disabled = warns.length > 0;
  }

  // ------------------------------------------------------------------ SELL
  function renderSell() {
    $("#view").innerHTML = `<div class="section seller-hero"><div class="eyebrow">SELLER WORKSPACE <span class="live-mark"></span> MERCHANT PORTAL</div><h1>Sell more.<br><em>Get paid up front.</em></h1><p class="muted">Set your terms once, share a payment link, and receive your payout when a customer checks out. The pool handles the installments.</p><div class="seller-steps"><div><span>01</span><b>Set your terms</b><small>Choose your longest plan and payout wallet.</small></div><div><span>02</span><b>Create an invoice</b><small>Set the price and share a single-use link.</small></div><div><span>03</span><b>Get paid</b><small>Receive funds when the customer buys.</small></div></div></div><section class="section seller-workspace" id="mState"></section><div id="mInvoices"></div>`;
    S.mFormBuilt = false;
    if (!S.me) { $("#mState").innerHTML = `<div class="connect-state"><div><b>Connect a seller wallet to get started</b><p class="small muted">Register with a stake, set your payment terms, and create shareable invoices.</p></div></div>`; $("#mInvoices").innerHTML = ""; return; }
    refreshSellLive();
  }
  async function refreshSellLive() {
    if (S.tab !== "sell" || !S.me) return;
    const payout = await S.C.merchants.payoutOf(S.me);
    const reg = payout !== ZERO;
    if (!reg) {
      if (S.mFormBuilt === "reg") return;
      S.mFormBuilt = "reg";
      $("#mState").innerHTML = `<h2>Start selling</h2>
        <div class="field"><label>Where should payments go?</label><input id="rPayout" value="${S.me}" size="46"></div>
        <div class="field"><label>Longest plan you will offer (days)</label><input id="rDays" type="number" min="0" max="730" value="180"><span class="hint">0 means full payment only. The most allowed is 730 days (2 years). New buyers get far shorter plans, based on their trust.</span></div>
        <p class="small muted">You lock a stake of ${T(S.minStake)} tUSD8. It is returned when you leave, minus any amount taken if buyers you sold to default.</p>
        <button class="btn" id="rBtn">Stake and register</button>`;
      $("#rBtn").onclick = (e) => act(e.target, async () => { await ensureAllowance(cfg.addresses.merchants, S.minStake); return send(S.C.merchants, "register", [$("#rPayout").value.trim(), Number($("#rDays").value)]); }, "You are registered as a seller.");
      setHTML($("#mInvoices"), "");
      return;
    }
    const [stake, expo, md, active] = await Promise.all([S.C.merchants.stakeOf(S.me), S.C.merchants.exposureOf(S.me), S.C.merchants.maxDaysOf(S.me), S.C.merchants.isActive(S.me)]);
    const [fullSales, allPlanSales] = await Promise.all([
      S.C.manager.queryFilter(S.C.manager.filters.FullPurchase(null, null, S.me), cfg.fromBlock),
      S.C.manager.queryFilter(S.C.manager.filters.PlanCreated(null, null, null), cfg.fromBlock),
    ]);
    const planSales = allPlanSales.filter((l) => String(l.args.merchant).toLowerCase() === S.me.toLowerCase());
    const orderCount = fullSales.length + planSales.length;
    const received = [...fullSales, ...planSales].reduce((sum, l) => sum + l.args.price - l.args.fee, 0n);
    if (S.mFormBuilt !== "main") {
      S.mFormBuilt = "main";
      $("#mState").innerHTML = `<div id="mStats"></div>
        <div class="cols"><div>
          <h2>Create an invoice</h2>
          <div class="field"><label>Price (tUSD8)</label><input id="iPrice" type="number" min="5" step="1" value="50"><span class="hint">Minimum 5.</span></div>
          <div class="field"><label>Valid for</label><select id="iExp"></select></div>
          <div class="field"><label>Only for this wallet (optional)</label><input id="iBuyer" placeholder="0x… leave empty for anyone" size="46"></div>
          <button class="btn" id="iBtn">Create invoice</button><div id="iOut"></div>
        </div><div>
          <h2>Your terms</h2>
          <div class="field"><label>Longest plan you offer (days)</label><div class="row"><input id="sDays" type="number" min="0" max="730" size="6"><button class="btn quiet" id="sDaysBtn">Save</button></div><span class="hint">Applies to new invoices only. Existing invoices keep the terms they were created with.</span></div>
          <div class="field"><label>Payout address</label><div class="row"><input id="sPayout" size="40"><button class="btn quiet" id="sPayBtn">Save</button></div></div>
          <div class="field"><label>Add to your stake (tUSD8)</label><div class="row"><input id="sStake" type="number" min="1" value="50" size="6"><button class="btn quiet" id="sStakeBtn">Add stake</button></div></div>
        </div></div>`;
      const opts = [[300, "5 minutes"], [900, "15 minutes"], [3600, "1 hour"], [86400, "1 day"], [7 * 86400, "7 days"], [30 * 86400, "30 days"]].filter(([s]) => s <= 30 * S.DAY);
      $("#iExp").innerHTML = opts.map(([s, l]) => `<option value="${s}">${l}</option>`).join("");
      $("#sDays").value = Number(md); $("#sPayout").value = payout;
      $("#iBtn").onclick = (e) => act(e.target, async () => {
        const price = E.parseUnits($("#iPrice").value || "0", S.dec);
        const id = await S.C.manager.nextInvoiceId();
        const r = await send(S.C.manager, "createInvoice", [price, S.now + Number($("#iExp").value), $("#iBuyer").value.trim() || ZERO]);
        const url = location.origin + "/#invoice=" + id;
        $("#iOut").innerHTML = `<div class="invoice-share"><div><span class="eyebrow">INVOICE #${id} · READY TO SHARE</span><a class="share-url" href="${url}">${url}</a></div><button class="btn quiet" id="copyInvoice" type="button">Copy link</button></div>`;
        $("#copyInvoice").onclick = async (ev) => {
          const copyBtn = ev.currentTarget;
          await copyText(url); copyBtn.textContent = "Copied"; setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = "Copy link"; }, 1800);
        };
        return r;
      }, "Invoice created.");
      $("#sDaysBtn").onclick = (e) => act(e.target, () => send(S.C.merchants, "setMaxDays", [Number($("#sDays").value)]), "Plan length updated for new invoices.");
      $("#sPayBtn").onclick = (e) => act(e.target, () => send(S.C.merchants, "setPayout", [$("#sPayout").value.trim()]), "Payout address updated.");
      $("#sStakeBtn").onclick = (e) => act(e.target, async () => { const a = E.parseUnits($("#sStake").value || "0", S.dec); await ensureAllowance(cfg.addresses.merchants, a); return send(S.C.merchants, "addStake", [a]); }, "Stake added.");
    }
    setHTML($("#mStats"), `<div class="stats"><div class="stat"><b class="num">${orderCount}</b><span>Customer orders</span></div><div class="stat"><b class="num">${T(received)}</b><span>Paid out to you (tUSD8)</span></div><div class="stat"><b class="num">${T(stake)}</b><span>Your stake</span></div><div class="stat"><b class="num">${T(expo)} / ${T(stake * 10n)}</b><span>Open plans / limit (10× stake)</span></div><div class="stat"><b>${Number(md) ? dayStr(Number(md) * S.DAY) : "Full only"}</b><span>Longest plan you offer</span></div></div>${active ? "" : `<div class="banner warn">Your stake is below ${T(S.minStake)}, so you cannot take new orders. Add to your stake to continue.</div>`}`);
    // invoices
    const logs = await S.C.manager.queryFilter(S.C.manager.filters.InvoiceCreated(null, S.me), cfg.fromBlock);
    const rows = await Promise.all(logs.reverse().map(async (l) => {
      const id = Number(l.args.invoiceId); const inv = await S.C.manager.invoices(id);
      const open = !inv.used && Number(inv.expiry) >= S.now;
      const chip = inv.used ? `<span class="chip">Closed</span>` : open ? `<span class="chip good">Open</span>` : `<span class="chip warn">Expired</span>`;
      return `<tr><td>#${id}</td><td class="num">${T(inv.price)}</td><td>${chip}</td><td class="invoice-actions">${open ? `<button class="btn quiet" data-copy-invoice="${id}">Copy link</button><button class="btn quiet" data-cancel="${id}">Cancel</button>` : ""}</td></tr>`;
    }));
    setHTML($("#mInvoices"), `<div class="section seller-invoices"><div class="section-heading"><div><div class="eyebrow">ORDER MANAGEMENT</div><h2>Your invoices</h2></div><span class="chip">${rows.length} total</span></div>${rows.length ? `<table class="sched"><tr><td class="muted">Invoice</td><td class="muted">Price</td><td class="muted">Status</td><td></td></tr>${rows.join("")}</table>` : `<p class="empty">No invoices yet. Create one above to share a checkout link.</p>`}</div>`);
    $$('[data-copy-invoice]').forEach((b) => (b.onclick = () => copyText(location.origin + "/#invoice=" + b.dataset.copyInvoice)));
    $$("[data-cancel]").forEach((b) => (b.onclick = () => act(b, () => send(S.C.manager, "cancelInvoice", [Number(b.dataset.cancel)]), "Invoice cancelled.")));
  }

  // ------------------------------------------------------------------ LEND
  function renderLend() {
    $("#view").innerHTML = `<div class="section"><h1>Lend to the pool</h1><p class="muted">Your tUSD8 funds sellers up front. You earn the seller fees and late fees. If a buyer defaults, the loss is shared by all lenders, so the value of a share can go down.</p><div id="lStats"></div></div>
      <div class="cols"><div class="section"><h2>Deposit</h2><div class="field"><label>Amount (tUSD8)</label><input id="lDep" type="number" min="1" value="1000"></div><button class="btn" id="lDepBtn">Deposit</button></div>
      <div class="section"><h2>Withdraw</h2><p class="small muted" id="lNote"></p><div class="row"><button class="btn quiet" data-wd="25">25%</button><button class="btn quiet" data-wd="50">50%</button><button class="btn quiet" data-wd="100">All</button></div></div></div>`;
    $("#lDepBtn").onclick = (e) => act(e.target, async () => { const a = E.parseUnits($("#lDep").value || "0", S.dec); await ensureAllowance(cfg.addresses.pool, a); return send(S.C.pool, "deposit", [a]); }, "Deposited.");
    $$("[data-wd]").forEach((b) => (b.onclick = () => act(b, async () => {
      const sh = await S.C.pool.sharesOf(S.me); const part = (sh * BigInt(b.dataset.wd)) / 100n;
      return send(S.C.pool, "withdraw", [part]);
    }, "Withdrawn.")));
    if (!S.me) { $("#lStats").innerHTML = `<div class="connect-state"><div><b>Connect a wallet to join the pool</b><p class="small muted">Pool figures and your available balance will appear here.</p></div></div>`; $("#lDepBtn").disabled = true; $$('[data-wd]').forEach((b) => b.disabled = true); return; }
    refreshLendLive();
  }
  async function refreshLendLive() {
    if (S.tab !== "lend" || !S.me) return;
    $("#lDepBtn").disabled = false; $$('[data-wd]').forEach((b) => (b.disabled = false));
    const one = 10n ** BigInt(S.dec);
    const [ta, rec, idle, util, price, sh] = await Promise.all([S.C.pool.totalAssets(), S.C.pool.receivables(), S.C.pool.idle(), S.C.pool.utilizationBps(), S.C.pool.previewWithdraw(one), S.C.pool.sharesOf(S.me)]);
    const myVal = await S.C.pool.previewWithdraw(sh);
    setHTML($("#lStats"), `<div class="stats"><div class="stat"><b class="num">${T(ta)}</b><span>Pool size</span></div><div class="stat"><b class="num">${T(rec)}</b><span>Lent out right now</span></div><div class="stat"><b class="num">${T(idle)}</b><span>Cash available</span></div><div class="stat"><b class="num">${(Number(util) / 100).toFixed(1)}%</b><span>In use (limit 80%)</span></div><div class="stat"><b class="num">${Number(E.formatUnits(price, S.dec)).toFixed(4)}</b><span>Value of one share</span></div><div class="stat"><b class="num">${T(myVal)}</b><span>Your balance</span></div></div>`);
    const note = $("#lNote"); if (note) note.textContent = `You can withdraw up to ${T(myVal < idle ? myVal : idle)} right now. Money lent out comes back as buyers pay.`;
  }

  // ------------------------------------------------------------------ ACTIVITY
  const ACT = {
    InvoiceCreated: (a) => `Invoice #${a.invoiceId} for ${T(a.price)} created by ${short(a.merchant)}`,
    FullPurchase: (a) => `${short(a.buyer)} paid ${T(a.price)} in full to ${short(a.merchant)}`,
    PlanCreated: (a) => `${short(a.buyer)} started plan #${a.planId}: ${T(a.price)} in ${a.n} payments`,
    InstallmentPaid: (a) => `Plan #${a.planId}: payment ${Number(a.index) + 1} of ${T(a.amount)} received${a.lateFee > 0n ? ` (late fee ${T(a.lateFee)})` : ""}`,
    CollectFailed: (a) => `Plan #${a.planId}: automatic collection failed (no allowance or balance)`,
    PlanCompleted: (a) => `Plan #${a.planId} paid off by ${short(a.buyer)}`,
    PlanDefaulted: (a) => `Plan #${a.planId} defaulted: ${short(a.buyer)} owes ${T(a.debtAdded)}`,
    DebtRepaid: (a) => `${short(a.buyer)} repaid ${T(a.amount)} of debt`,
    Deposited: (a) => `${short(a.lender)} deposited ${T(a.amount)} into the pool`,
    Withdrawn: (a) => `${short(a.lender)} withdrew ${T(a.amount)} from the pool`,
    TrustGain: (a) => `${short(a.user)} trust +${(Number(a.applied) / 100).toFixed(2)}, now ${score(a.newScore)}`,
    TrustPenalty: (a) => `${short(a.user)} trust −${(Number(a.amount) / 100).toFixed(2)}, now ${score(a.newScore)}`,
    StrikeAdded: (a) => `${short(a.user)} received strike ${a.strikes}`,
    Registered: (a) => `${short(a.merchant)} registered as a seller (up to ${a.maxDays} days)`,
    Slashed: (a) => `${short(a.merchant)} lost ${T(a.amount)} of stake after a default`,
  };
  function renderActivity() {
    $("#view").innerHTML = `<div class="section"><h1>Activity</h1><p class="muted">Every action is a transaction on the chain.</p><label class="small"><input type="checkbox" id="mine"> Only mine</label><ul class="feed" id="feed"></ul></div>`;
    $("#mine").onchange = () => { const f = $("#feed"); delete f.dataset.h; refreshActivity(); };
    refreshActivity();
  }
  async function refreshActivity() {
    if (S.tab !== "activity") return;
    const addrs = ["manager", "pool", "trust", "merchants"].map((k) => cfg.addresses[k]);
    const ifaces = {}; for (const k of ["manager", "pool", "trust", "merchants"]) ifaces[cfg.addresses[k].toLowerCase()] = S.C[k].interface;
    const logs = await S.rpc.getLogs({ address: addrs, fromBlock: cfg.fromBlock, toBlock: "latest" });
    const mine = $("#mine") && $("#mine").checked && S.me ? S.me.toLowerCase() : null;
    const items = [];
    for (const l of logs.reverse()) {
      let p; try { p = ifaces[l.address.toLowerCase()].parseLog(l); } catch (e) { continue; }
      if (!p || !ACT[p.name]) continue;
      if (mine && !p.fragment.inputs.some((i) => i.type === "address" && String(p.args[i.name]).toLowerCase() === mine)) continue;
      items.push(`<li><span>${esc(ACT[p.name](p.args))}</span><span class="hash">${link(l.transactionHash)} · block ${l.blockNumber}</span></li>`);
      if (items.length >= 60) break;
    }
    setHTML($("#feed"), items.join("") || `<li class="empty">Nothing here yet.</li>`);
  }

  // ------------------------------------------------------------------ start
  window.addEventListener("hashchange", route);
  function route() {
    const m = location.hash.match(/invoice=(\d+)/);
    if (m) { S.pendingInvoice = m[1]; go("buy"); return; }
    const t = location.hash.slice(1);
    go(["buy", "sell", "lend", "activity"].includes(t) ? t : S.tab);
  }
  await setupAccounts();
  await refreshHeader();
  route();
  window.__app = S; // for tests
})();
