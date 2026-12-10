// Drives the website in headless Chromium against a LOCAL chain.
// Prereqs: `npx hardhat node`, `node scripts/deploy.js`, `node scripts/serve.js` all running.
// Usage: SHOTS=/some/dir node scripts/ui-test.js
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path");
const URL = process.env.URL || "http://localhost:5173";
const SHOTS = process.env.SHOTS || path.join(__dirname, "..", "shots");
fs.mkdirSync(SHOTS, { recursive: true });
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { ok ? pass++ : fail++; console.log(`   ${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  (" + extra + ")" : ""}`); };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const problems = [];
  let priorToastIds = new Set();
  page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") problems.push("console: " + m.text()); });
  const shot = (n) => page.screenshot({ path: path.join(SHOTS, n + ".png") });
  const clearToasts = async () => { priorToastIds = new Set(await page.locator("#toasts .toast").evaluateAll((items) => items.map((item) => item.dataset.toastId))); };
  const waitToast = async (text, ms = 25000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const r = await page.evaluate(({ text, priorIds }) => {
        const ts = [...document.querySelectorAll(".toast")].filter((toast) => !priorIds.includes(toast.dataset.toastId));
        const e = ts.find((t) => t.classList.contains("error")); if (e) return { err: e.textContent };
        const s = ts.find((t) => t.textContent.includes(text)); return s ? { ok: true } : null;
      }, { text, priorIds: [...priorToastIds] });
      if (r && r.err) throw new Error("Error toast: " + r.err);
      if (r && r.ok) return;
      await page.waitForTimeout(150);
    }
    throw new Error("Timed out waiting for toast: " + text);
  };
  const clickWait = async (sel, text) => { await clearToasts(); await page.click(sel); await waitToast(text); await page.waitForTimeout(400); };
  const pickAccount = async (i) => { await page.selectOption("#acctSel", String(i)); await page.waitForTimeout(900); };
  const faucet = async () => clickWait("#faucet", "test tUSD8 added");
  const tab = async (t) => { await page.click(`[data-tab=${t}]`); await page.waitForTimeout(700); };

  await page.goto(URL);
  await page.waitForSelector("#acctSel");

  console.log("\n== Lender deposits ==");
  await pickAccount(1); await tab("lend"); await faucet();
  await page.fill("#lDep", "1000"); await clickWait("#lDepBtn", "Deposited");
  await page.waitForTimeout(500);
  check("pool shows 1,000", (await page.textContent("#lStats")).includes("1,000"));
  await shot("01-lend");

  console.log("\n== Seller registers and creates invoices ==");
  await pickAccount(3); await faucet(); await tab("sell");
  await page.fill("#rDays", "180"); await clickWait("#rBtn", "registered as a seller");
  await page.waitForSelector("#iBtn");
  await page.fill("#iPrice", "50"); await clickWait("#iBtn", "Invoice created");
  const firstInvoiceLink = await page.locator("#iOut a.share-url").getAttribute("href");
  const inv1 = (firstInvoiceLink.match(/#invoice=(\d+)/) || [])[1] || "";
  check("invoice 1 created", inv1 === "1", "#" + inv1);
  await page.fill("#iPrice", "200"); await clickWait("#iBtn", "Invoice created");
  await page.fill("#iPrice", "50"); await clickWait("#iBtn", "Invoice created");
  await page.selectOption("#iExp", "900");
  await page.fill("#iPrice", "50"); await clickWait("#iBtn", "Invoice created");
  await page.waitForFunction(() => document.querySelectorAll("[data-cancel]").length === 4, null, { timeout: 12000 }).catch(() => {});
  check("seller sees 4 invoices", (await page.$$("[data-cancel]")).length === 4);
  await shot("02-sell");

  console.log("\n== New buyer: plan terms, then installments, then pays off ==");
  await pickAccount(5); await faucet();
  await page.evaluate(() => (location.hash = "#invoice=1")); await page.waitForSelector("#nIn");
  check("ruler shows 50.0 and tier 1", (await page.textContent("#ruler")).includes("50.0") && (await page.textContent("#ruler")).includes("Tier 1"));
  await page.waitForTimeout(500); await shot("03-buy-invoice");
  const prev = await page.textContent("#preview");
  check("preview shows 'Pay now' of 20 (40% of 50)", /Pay now[\s\S]*20/.test(prev), prev.replace(/\s+/g, " ").slice(0, 90));
  check("first plan: down payment slider starts at 40%", (await page.inputValue("#dIn")) === "40");
  await clearToasts(); await page.click("#buyInst"); await waitToast("Plan started"); await page.waitForTimeout(1200);
  check("plan #1 card appears", /PLAN #1/i.test(await page.textContent("#plans")));
  await shot("04-plan-open");
  for (let i = 0; i < 3; i++) { await clickWait("[data-pay]", "Payment received"); await page.waitForTimeout(1200); }
  check("plan shows paid off", (await page.textContent("#plans")).includes("Paid off"));
  const scoreTxt = await page.textContent("#ruler .score");
  const sc = parseFloat(scoreTxt);
  check("trust rose above 50", sc > 50 && sc <= 55, scoreTxt);
  await shot("05-trust-after");

  console.log("\n== Limits shown before sending a transaction ==");
  await page.fill("#invId", "2"); await page.click("#invForm button"); await page.waitForSelector("#preview");
  await page.waitForTimeout(700);
  const warn = await page.textContent("#preview");
  check("200 item shows tier-limit warning and button is disabled", warn.includes("above your tier limit") && (await page.isDisabled("#buyInst")), warn.replace(/\s+/g, " ").slice(-120));
  await shot("06-limit-warning");

  console.log("\n== Bad buyer defaults ==");
  await pickAccount(6); await faucet();
  await page.evaluate(() => (location.hash = "#invoice=3")); await page.waitForSelector("#nIn");
  await page.waitForTimeout(500);
  await page.$eval("#gIn", (el) => { el.value = 1; el.dispatchEvent(new Event("input", { bubbles: true })); });
  await page.waitForTimeout(500);
  await clearToasts(); await page.click("#buyInst"); await waitToast("Plan started"); await page.waitForTimeout(1200);
  for (let i = 0; i < 2; i++) { await clearToasts(); await page.click("[data-warp='8']"); await page.waitForTimeout(900); }
  await page.waitForTimeout(4500);
  check("plan shows 'can be defaulted'", (await page.textContent("#plans")).includes("can be defaulted"));
  await shot("07-overdue");
  await clickWait("[data-default]", "marked as defaulted"); await page.waitForTimeout(1500);
  const rt = await page.textContent("#ruler");
  check("score fell to 20.0 and installments locked", rt.includes("20.0") && rt.includes("locked"));
  check("debt banner offers repayment", (await page.textContent("#debt")).includes("Outstanding debt") && (await page.textContent("#debt")).includes("Repay balance"));
  await shot("08-defaulted");
  // bad buyer tries a new installment plan
  await page.fill("#invId", "4"); await page.click("#invForm button"); await page.waitForTimeout(900);
  check("installments are locked in the UI; full payment offered", (await page.textContent("#invoice")).includes("locked") && !!(await page.$("#buyFull")));
  await shot("09-locked-invoice");

  console.log("\n== Other views ==");
  await tab("activity"); await page.waitForTimeout(800);
  const feed = await page.textContent("#feed");
  check("activity lists trust penalty and default", feed.includes("defaulted") && feed.includes("trust −"));
  await shot("10-activity");
  await tab("lend"); await page.waitForTimeout(800); await shot("11-lend-after-default");
  await tab("sell"); await pickAccount(3); await page.waitForTimeout(1000);
  check("seller is told stake is below minimum after being slashed", (await page.textContent("#mStats")).includes("below"));
  await shot("12-sell-slashed");

  console.log("\n== Mobile ==");
  await page.setViewportSize({ width: 390, height: 844 });
  await pickAccount(5); await tab("buy"); await page.waitForTimeout(1200);
  await shot("13-mobile-buy");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check("no horizontal scroll on phone width", !overflow);

  check("no browser console errors", problems.length === 0, problems.slice(0, 3).join(" | "));
  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==  screenshots in ${SHOTS}`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
