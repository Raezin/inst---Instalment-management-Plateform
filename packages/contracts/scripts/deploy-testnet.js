// Deploys to a live testnet (Aevum / QDay) using the REAL tUSD8 token.
//
//   PRIVATE_KEY=<funded test wallet key> [DEMO=false] \
//     node scripts/deploy-testnet.js
//
// DEMO=true (default) makes 1 "day" = 30 seconds so a full cycle can be shown live in a demo.
// It is fixed at deploy time and cannot be flipped later. Testnet only.
const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");
const { deployAll } = require("./deploy");

const AEVUM_TESTNET_CHAIN_ID = 44005n;
const AEVUM_TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";

// Optional ignored local config, so a test key never needs to be pasted into a command or chat.
const localEnv = path.join(__dirname, "..", ".env.local");
if (fs.existsSync(localEnv)) {
  for (const line of fs.readFileSync(localEnv, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1] in process.env) continue;
    const value = match[2].replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_all, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted);
    process.env[match[1]] = value;
  }
}

(async () => {
  const RPC_URL = process.env.RPC_URL || "https://rpc-test.qday.info";
  const PRIVATE_KEY = process.env.PRIVATE_KEY;
  const TOKEN_ADDRESS = process.env.TOKEN_ADDRESS || AEVUM_TUSD8;
  const demo = process.env.DEMO !== "false";
  if (!PRIVATE_KEY) {
    console.error("Set PRIVATE_KEY to a funded test wallet in your local environment (and optionally DEMO=false)."); process.exit(1);
  }
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const net = await provider.getNetwork();
  if (net.chainId !== AEVUM_TESTNET_CHAIN_ID) {
    throw new Error(`Refusing deployment: RPC chain ID is ${net.chainId}; expected QDay Aevum testnet (${AEVUM_TESTNET_CHAIN_ID}).`);
  }
  if (TOKEN_ADDRESS.toLowerCase() !== AEVUM_TUSD8.toLowerCase()) {
    throw new Error(`Refusing deployment: TOKEN_ADDRESS must be the official Aevum testnet tUSD8 contract (${AEVUM_TUSD8}).`);
  }
  const wallet = new ethers.NonceManager(new ethers.Wallet(PRIVATE_KEY, provider));
  const who = await wallet.getAddress();
  console.log(`Network chainId=${net.chainId}  deployer=${who}  balance=${ethers.formatEther(await provider.getBalance(who))}`);

  // sanity: the token must look like an ERC-20 with the decimals we expect to handle
  const erc20 = new ethers.Contract(TOKEN_ADDRESS, ["function decimals() view returns (uint8)", "function symbol() view returns (string)"], provider);
  const [symbol, decimals] = await Promise.all([erc20.symbol(), erc20.decimals()]);
  if (symbol !== "tUSD8" || decimals !== 6n) throw new Error(`Refusing deployment: expected tUSD8 with 6 decimals; got ${symbol} with ${decimals}.`);
  console.log(`Token ${symbol} decimals=${decimals}`);

  const orig = wallet.sendTransaction.bind(wallet); // pad gas: estimates can miss a storage write
  wallet.sendTransaction = async (tx) => {
    if (!tx.gasLimit) { try { tx.gasLimit = ((await provider.estimateGas({ ...tx, from: who })) * 13n) / 10n; } catch { /* let node report */ } }
    return orig(tx);
  };

  const c = await deployAll(wallet, { demo, tokenAddress: TOKEN_ADDRESS });
  const out = { chainId: Number(net.chainId), demo, deployer: who };
  for (const [k, v] of Object.entries(c)) out[k] = await v.getAddress();
  const deploymentReceipts = await Promise.all(Object.values(c)
    .map((contract) => contract.deploymentTransaction?.())
    .filter(Boolean)
    .map((tx) => provider.getTransactionReceipt(tx.hash)));
  out.fromBlock = Math.min(...deploymentReceipts.filter(Boolean).map((receipt) => receipt.blockNumber));
  const file = path.join(__dirname, "..", `deployments.${net.chainId}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(out, "\nSaved to", file);
})().catch((e) => { console.error(e); process.exit(1); });
