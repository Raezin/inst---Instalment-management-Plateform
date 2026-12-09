// Serves the inst website and a generated /config.json.
// Usage: node scripts/serve.js [deploymentsFile]
const http = require("http"), fs = require("fs"), path = require("path");
const appRoot = path.resolve(__dirname, "..");
const contractsRoot = path.resolve(appRoot, "..", "..", "packages", "contracts");
const depFile = path.resolve(process.argv[2] || path.join(contractsRoot, "deployments.local.json"));
const PORT = Number(process.env.PORT || 5173);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml" };

function config() {
  const d = JSON.parse(fs.readFileSync(depFile, "utf8"));
  const abi = (n) => JSON.parse(fs.readFileSync(path.join(contractsRoot, "build", n + ".json"), "utf8")).abi;
  const rpc = process.env.RPC_URL || "http://127.0.0.1:8545";
  const dev = /127\.0\.0\.1|localhost/.test(rpc);
  const isLocalFile = path.basename(depFile) === "deployments.local.json";
  return {
    addresses: { token: d.token, trust: d.trust, agent: d.agent, merchants: d.merchants, pool: d.pool, manager: d.manager },
    abis: { token: abi("MockTUSD8"), trust: abi("TrustRegistry"), agent: abi("AgentRiskRegistry"), merchants: abi("MerchantRegistry"), pool: abi("LiquidityPool"), manager: abi("InstallmentManager") },
    demo: !!d.demo,
    mockToken: process.env.MOCK_TOKEN ? process.env.MOCK_TOKEN === "1" : isLocalFile,
    fromBlock: d.fromBlock || 0,
    chain: { id: d.chainId || 31337, name: process.env.CHAIN_NAME || (dev ? "Local test chain" : "Aevum testnet"), rpc, explorer: process.env.EXPLORER_URL || "", currency: process.env.CURRENCY || "ETH", dev },
  };
}

http.createServer((req, res) => {
  try {
    const url = decodeURIComponent(req.url.split("?")[0]);
    if (url === "/config.json") { res.writeHead(200, { "content-type": types[".json"], "cache-control": "no-store" }); return res.end(JSON.stringify(config())); }
    let file;
    if (url === "/vendor/ethers.js") file = path.join(appRoot, "node_modules", "ethers", "dist", "ethers.umd.min.js");
    else { file = path.normalize(path.join(appRoot, "web", url === "/" ? "index.html" : url)); if (!file.startsWith(path.join(appRoot, "web"))) { res.writeHead(403); return res.end(); } }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    fs.createReadStream(file).pipe(res);
  } catch (e) { res.writeHead(500); res.end(String(e.message)); }
}).listen(PORT, () => console.log(`inst website: http://localhost:${PORT}   (deployment: ${depFile})`));
