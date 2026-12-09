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
pnpm compile             # compile contracts
pnpm contracts:node      # start local Hardhat chain
pnpm contracts:scenario  # run the end-to-end scenario (node must be running)
pnpm contracts:deploy    # deploy locally
pnpm test:local          # compile and run the local scenario
pnpm build               # run build scripts across all workspaces
```

# Pay-Later contracts (trust-gated installments)

Status: contracts written and compiling. NOT yet tested or deployed.

## Contracts (`packages/contracts/src/`)
| Contract | Role |
|---|---|
| TrustRegistry | Contract-side trust (0-100.00 in centi-points). Authority. Only the manager writes. Holds DEMO flag (immutable). |
| AgentRiskRegistry | App-side trust. Bounded (-20..+10), expiring (7d), revocable agent modifier. Advisory only. |
| MerchantRegistry | Stake, payout address, merchant max days (0 = full payment only, max 730), exposure cap 10x stake, slashing. |
| LiquidityPool | Lender shares, virtual-share inflation defence, 80% utilization cap, withdrawals from idle cash only. |
| InstallmentManager | Invoices, full purchase, installment plans, collect, default, debt repayment, tier logic. |
| mocks/MockTUSD8 | Local testing only. Use the real tUSD8 address on Aevum. |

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
