const { spawn } = require("node:child_process");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const webRoot = path.join(root, "apps", "web");
const cli = path.join(webRoot, "node_modules", "vite", "bin", "vite.js");
const deployments = path.join(root, "packages", "contracts", "deployments.44005.json");
const child = spawn(process.execPath, [cli, "build", "--config", "vite.config.mjs"], {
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
child.on("exit", (code) => process.exit(code ?? 0));
