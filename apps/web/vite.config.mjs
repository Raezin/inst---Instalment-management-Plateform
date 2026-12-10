import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { config } = require("./scripts/serve.js");

export default defineConfig({
  root: "web",
  define: { "import.meta.env.VERCEL": JSON.stringify(process.env.VERCEL || "") },
  plugins: [react(), {
    name: "local-deployment-config",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "config.json", source: JSON.stringify(config()) });
    },
    configureServer(server) {
      server.middlewares.use("/config.json", (_req, res) => {
        try {
          res.setHeader("Content-Type", "application/json");
          res.setHeader("Cache-Control", "no-store");
          res.end(JSON.stringify(config()));
        } catch (error) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: error.message }));
        }
      });
    },
  }],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "ethers", test: /node_modules[\\/]ethers[\\/]/, priority: 20 },
            { name: "react-vendor", test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
  server: { host: "0.0.0.0", port: 5173, strictPort: true },
});
