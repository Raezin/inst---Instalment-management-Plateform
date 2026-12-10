const { spawn } = require("node:child_process");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const webRoot = path.join(root, "apps", "web");
const viteCli = path.join(webRoot, "node_modules", "vite", "bin", "vite.js");
const deployments = path.join(root, "packages", "contracts", "deployments.44005.json");

const server = spawn(process.execPath, [viteCli, "--config", "vite.config.mjs", "--host", "0.0.0.0", "--port", "5174", "--strictPort", "--bypass-lock"], {
  cwd: webRoot,
  stdio: "inherit",
  env: {
    ...process.env,
    DEPLOYMENTS_FILE: deployments,
    RPC_URL: "https://rpc-test.qday.info",
    CHAIN_NAME: "QDay Aevum Testnet",
    EXPLORER_URL: "https://explorer-test.qday.info",
    CURRENCY: "tQDAY",
    MOCK_TOKEN: "0",
  },
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.kill(signal));
}
server.on("exit", (code) => process.exit(code ?? 0));
