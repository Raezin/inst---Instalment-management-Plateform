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
```

`pnpm start` compiles contracts, starts Hardhat at port 8545 (or reuses an existing local chain), deploys the contracts, writes `packages/contracts/deployments.local.json`, and starts Vite at <http://localhost:5173>. Press Ctrl+C to stop the servers started by this command.

# Pay-Later contracts (trust-gated installments)

Status: local verification passes (44/44 contract checks, 18/18 browser checks, and production build). No Aevum testnet deployment has been made yet.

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

The script writes `packages/contracts/deployments.44005.json`. `DEMO=true` (the default) sets one contract day to 30 seconds and is immutable after deployment; set `DEMO=false` before deploying for real-length days. To serve the deployed app, set `DEPLOYMENTS_FILE` to the absolute path of that file, then run `pnpm build` and `pnpm --filter @inst/web start`. The server uses the Aevum RPC and explorer by default for a non-local deployment; environment variables can override them.
