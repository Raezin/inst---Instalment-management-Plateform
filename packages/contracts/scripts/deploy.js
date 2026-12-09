// Deploys the whole system to a local node and wires it. Usage: node scripts/deploy.js [demo=true|false]
const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");

const art = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "build", n + ".json"), "utf8"));

async function deployContract(name, signer, ...args) {
  const a = art(name);
  const c = await new ethers.ContractFactory(a.abi, a.bytecode, signer).deploy(...args);
  await c.waitForDeployment();
  return c;
}

/// tokenAddress: pass an existing tUSD8 address, or null to deploy MockTUSD8 (18 decimals).
async function deployAll(signer, { demo = true, tokenAddress = null } = {}) {
  const token = tokenAddress
    ? new ethers.Contract(tokenAddress, art("MockTUSD8").abi, signer)
    : await deployContract("MockTUSD8", signer, 18);
  const tokenAddr = await token.getAddress();
  const trust = await deployContract("TrustRegistry", signer, demo);
  const agent = await deployContract("AgentRiskRegistry", signer);
  const merchants = await deployContract("MerchantRegistry", signer, tokenAddr);
  const pool = await deployContract("LiquidityPool", signer, tokenAddr);
  const manager = await deployContract(
    "InstallmentManager", signer, tokenAddr,
    await trust.getAddress(), await merchants.getAddress(), await pool.getAddress(), await agent.getAddress()
  );
  const mAddr = await manager.getAddress();
  await (await trust.setManager(mAddr)).wait();
  await (await merchants.setManager(mAddr)).wait();
  await (await pool.setManager(mAddr)).wait();
  return { token, trust, agent, merchants, pool, manager };
}

module.exports = { deployAll, art };

if (require.main === module) {
  (async () => {
    const demo = process.argv[2] !== "false";
    const provider = new ethers.JsonRpcProvider("http://127.0.0.1:8545");
    const signer = await provider.getSigner(0);
    const c = await deployAll(signer, { demo });
    const out = {};
    for (const [k, v] of Object.entries(c)) out[k] = await v.getAddress();
    out.demo = demo;
    fs.writeFileSync(path.join(__dirname, "..", "deployments.local.json"), JSON.stringify(out, null, 2));
    console.log("Deployed (demo=" + demo + "):\n", out, "\nSaved to deployments.local.json");
  })().catch((e) => { console.error(e); process.exit(1); });
}
