// End-to-end walkthrough on a LOCAL node (demo mode: 1 "day" = 30 seconds, time is fast-forwarded).
// Usage:  npx hardhat node   (terminal 1)   then   node scripts/scenario.js   (terminal 2)
const { ethers } = require("ethers");
const { deployAll } = require("./deploy");

const U = 10n ** 18n;
const fmt = (x) => ethers.formatUnits(x, 18);
const score = (c) => Number(c) / 100;
let pass = 0, fail = 0;

function check(name, cond, extra = "") {
  if (cond) { pass++; console.log("   PASS  " + name + (extra ? "  (" + extra + ")" : "")); }
  else { fail++; console.log("   FAIL  " + name + (extra ? "  (" + extra + ")" : "")); }
}
async function expectRevert(name, fn, text) {
  try { await fn(); check(name, false, "did not revert"); }
  catch (e) {
    const msg = String(e.reason || "") + String(e.shortMessage || "") + String(e.message || "");
    check(name, msg.includes(text), msg.includes(text) ? "reverts: " + text : "wrong error: " + msg.slice(0, 160));
  }
}

(async () => {
  const provider = new ethers.JsonRpcProvider("http://127.0.0.1:8545");
  const S = [];
  for (let i = 0; i < 10; i++) {
    const s = await provider.getSigner(i);
    // Gas buffer: estimates are taken before the block is mined, and a trust "day" rollover adds a
    // storage write, so frontends/keepers should always pad gas on these calls.
    const orig = s.sendTransaction.bind(s);
    s.sendTransaction = (tx) => orig({ gasLimit: 5_000_000, ...tx });
    S.push(s);
  }
  const [deployer, lender, merchant, payout, alice, bob, carol, m2, m3] = S;
  const warp = async (s) => { await provider.send("evm_increaseTime", [s]); await provider.send("evm_mine", []); };
  const now = async () => (await provider.getBlock("latest")).timestamp;

  console.log("\n== 0. Deploy (demo mode) ==");
  const { token, trust, agent, merchants, pool, manager } = await deployAll(deployer, { demo: true });
  const addr = {}; for (const [k, v] of Object.entries({ token, trust, agent, merchants, pool, manager })) addr[k] = await v.getAddress();
  const as = (c, s) => c.connect(s);
  const DAY = Number(await trust.DAY());
  check("demo mode on, DAY = 30s", DAY === 30);

  const newInvoice = async (m, price, buyer = ethers.ZeroAddress) => {
    const id = await manager.nextInvoiceId();
    await (await as(manager, m).createInvoice(price, (await now()) + 600, buyer)).wait();
    return id;
  };
  const sendAll = async (txp) => (await txp).wait();

  console.log("\n== 1. Fund accounts, lender deposits, merchants register ==");
  for (const [who, amt] of [[lender, 20000n], [merchant, 500n], [m2, 200n], [m3, 200n], [alice, 1000n], [bob, 1000n], [carol, 1000n]])
    await sendAll(token.mint(await who.getAddress(), amt * U));
  await sendAll(as(token, lender).approve(addr.pool, 20000n * U));
  await sendAll(as(pool, lender).deposit(10000n * U));
  check("pool holds 10,000", (await pool.totalAssets()) === 10000n * U);

  for (const [m, p, days] of [[merchant, payout, 365], [m2, m2, 0], [m3, m3, 60]]) {
    await sendAll(as(token, m).approve(addr.merchants, 500n * U));
    await sendAll(as(merchants, m).register(await p.getAddress(), days));
  }
  check("merchant staked 100 and is active", await merchants.isActive(await merchant.getAddress()));

  console.log("\n== 2. Alice (new wallet): first installment plan, pays everything on time ==");
  for (const w of [alice, bob, carol]) await sendAll(as(token, w).approve(addr.manager, 1000n * U));
  const aliceA = await alice.getAddress();
  check("new wallet starts at 50.00, tier 1", (score(await trust.scoreOf(aliceA)) === 50) && (await manager.effectiveTier(aliceA)) === 1n);

  const inv1 = await newInvoice(merchant, 50n * U);
  const payoutBefore = await token.balanceOf(await payout.getAddress());
  await sendAll(as(manager, alice).buyInstallments(inv1, 3, DAY, 4000));
  const paid = (await token.balanceOf(await payout.getAddress())) - payoutBefore;
  check("merchant paid price minus 1.4% fee immediately (49.3)", fmt(paid) === "49.3", fmt(paid));
  await expectRevert("reusing the invoice fails", () => as(manager, alice).buyInstallments(inv1, 3, DAY, 4000), "invoice used");
  let pl = await manager.plans(1);
  check("plan 1 active, financed 30", pl.status === 1n && fmt(pl.financed) === "30.0");

  for (let i = 0; i < 3; i++) await sendAll(as(manager, alice).payInstallment(1));
  pl = await manager.plans(1);
  const sAlice = score(await trust.scoreOf(aliceA));
  check("plan completed", pl.status === 2n);
  check("trust rose (daily cap +3.00 applies)", sAlice > 50 && sAlice <= 55, "score " + sAlice);
  check("exposure released", (await merchants.exposureOf(await merchant.getAddress())) === 0n);

  console.log("\n== 3. Limits are enforced on the new tier ==");
  const big = await newInvoice(merchant, 200n * U);
  await expectRevert("over outstanding limit (tier 1 = 50)", () => as(manager, alice).buyInstallments(big, 3, DAY, 3000), "over your limit");
  const mid = await newInvoice(merchant, 60n * U);
  await expectRevert("too many installments (tier 1 max 3)", () => as(manager, alice).buyInstallments(mid, 4, DAY, 3000), "too many installments");
  await expectRevert("gap too long (tier 1 max 30 days)", () => as(manager, alice).buyInstallments(mid, 3, DAY * 31, 3000), "gap out of range");
  await expectRevert("deposit below tier minimum (30%)", () => as(manager, alice).buyInstallments(mid, 3, DAY, 1000), "deposit out of range");
  const invFull = await newInvoice(m2, 50n * U);
  await expectRevert("merchant that takes full payment only", () => as(manager, alice).buyInstallments(invFull, 3, DAY, 4000), "full payment only");
  const inv60 = await newInvoice(m3, 50n * U);
  await expectRevert("seller max 60 days caps plan length", () => as(manager, alice).buyInstallments(inv60, 3, DAY * 30, 3000), "plan too long");
  const own = await newInvoice(merchant, 50n * U);
  await expectRevert("merchant cannot buy own invoice", () => as(manager, merchant).buyFull(own), "self-dealing");
  await expectRevert("payout address cannot buy either", () => as(manager, payout).buyFull(own), "self-dealing");

  console.log("\n== 4. Bob defaults ==");
  const bobA = await bob.getAddress();
  const priceBefore = await pool.previewWithdraw(U);
  const inv2 = await newInvoice(merchant, 50n * U);
  await sendAll(as(manager, bob).buyInstallments(inv2, 3, DAY, 4000));
  const planBob = (await manager.nextPlanId()) - 1n;
  await expectRevert("cannot mark default early", () => as(manager, deployer).markDefault(planBob), "not defaultable");
  await warp(DAY * 8 + 5); // first installment now > 7 days overdue
  await expectRevert("cannot pay once defaultable", () => as(manager, bob).payInstallment(planBob), "defaultable");
  await sendAll(as(manager, deployer).markDefault(planBob)); // anyone can call
  const dBob = await manager.debt(bobA);
  check("debt = 30 unpaid + 5% late fee of one installment (30.5)", fmt(dBob) === "30.5", fmt(dBob));
  check("score fell 50 -> 20 and one strike", score(await trust.scoreOf(bobA)) === 20 && (await trust.strikesOf(bobA)) === 1n);
  const priceAfter = await pool.previewWithdraw(U);
  check("default wrote receivables down: lender share price fell", priceAfter < priceBefore, "price/share " + fmt(priceBefore) + " -> " + fmt(priceAfter));
  const bobTry = await newInvoice(m3, 50n * U); // fresh invoice so the revert reason is the debt, not a used invoice
  await expectRevert("blocked from installments while in debt", () => as(manager, bob).buyInstallments(bobTry, 3, DAY, 4000), "clear your debt first");
  check("effective tier is 0 (blocked)", (await manager.effectiveTier(bobA)) === 0n);

  console.log("\n== 5. Merchant is slashed on default ==");
  const mStake = await merchants.stakeOf(await merchant.getAddress());
  check("10% of defaulted 30 = 3 slashed (stake 97)", fmt(mStake) === "97.0", fmt(mStake));
  await expectRevert("slashed below minimum: merchant paused until top-up", () => newInvoice(merchant, 20n * U), "merchant inactive");
  await sendAll(as(merchants, merchant).addStake(50n * U));
  check("merchant active again after top-up", await merchants.isActive(await merchant.getAddress()));

  console.log("\n== 6. Bob can still buy in full, but trust grows only after debt is cleared ==");
  const f1 = await newInvoice(merchant, 20n * U);
  await sendAll(as(manager, bob).buyFull(f1));
  check("full purchase while in debt gives no trust", score(await trust.scoreOf(bobA)) === 20);
  await sendAll(as(manager, bob).repayDebt(bobA, dBob));
  check("debt cleared", (await manager.debt(bobA)) === 0n);
  const f2 = await newInvoice(merchant, 20n * U);
  await sendAll(as(manager, bob).buyFull(f2));
  const sBob = score(await trust.scoreOf(bobA));
  check("after repaying, full purchases rebuild trust slowly (recovery rate)", sBob > 20 && sBob < 22, "score " + sBob);
  const retry = await newInvoice(merchant, 50n * U);
  await expectRevert("still blocked from installments (score < 40)", () => as(manager, bob).buyInstallments(retry, 3, DAY, 4000), "trust too low");

  console.log("\n== 7. Carol: keeper collection, failed pull, late payment ==");
  const carolA = await carol.getAddress();
  const inv3 = await newInvoice(merchant, 50n * U);
  await sendAll(as(manager, carol).buyInstallments(inv3, 2, DAY, 4000));
  const planC = (await manager.nextPlanId()) - 1n;
  await expectRevert("keeper cannot pull before due time", () => manager.collect(planC), "not due yet");
  await warp(DAY + 1);
  check("keeper pulls installment 1 from allowance", await manager.collect.staticCall(planC) === true);
  await sendAll(manager.collect(planC));
  await sendAll(as(token, carol).approve(addr.manager, 0)); // buyer revokes allowance
  await warp(DAY + 10);
  check("failed pull returns false instead of reverting", (await manager.collect.staticCall(planC)) === false);
  const sBefore = score(await trust.scoreOf(carolA));
  await warp(DAY * 2); // now past grace -> late
  await sendAll(as(token, carol).approve(addr.manager, 1000n * U));
  await sendAll(as(manager, carol).payInstallment(planC));
  const pc = await manager.plans(planC);
  check("late payment recorded, late fee charged, trust penalised", pc.lateCount === 1n && pc.lateFees > 0n && score(await trust.scoreOf(carolA)) < sBefore, "score " + sBefore + " -> " + score(await trust.scoreOf(carolA)) + ", late fee " + fmt(pc.lateFees));

  console.log("\n== 8. Agent layer is bounded ==");
  await sendAll(agent.setAttester(await deployer.getAddress(), true));
  await expectRevert("modifier outside [-20,+10] rejected", () => agent.attest(aliceA, 1500, ethers.id("x")), "out of bounds");
  const tBase = await manager.effectiveTier(aliceA);
  await sendAll(agent.attest(aliceA, -2000, ethers.id("ignored 3 reminders")));
  check("agent can lower a wallet (tier -> 0)", (await manager.effectiveTier(aliceA)) === 0n);
  await sendAll(agent.attest(aliceA, 1000, ethers.id("clean history")));
  check("agent lifts by at most one tier", (await manager.effectiveTier(aliceA)) <= tBase + 1n, tBase + " -> " + (await manager.effectiveTier(aliceA)));
  await sendAll(agent.attest(bobA, 1000, ethers.id("try to unlock")));
  check("agent can NOT unlock a blocked wallet", (await manager.effectiveTier(bobA)) === 0n);
  await sendAll(manager.setAgent(ethers.ZeroAddress));
  check("owner kill-switch: agent removed, contract trust only", (await manager.effectiveTier(aliceA)) === tBase);

  console.log("\n== 9. Pause blocks new plans only ==");
  await sendAll(manager.setPaused(true));
  const p1 = await newInvoice(merchant, 50n * U);
  await expectRevert("new installment plan blocked while paused", () => as(manager, alice).buyInstallments(p1, 3, DAY, 4000), "paused");
  const aliceTokBefore = await token.balanceOf(aliceA);
  await sendAll(as(manager, alice).buyFull(p1));
  check("full purchase still works while paused", (await token.balanceOf(aliceA)) === aliceTokBefore - 50n * U);
  await sendAll(manager.setPaused(false));

  console.log("\n== 10. Lender view ==");
  const sh = await pool.sharesOf(await lender.getAddress());
  console.log("   total assets:", fmt(await pool.totalAssets()), " receivables:", fmt(await pool.receivables()), " price/share:", fmt(await pool.previewWithdraw(U)));
  const lenderBefore = await token.balanceOf(await lender.getAddress());
  await sendAll(as(pool, lender).withdraw(sh / 10n));
  const got = (await token.balanceOf(await lender.getAddress())) - lenderBefore;
  check("lender withdraws 10% of shares (~1000.7 incl. earned fees)", got > 1000n * U && got < 1002n * U, fmt(got));

  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
