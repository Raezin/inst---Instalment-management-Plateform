# inst monorepo

This repository is managed with pnpm workspaces:

- `apps/web/` - frontend application workspace
- `packages/contracts/` - Solidity contracts, compiler scripts, and local deployment/scenario tooling

## Setup

```sh
corepack enable
pnpm install
```

## Workspace commands

```sh
pnpm start              # start the complete local chain + web stack
pnpm compile             # compile contracts
pnpm contracts:node      # start local Hardhat chain
pnpm contracts:scenario  # run the end-to-end scenario (node must be running)
pnpm contracts:deploy    # deploy locally
pnpm test:local          # compile and run the local scenario
pnpm web:test            # run browser walkthrough (start pnpm start first)
pnpm build               # run build scripts across all workspaces
pnpm web:build:aevum     # build static frontend with Aevum addresses for Vercel
```

`pnpm start` compiles contracts, starts Hardhat at port 8545 (or reuses an existing local chain), deploys the contracts, writes `packages/contracts/deployments.local.json`, and starts Vite at <http://localhost:5173>. Press Ctrl+C to stop the servers started by this command.

# Pay-Later contracts (trust-gated installments)

Status: local verification passes (44/44 contract checks, 18/18 browser checks, and production build). The contracts are deployed on QDay Aevum testnet.

## Contracts (`packages/contracts/src/`)
| Contract | Role |
|---|---|
| TrustRegistry | Contract-side trust (0-100.00 in centi-points). Authority. Only the manager writes. Holds DEMO flag (immutable). |
| AgentRiskRegistry | App-side trust. Bounded (-20..+10), expiring (7d), revocable agent modifier. Advisory only. |
| MerchantRegistry | Stake, payout address, merchant max days (0 = full payment only, max 730), exposure cap 10x stake, slashing. |
| LiquidityPool | Lender shares, virtual-share inflation defence, 80% utilization cap, withdrawals from idle cash only. |
| InstallmentManager | Invoices, full purchase, installment plans, collect, default, debt repayment, tier logic. |
| mocks/MockTUSD8 | Local testing only (18 decimals). Aevum tUSD8 uses 6 decimals; contracts and frontend read token decimals at runtime. |

## Deploy order
1. token (real tUSD8 address, or MockTUSD8 locally)
2. TrustRegistry(demo)
3. AgentRiskRegistry()
4. MerchantRegistry(token)
5. LiquidityPool(token)
6. InstallmentManager(token, trust, merchants, pool, agent or 0x0)
7. trust.setManager(manager), merchants.setManager(manager), pool.setManager(manager) (one-time, irreversible)

## Compile

```sh
pnpm contracts:compile
cd packages/contracts
forge build # alternative, requires Foundry
```

## Run locally (verified: 44/44 checks pass)

Needs Node 18+ and pnpm. No Foundry, no accounts, or real funds.

```sh
pnpm install
pnpm contracts:compile
pnpm contracts:node       # terminal 1
pnpm contracts:scenario   # terminal 2
pnpm contracts:deploy     # optional deploy and write deployments.local.json
```

Demo mode makes 1 "day" = 30 seconds, and the scenario fast-forwards the chain clock.
Deploy with `pnpm --filter @inst/contracts deploy false` for real day-length timing.
Always pad gas limits on payInstallment/collect/buy calls (a trust "day" rollover adds a storage write).

## Aevum testnet deployment

The target is QDay Aevum testnet (chain ID `44005`), using the official tUSD8 contract at `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals). The testnet deploy script checks the chain ID, token address, symbol, and decimals before sending transactions. Use a funded test wallet and keep its private key in a local secret/environment manager; do not commit it or paste it into chat.

Copy `packages/contracts/.env.example` to the ignored `packages/contracts/.env.local` and set `PRIVATE_KEY` there to a funded test wallet. `RPC_URL` and `TOKEN_ADDRESS` default to the official Aevum values above; overrides are validated before deployment. Keep `.env.local` private and never commit it or paste the key into chat.

```sh
pnpm --filter @inst/contracts deploy:testnet
```

The script writes `packages/contracts/deployments.44005.json`, including the deployment start block for activity history. `DEMO=true` (the default) sets one contract day to 30 seconds and is immutable after deployment; set `DEMO=false` before deploying for real-length days.

Current deployment:

| Contract | Address |
|---|---|
| TrustRegistry | `0xE2C51E64F664B20720e7b576ba255d20E3208668` |
| AgentRiskRegistry | `0x512f0B628B775981c362C095B41950FC98Efe487` |
| MerchantRegistry | `0x946b456BF6b89F2F189b19e7bB9F07b2e46A029C` |
| LiquidityPool | `0x7D977AAbF37402EF8CDaCF9a2898Ad73c5a073b0` |
| InstallmentManager | `0xfe692Cf22AF35EDf9230345EAD9C4c53C4569c25` |

Run `pnpm web:dev:aevum` to start a separate Aevum-connected frontend at <http://localhost:5174>. `pnpm start` remains the local-chain app at <http://localhost:5173>. Connect a wallet on Aevum testnet (chain ID `44005`) when prompted.

## Wallet profiles and Vercel Postgres

The unauthenticated landing page opens before a wallet connects. First-time wallets sign a one-time wallet challenge, then choose a buyer or seller workspace. Vercel Functions verify the signature and save the profile to Postgres. Sessions use an HttpOnly, same-site cookie; the browser never receives the database connection or session signing secret. The rule-based inst agent shows persistent status and transaction updates; it does not use AI or send transactions without the user's wallet approval.

To enable persistent profiles and deploy on Vercel:

1. Create a Vercel project from this repository with the repository root as its project root. `vercel.json` sets the install command, Aevum build command, output directory, and SPA rewrite.
2. In the Vercel project Storage/Marketplace area, install the **Neon Postgres** integration and connect it to this project. It injects `DATABASE_URL` for the serverless API. Profiles are structured records, so Postgres is used instead of file storage or a deprecated KV product.
3. Add a server-only `AUTH_SECRET` in Vercel Project Settings. Generate a random value of at least 32 characters; do not prefix it with `VITE_`.
4. Deploy from the repository with `vercel --prod`, or connect the repository for automatic deployments. Vercel builds the Vite frontend and deploys the `/api` wallet-auth and profile functions together.
5. For local full-stack development, install the Vercel CLI, link the project, pull its development environment, and use `vercel dev`. Plain `pnpm web:dev:aevum` remains useful for the UI and stores profiles in the current browser only.

The API creates `wallet_profiles` and `wallet_challenges` tables on first use. Challenges expire after five minutes and can only be used once. The profile API derives the wallet address from the signed, HttpOnly session rather than trusting an address sent by the browser.
