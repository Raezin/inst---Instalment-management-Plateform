const { spawn } = require("node:child_process");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const webRoot = path.join(root, "apps", "web");
const contractsRoot = path.join(root, "packages", "contracts");
const compileScript = path.join(contractsRoot, "scripts", "compile.js");
const cli = path.join(webRoot, "node_modules", "vite", "bin", "vite.js");
const deployments = path.join(root, "packages", "contracts", "deployments.44005.json");

// A fresh Vercel checkout does not contain the ignored contracts/build/*.json
// artifacts. The web build needs those ABI files to emit its config.json.
const compile = spawn(process.execPath, [compileScript], {
  cwd: contractsRoot,
  stdio: "inherit",
});
compile.on("error", (error) => {
  console.error("Could not start the contract compiler:", error.message);
  process.exitCode = 1;
});
compile.on("exit", (code, signal) => {
  if (code !== 0) {
    if (signal) console.error(`Contract compilation stopped by ${signal}.`);
    process.exitCode = code ?? 1;
    return;
  }

  buildWeb();
});

function buildWeb() {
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
child.on("error", (error) => {
  console.error("Could not start the Vite build:", error.message);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  if (signal) {
    console.error(`Vite build stopped by ${signal}.`);
    process.exitCode = 1;
  } else {
    process.exitCode = code ?? 1;
  }
});
}
