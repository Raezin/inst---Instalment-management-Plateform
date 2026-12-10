# Pay Later Web

The frontend is a React single-page application built with Vite. It connects directly to the configured EVM network through ethers v6; contract state and payment rules remain on-chain.

## Development

From the repository root, start the complete local stack:

```sh
pnpm install
pnpm start
```

This compiles contracts, starts or reuses the local chain, deploys the contracts, and starts Vite. Open <http://localhost:5173>. Vite serves the React app and `/config.json`; the configuration is generated from the local deployment and ABI files. Press Ctrl+C to stop the servers started by the root command.

## Production build

```sh
pnpm --filter @inst/web build
pnpm --filter @inst/web start
```

The build is written to `apps/web/dist`. The small Node server serves that build and generates `/config.json` from the deployment file. To choose a non-local deployment, pass its path to `scripts/serve.js` or set the corresponding RPC and explorer environment variables.

## Workspaces

- **Customer:** trust profile, invoice checkout, installment preview, payment plans, and debt repayment.
- **Seller:** merchant setup, payout and plan terms, invoice creation and sharing, order totals, invoice management, and stake controls.
- **Pool and Activity:** shared lender position controls and the on-chain event feed.
