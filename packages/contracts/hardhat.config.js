// Used ONLY to run a local blockchain (`npx hardhat node`). Contracts are compiled by scripts/compile.js.
module.exports = {
  solidity: "0.8.28",
  networks: { hardhat: { chainId: 31337, hardfork: "shanghai", blockGasLimit: 30_000_000 } },
};
