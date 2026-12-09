// Deploys to a live testnet (Aevum / QDay) using the REAL tUSD8 token.
//
//   RPC_URL=<aevum rpc> PRIVATE_KEY=<deployer key> TOKEN_ADDRESS=<tUSD8 address> [DEMO=true] \
//     node scripts/deploy-testnet.js
//
// DEMO=true (default) makes 1 "day" = 30 seconds so a full cycle can be shown live in a demo.
// It is fixed at deploy time and cannot be flipped later. Testnet only.
const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");
const { deployAll } = require("./deploy");

(async () => {
  const { RPC_URL, PRIVATE_KEY, TOKEN_ADDRESS } = process.env;
  const demo = process.env.DEMO !== "false";
  if (!RPC_URL || !PRIVATE_KEY || !TOKEN_ADDRESS) {
    console.error("Set RPC_URL, PRIVATE_KEY and TOKEN_ADDRESS (and optionally DEMO=false)."); process.exit(1);
  }
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const net = await provider.getNetwork();
  const wallet = new ethers.NonceManager(new ethers.Wallet(PRIVATE_KEY, provider));
  const who = await wallet.getAddress();
  console.log(`Network chainId=${net.chainId}  deployer=${who}  balance=${ethers.formatEther(await provider.getBalance(who))}`);

  // sanity: the token must look like an ERC-20 with the decimals we expect to handle
  const erc20 = new ethers.Contract(TOKEN_ADDRESS, ["function decimals() view returns (uint8)", "function symbol() view returns (string)"], provider);
  console.log(`Token ${await erc20.symbol()} decimals=${await erc20.decimals()}`);

  const orig = wallet.sendTransaction.bind(wallet); // pad gas: estimates can miss a storage write
  wallet.sendTransaction = async (tx) => {
    if (!tx.gasLimit) { try { tx.gasLimit = ((await provider.estimateGas({ ...tx, from: who })) * 13n) / 10n; } catch { /* let node report */ } }
    return orig(tx);
  };

  const c = await deployAll(wallet, { demo, tokenAddress: TOKEN_ADDRESS });
  const out = { chainId: Number(net.chainId), demo, deployer: who };
  for (const [k, v] of Object.entries(c)) out[k] = await v.getAddress();
  const file = path.join(__dirname, "..", `deployments.${net.chainId}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(out, "\nSaved to", file);
})().catch((e) => { console.error(e); process.exit(1); });
