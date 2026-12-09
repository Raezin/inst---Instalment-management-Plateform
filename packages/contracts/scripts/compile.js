// Compiles every contract in ../src with solc-js and OpenZeppelin from node_modules.
const solc = require("solc");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const sources = {};
(function walk(dir) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (p.endsWith(".sol")) {
      const sourcePath = path.relative(root, p).split(path.sep).join("/");
      sources[sourcePath] = { content: fs.readFileSync(p, "utf8") };
    }
  }
})(path.join(root, "src"));

const input = {
  language: "Solidity",
  sources,
  settings: {
    evmVersion: "paris",
    viaIR: true,
    optimizer: { enabled: true, runs: 200 },
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } },
  },
};

function findImports(p) {
  const normalized = p.replace(/\\/g, "/");
  const candidates = [
    path.join(root, "node_modules", normalized),
    path.join(root, normalized),
    path.join(root, "src", normalized),
    path.resolve(root, "src", normalized),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return { contents: fs.readFileSync(c, "utf8") };
  return { error: "not found: " + p };
}

const out = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));
let failed = false;
for (const e of out.errors || []) {
  console.log(e.severity.toUpperCase() + ": " + e.formattedMessage);
  if (e.severity === "error") failed = true;
}
if (failed) process.exit(1);

fs.mkdirSync(path.join(root, "build"), { recursive: true });
for (const file of Object.keys(out.contracts)) {
  const sourceFile = file.split("\\").join("/");
  if (!sourceFile.startsWith("src/")) continue;
  for (const name of Object.keys(out.contracts[file])) {
    const c = out.contracts[file][name];
    const size = c.evm.deployedBytecode.object.length / 2;
    console.log(`OK ${name.padEnd(22)} runtime ${size} bytes ${size > 24576 ? "  <-- OVER 24KB LIMIT" : ""}`);
    fs.writeFileSync(path.join(root, "build", name + ".json"), JSON.stringify({ abi: c.abi, bytecode: "0x" + c.evm.bytecode.object }, null, 2));
  }
}
