// Start the local development stack: compile, local EVM, fresh deployment, and Vite.
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const isWindows = process.platform === "win32";
const globalPnpmCli = isWindows && process.env.APPDATA ? path.join(process.env.APPDATA, "npm", "node_modules", "pnpm", "bin", "pnpm.mjs") : "";
const pnpmCommand = globalPnpmCli && fs.existsSync(globalPnpmCli) ? process.execPath : "pnpm";
const pnpmPrefix = pnpmCommand === process.execPath ? [globalPnpmCli] : [];
const useShell = pnpmCommand === "pnpm" && isWindows;
const children = new Set();
let stopping = false;

function runPnpm(args) {
  const result = spawnSync(pnpmCommand, [...pnpmPrefix, ...args], { cwd: root, stdio: "inherit", shell: useShell, windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`pnpm ${args.join(" ")} exited with code ${result.status ?? "unknown"}.`);
}

function launch(args, label) {
  const child = spawn(pnpmCommand, [...pnpmPrefix, ...args], {
    cwd: root,
    stdio: "inherit",
    shell: useShell,
    detached: !isWindows,
    windowsHide: true,
  });
  child.label = label;
  children.add(child);
  child.once("error", (error) => console.error(`[${label}] ${error.message}`));
  child.once("exit", (code, signal) => {
    children.delete(child);
    if (!stopping && (code !== 0 || signal)) console.error(`[${label}] stopped (code=${code}, signal=${signal}).`);
  });
  return child;
}

function childExit(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return resolve({ child, code: child?.exitCode, signal: child?.signalCode });
    child.once("exit", (code, signal) => resolve({ child, code, signal }));
    child.once("error", () => resolve({ child, code: 1, signal: null }));
  });
}

async function rpcChainId() {
  try {
    const response = await fetch("http://127.0.0.1:8545", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      signal: AbortSignal.timeout(1000),
    });
    const body = await response.json();
    return body.result ? Number(BigInt(body.result)) : null;
  } catch { return null; }
}

async function viteIsReady() {
  try {
    const page = await fetch("http://127.0.0.1:5173/", { signal: AbortSignal.timeout(1000) });
    if (!page.ok) return false;
    const response = await fetch("http://127.0.0.1:5173/config.json", { signal: AbortSignal.timeout(1000) });
    const config = await response.json();
    return response.ok && !!config.addresses?.manager;
  } catch { return false; }
}

function viteLockFiles() {
  const roots = [
    path.join(root, "apps", "web", "web", "node_modules", ".vite", "lock"),
    path.join(root, "apps", "web", "node_modules", ".vite", "lock"),
    path.join(root, "node_modules", ".vite", "lock"),
  ];
  return roots.filter((dir) => fs.existsSync(dir)).flatMap((dir) => fs.readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => path.join(dir, name)));
}

async function stopUnhealthyProjectVite() {
  if (await viteIsReady()) return;
  const appRoot = path.resolve(root, "apps", "web");
  const expectedRoot = path.resolve(appRoot, "web").replaceAll("\\", "/").toLowerCase();
  const expectedConfig = path.resolve(appRoot, "vite.config.mjs").replaceAll("\\", "/").toLowerCase();
  for (const file of viteLockFiles()) {
    let record;
    try { record = JSON.parse(fs.readFileSync(file, "utf8")); } catch { continue; }
    if (record.command !== "dev" || String(record.root).replaceAll("\\", "/").toLowerCase() !== expectedRoot || String(record.configFile).replaceAll("\\", "/").toLowerCase() !== expectedConfig) continue;
    if (!Number.isInteger(record.pid) || record.pid < 1 || record.pid === process.pid) continue;
    console.log(`[start] Restarting the old Vite process for this app (PID ${record.pid}) so it can load the current config…`);
    if (isWindows) {
      const result = spawnSync("taskkill", ["/PID", String(record.pid), "/T", "/F"], { encoding: "utf8", windowsHide: true });
      const alreadyStopped = result.status !== 0 && /process .* not found/i.test(`${result.stdout || ""}\n${result.stderr || ""}`);
      if (result.status !== 0 && !alreadyStopped) throw new Error(`Could not stop the previous Vite process (PID ${record.pid}). Close it with Ctrl+C, then run pnpm start again.`);
    } else {
      try { process.kill(record.pid, "SIGTERM"); } catch (error) { if (error.code !== "ESRCH") throw error; }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    try { fs.unlinkSync(file); } catch { /* Vite may already have removed its lock */ }
    return;
  }
}

async function waitForRpc(chain) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (chain.exitCode !== null || chain.signalCode !== null) throw new Error("The local contracts node stopped before its RPC endpoint became ready.");
    if (await rpcChainId() === 31337) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Timed out waiting for the local chain at http://127.0.0.1:8545.");
}

async function stopAll() {
  if (stopping) return;
  stopping = true;
  const active = [...children].filter((child) => child.exitCode === null && child.signalCode === null);
  for (const child of active) {
    if (isWindows) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else { try { process.kill(-child.pid, "SIGTERM"); } catch { /* already exited */ } }
  }
  await Promise.race([
    Promise.all(active.map(childExit)),
    new Promise((resolve) => setTimeout(resolve, 2500)),
  ]);
  if (!isWindows) {
    for (const child of active) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* already exited */ } }
  }
}

async function main() {
  let chain = null;
  try {
    console.log("[start] Compiling contracts…");
    runPnpm(["compile"]);

    const existingChainId = await rpcChainId();
    if (existingChainId !== null && existingChainId !== 31337) throw new Error(`Port 8545 is serving chain ${existingChainId}; expected local chain 31337.`);
    if (existingChainId === 31337) console.log("[start] Reusing local chain at http://127.0.0.1:8545.");
    else {
      console.log("[start] Starting local contracts chain…");
      chain = launch(["contracts:node"], "contracts");
      await waitForRpc(chain);
    }

    console.log("[start] Deploying contracts to the local chain…");
    runPnpm(["contracts:deploy"]);

    let web = null;
    if (await viteIsReady()) console.log("[start] Reusing Vite at http://localhost:5173.");
    else {
      await stopUnhealthyProjectVite();
      console.log("[start] Starting Vite at http://localhost:5173…");
      web = launch(["web:dev"], "web");
      await new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error("Timed out waiting for Vite on port 5173.")), 30000);
        const poll = async () => {
          if (web.exitCode !== null || web.signalCode !== null) { clearTimeout(deadline); reject(new Error("Vite stopped before becoming ready.")); return; }
          if (await viteIsReady()) { clearTimeout(deadline); resolve(); return; }
          setTimeout(poll, 500);
        };
        poll();
      });
    }
    console.log("[start] Local stack ready. Press Ctrl+C to stop servers started by this command.");
    const monitors = [web, chain].filter(Boolean);
    if (monitors.length === 0) await new Promise(() => {});
    const stopped = await Promise.race(monitors.map(childExit));
    if (stopped.child === chain) throw new Error("The local contracts node stopped while the web app was running.");
    if (stopped.child === web && stopped.code !== 0 && stopped.code !== null) process.exitCode = stopped.code;
  } finally {
    await stopAll();
  }
}

process.on("SIGINT", () => { stopAll().finally(() => { process.exitCode = 0; }); });
process.on("SIGTERM", () => { stopAll().finally(() => { process.exitCode = 0; }); });

main().catch(async (error) => {
  console.error(`[start] ${error.message}`);
  process.exitCode = 1;
  await stopAll();
});
