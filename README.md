# inst: Pay Later for Merchants

`inst` is a web app that lets a buyer pay a merchant now and repay over time. A buyer can also pay the full amount at once. The project includes a merchant portal, a buyer portal, a lender/liquidity portal, smart contracts that keep track of money and repayment, and a small server API for wallet sign-in and user profiles.

This guide explains the project for developers who know the basics of JavaScript and web development but are new to blockchain. It describes what the app does, how its pieces fit together, how to run it, and how to deploy the current demo.

> The deployed contracts and wallet setup in this guide are for the QDay Aevum **test network**. Test network tokens are for demos and have no promise of real-world value.

## What the app does

There are three main kinds of users:

- **Buyer:** connects a wallet, opens a merchant's invoice, and pays now or chooses an installment plan when eligible.
- **Seller (merchant):** registers, sets a payout wallet and plan limits, and creates invoices for buyers.
- **Lender:** puts test tokens into the shared pool. The pool can use that money to pay merchants when a buyer chooses installments.

A typical installment purchase works like this:

1. A seller registers a payout wallet and deposits the required merchant stake. The stake is held by the contracts and helps secure the seller's obligations.
2. The seller creates an invoice and shares its link or code with a buyer.
3. The buyer connects a wallet and chooses full payment or, if eligible, a repayment plan.
4. The buyer approves the token payment in their wallet. For installments, the pool pays the seller up front and records the buyer's debt and schedule. For full payment, the buyer pays the seller directly through the contract flow.
5. The buyer makes scheduled repayments. The app and contracts update the debt and the buyer's on-chain trust record as payments are made.
6. If a payment is missed and the invoice is defaulted, the contracts apply the configured default and merchant-stake rules. A lender can withdraw only the pool funds that are available to withdraw.

The app's built-in **inst agent** is a rule-based helper and status feed. It can explain the next step and surface events or reminders. It is not an AI model, does not make credit decisions by itself, and cannot sign or send a blockchain transaction without the connected wallet approving it.

## Blockchain terms in plain language

| Term | Meaning in this project |
|---|---|
| **Blockchain** | A shared transaction record maintained by many computers. The app uses it to record payments, contracts, and account state. |
| **Smart contract** | A program published on the blockchain. It enforces the project rules and stores data such as invoices, deposits, and repayments. |
| **Wallet** | An app or browser extension that holds an account's private key and asks its owner to approve actions. The app never needs the private key. |
| **Wallet address** | A public account identifier, similar to an account number. It is safe to share to receive tokens. |
| **Transaction** | A requested change to blockchain state, such as paying an invoice. It must be signed by a wallet and normally costs a small network fee. |
| **Gas / tQDAY** | The network fee for a transaction on Aevum. The demo wallet needs test QDAY (tQDAY) to send transactions. |
| **Token / tUSD8** | Digital units used for payments in the demo. Aevum's tUSD8 test token has 6 decimal places; it is not real US dollars. |
| **Test network** | A separate blockchain network for development and demos. Its tokens and transactions are separate from Ethereum mainnet and real money. |
| **Token approval** | A wallet-signed permission allowing a contract to spend a limited amount of a token for a specific action. It is a separate step from the payment itself. |
| **Trust score / tier** | Contract data used to determine which repayment plans a buyer can use. It changes according to the project's rules; it is not a real-world credit bureau score. |
| **Liquidity pool** | A shared pot of tokens supplied by lenders. It can fund eligible installment purchases and has limits on use and withdrawals. |
| **Exposure** | The total amount of outstanding installment debt supported by a merchant's stake. The contracts cap this amount. |

## How the pieces fit together

```mermaid
flowchart LR
  Browser[React + Vite web app] -->|read data and request transactions| Wallet[User wallet]
  Wallet -->|sign approved transactions| Chain[Aevum test network]
  Chain --> Contracts[Pay-later smart contracts]
  Browser -->|signed login challenge and profile requests| API[Vercel serverless API]
  API -->|profiles and temporary login challenges| DB[Neon Postgres]
  Vercel[Vercel hosting] --> Browser
```

The browser is the user interface. It talks directly to the wallet for blockchain actions, and the wallet talks to the Aevum network. A separate Vercel API handles sign-in and profile storage; it does not custody funds or sign blockchain transactions. Vercel serves the built web app and runs the API functions. Neon Postgres is the database connected through Vercel's Marketplace integration.

## Repository layout

| Path | What is there |
|---|---|
| `apps/web/` | React + Vite user interface, wallet connection, dashboards, styling, and browser walkthrough script. |
| `apps/web/web/` | Main browser app source (`src/main.jsx`, `app.js`, `style.css`) and wallet profile client (`src/profileStore.js`). |
| `packages/contracts/src/` | Solidity smart contracts and the local-only mock token. |
| `packages/contracts/scripts/` | Contract compilation, local deployment, Aevum deployment, and demo scenario scripts. |
| `packages/contracts/.env.example` | Template for local testnet deployment settings. Copy it to the ignored `.env.local`; never commit a wallet key. |
| `packages/contracts/deployments.44005.json` | Addresses and deployment information for the current Aevum testnet contracts. |
| `api/` | Vercel serverless endpoints for wallet login and profiles. |
| `server/` | Shared API code for Neon database access and signed, HttpOnly browser sessions. |
| `scripts/` | Root commands that start the local chain and web server or build the Aevum web app. |
| `vercel.json` | Vercel build/output settings and single-page-app route handling. |
| `pnpm-workspace.yaml` | Lists the packages managed together by pnpm. |

## Requirements

- Node.js 18 or newer.
- Corepack, which is included with supported Node.js releases, and pnpm. The repository pins `pnpm@10.34.9` in `package.json`; use Corepack so the intended package manager version is selected.
- For local browser wallet use, a wallet extension configured for the Aevum test network. The local Hardhat demo can also run without a real wallet or test tokens.
- For testnet deployment, a funded Aevum test wallet. Its private key must stay in a local ignored environment file or a secret manager.
- For Vercel profile persistence, a Vercel project connected to the Neon Postgres Marketplace integration and the `DATABASE_URL` and `AUTH_SECRET` environment variables.

## Install and run the full local demo

From the repository root:

```sh
corepack enable
pnpm install
pnpm start
```

`pnpm start` compiles the contracts, starts a local Hardhat blockchain at `http://127.0.0.1:8545` (or reuses a local chain already running there), deploys the demo contracts, writes their addresses to `packages/contracts/deployments.local.json`, and starts the Vite web app at <http://localhost:5173>. Keep that terminal open while using the app. Press **Ctrl+C** to stop the servers started by the command.

This local demo uses a mock token and local test accounts. It does not use real funds or the Aevum network. For an app connected to the deployed Aevum testnet contracts, use the separate command below.

## Useful development commands

Run these from the repository root:

| Command | What it does |
|---|---|
| `pnpm start` | Compile, start/reuse the local chain, deploy locally, and start the web app. |
| `pnpm compile` or `pnpm contracts:compile` | Compile the Solidity contracts. |
| `pnpm contracts:node` | Start only the local Hardhat blockchain. |
| `pnpm contracts:deploy` | Deploy contracts to the local chain. |
| `pnpm contracts:scenario` | Run the scripted local end-to-end scenario; a local chain must already be running. |
| `pnpm test:local` | Compile and run the local contract scenario. |
| `pnpm web:test` | Run the browser walkthrough; start the app with `pnpm start` first. |
| `pnpm build` | Run build scripts in workspaces that define them. |
| `pnpm web:dev` | Start the regular Vite development server. |
| `pnpm web:dev:aevum` | Start a separate Aevum-connected web app at <http://localhost:5174>. |
| `pnpm web:build:aevum` | Build the Aevum-configured static web app into `apps/web/dist`. Vercel uses this command. |

The existing project verification record is 44/44 local contract checks, 18/18 browser checks, and a successful production build. These are recorded project results, not a claim that checks were run while editing this README.

### Run the local contract scenario manually

If you want to manage the chain and scenario in separate terminals:

```sh
pnpm install
pnpm contracts:compile
pnpm contracts:node       # terminal 1: keep running
pnpm contracts:scenario   # terminal 2
```

To deploy to the running local chain separately, run `pnpm contracts:deploy`. The scenario advances the local chain clock to simulate time passing. In demo mode, one contract day is 30 seconds. For a local deployment with normal-length days, use `pnpm --filter @inst/contracts deploy false`.

Installment payment, collection, and purchase transactions may need a larger gas limit when a trust-score day rolls over, because that update writes additional contract data.

## Smart contracts

The contract source is in `packages/contracts/src/`.

| Contract | What it does |
|---|---|
| `TrustRegistry` | Stores the contract-side buyer trust score from 0 to 100.00, represented internally in hundredths (centi-points). Only the installment manager can write scores. It also stores the demo setting, which cannot be changed after deployment. |
| `AgentRiskRegistry` | Stores a limited, temporary modifier to app-side risk/trust information. The modifier is bounded from -20 to +10, expires after 7 days, and can be revoked. It is advisory; it does not replace the contract's main trust rules. |
| `MerchantRegistry` | Stores merchant registration, stake, payout wallet, and the merchant's maximum plan length. A maximum of 0 days means full payment only; the upper limit is 730 days. It caps supported outstanding debt at 10 times the stake and contains the configured slashing behavior. |
| `LiquidityPool` | Accepts lender deposits and issues pool shares that represent each lender's portion. It limits pool utilization to 80%. Withdrawals come from currently idle funds, so funds already used to support purchases are not immediately available. Virtual shares help protect the pool from a share-price manipulation known as an inflation attack. |
| `InstallmentManager` | Creates and manages invoices, full payments, installment plans, collections, defaults, debt repayment, and plan eligibility based on trust tiers. |
| `mocks/MockTUSD8` | A token for local development and tests only. It has 18 decimal places. The Aevum tUSD8 token has 6; the contracts and frontend read the token's decimals at runtime. |

### Contract deployment order

The deployment scripts follow this order because later contracts need the addresses of earlier ones:

1. Choose the payment token: the official tUSD8 token on Aevum, or `MockTUSD8` on a local chain.
2. Deploy `TrustRegistry(demo)`.
3. Deploy `AgentRiskRegistry()`.
4. Deploy `MerchantRegistry(token)`.
5. Deploy `LiquidityPool(token)`.
6. Deploy `InstallmentManager(token, trust, merchants, pool, agent)`; `agent` may be the zero address when it is not used.
7. Set the manager address once in the trust registry, merchant registry, and pool.

The manager links in step 7 are one-time and irreversible. Check all deployed addresses and settings before making them.

To compile with the project's standard compiler:

```sh
pnpm contracts:compile
```

Foundry is an alternative compiler workflow if installed:

```sh
cd packages/contracts
forge build
```

## Aevum testnet

The app's published test deployment uses QDay Aevum testnet, chain ID `44005`. The official tUSD8 token address is `0x456569838f1d43009A91ebA4263147Afd7233483` and it has 6 decimal places. The deployment script checks the chain ID, token address, token symbol, and decimals before deployment. The default RPC is `https://rpc-test.qday.info`.

### Deploy contracts to the test network

1. Make a dedicated test wallet. It needs tQDAY for network fees and tUSD8 if you are going to try token-based features. Do not use a wallet holding real funds.
2. Copy `packages/contracts/.env.example` to `packages/contracts/.env.local`. This `.env.local` file is ignored by Git.
3. Put the test wallet's private key in `PRIVATE_KEY` in that local file. Never put the key in the README, source code, Vercel frontend variables, or chat.
4. Optional: set `RPC_URL` or `TOKEN_ADDRESS` to override the defaults. The script validates the token configuration before sending transactions.
5. Run:

   ```sh
   pnpm --filter @inst/contracts deploy:testnet
   ```

The script writes the resulting addresses and the first deployment block to `packages/contracts/deployments.44005.json`. The first block lets the app find contract activity from the start of this deployment.

`DEMO=true` is the default and means one contract day lasts 30 seconds. This setting is immutable for a deployed `TrustRegistry`; set `DEMO=false` before deploying if you need normal day-length timing. A test-network deployment is separate from local Hardhat deployments.

### Current Aevum deployment

| Contract | Address |
|---|---|
| `TrustRegistry` | `0xE2C51E64F664B20720e7b576ba255d20E3208668` |
| `AgentRiskRegistry` | `0x512f0B628B775981c362C095B41950FC98Efe487` |
| `MerchantRegistry` | `0x946b456BF6b89F2F189b19e7bB9F07b2e46A029C` |
| `LiquidityPool` | `0x7D977AAbF37402EF8CDaCF9a2898Ad73c5a073b0` |
| `InstallmentManager` | `0xfe692Cf22AF35EDf9230345EAD9C4c53C4569c25` |

To open the separate app connected to these contracts, run `pnpm web:dev:aevum` and visit <http://localhost:5174>. Connect a wallet configured for Aevum testnet (chain ID `44005`) when prompted. `pnpm start` continues to use the local chain at <http://localhost:5173>.

### About the merchant stake

The merchant registry has a minimum stake setting enforced by the app/contracts. In the current demo configuration, merchant setup uses 100 tUSD8. This is a product/demo configuration detail; it is not a general blockchain requirement or a hackathon submission requirement. Never send tokens to an address unless you have checked the active network and transaction details in your wallet.

## Wallet sign-in and user profiles

The landing page is available before sign-in. When a wallet connects for the first time, its owner chooses either the buyer portal or the seller portal. That wallet is permanently assigned one role and cannot switch to the other portal. To use both roles, use two different wallets. Buyer and seller dashboards have separate navigation; shared pool and activity tools remain available without changing the wallet's role.

On Vercel, sign-in works like this:

1. The browser asks the API for a random, one-time message that includes the wallet address and chain ID.
2. The wallet signs that message. This is a proof that the user controls that wallet; it is not a token payment and should not cost gas.
3. The API checks the signature, then creates a signed `inst_session` cookie. The cookie is HttpOnly, same-site, and lasts seven days. JavaScript in the page cannot read it.
4. The profile API reads the wallet address from that verified session and stores the wallet's single role in Neon Postgres. It does not trust a wallet address supplied by the page for profile updates. The server rejects attempts to change a wallet's role after registration.

Challenges expire after five minutes and are single-use. The API creates these two database tables the first time they are needed:

- `wallet_profiles`: the wallet address, its one buyer or seller role, and created/updated times.
- `wallet_challenges`: the temporary message, random nonce, chain ID, and expiry time used during sign-in.

The database URL and session-signing secret are server-only. Do not prefix them with `VITE_`; Vite variables with that prefix are exposed to frontend code. If you run the plain Vite app without the wallet-auth API, the UI can keep the profile in that browser's local storage. That local profile is only on that browser and is not shared across devices.

## Deploy the web app and API with Vercel

Vercel hosts the built Vite site and runs the files in `api/` as serverless functions. Neon Postgres, connected through Vercel Marketplace, stores profiles and temporary login challenges. The app does not use Firebase or Firestore.

1. Import this repository into Vercel and use the repository root as the project root.
2. Install the **Neon Postgres** integration from the project's Storage/Marketplace area and connect it to the project. It provides `DATABASE_URL` to the API.
3. Add `AUTH_SECRET` to the Vercel project's server environment variables. Use a randomly generated secret at least 32 characters long. Keep it private and do not name it `VITE_AUTH_SECRET`.
4. Use the Vercel build command `pnpm web:build:aevum` and output directory `apps/web/dist`. These are already set in `vercel.json`. The build generates the Aevum frontend configuration, and the rewrite sends app routes to `index.html` so the single-page app can handle them.
5. Deploy with the Vercel Git integration or the Vercel CLI:

   ```sh
   vercel --prod
   ```

Vercel detects pnpm from the repository's lockfile and package manager declaration; `package.json` pins pnpm 10.34.9. Do not override the install command with a different package-manager version unless you have updated and validated the lockfile with that version.

For local development with the Vercel API and database, install the Vercel CLI, link the project, pull its development environment variables, and run `vercel dev`. Plain `pnpm web:dev:aevum` is useful for frontend-only work, but does not run the Vercel API; its profile fallback is browser-local storage.

## Environment settings and secrets

| Variable | Where | Purpose |
|---|---|---|
| `PRIVATE_KEY` | Local `packages/contracts/.env.local` only | Authorizes a test wallet to deploy contracts. Keep secret; never commit or expose to the browser. |
| `DEMO` | Local contract deployment environment | `true` gives the contracts a 30-second day; `false` uses normal timing. Set before deployment because it is immutable. |
| `RPC_URL` | Optional local contract deployment override | Aevum testnet RPC endpoint. Defaults to the official testnet RPC. |
| `TOKEN_ADDRESS` | Optional local contract deployment override | Token contract to use. Defaults to official Aevum tUSD8 and is validated by the deployment script. |
| `DATABASE_URL` | Vercel server environment, supplied by Neon | Allows serverless functions to access the profile database. Never expose to frontend code. |
| `AUTH_SECRET` | Vercel server environment | Signs and verifies the login session cookie. Use a random secret of at least 32 characters. Never expose to frontend code. |

The contract `.env.local` and Vercel environment settings serve different purposes. The former is for deploying contracts from your machine; the latter is for the website's API. A wallet private key is not needed by the deployed website.

## Current scope and limits

- The current chain integration is Aevum testnet, and the listed contract addresses are test deployments.
- Aevum test token units are for testing and demos, not real dollars. The test wallet needs tQDAY for gas.
- Local Hardhat development uses a mock token with 18 decimals; Aevum tUSD8 has 6. The app reads decimals so displayed and entered amounts can match the active token.
- The 30-second demo day only applies to deployments made with `DEMO=true`; changing a setting in the frontend cannot change an already deployed contract.
- The trust and risk registries implement this demo's rules. They are not a real-world credit score or financial advice.
- The pool has an 80% utilization limit and only pays withdrawals from idle funds. A lender's funds may be in use while installment purchases are outstanding.
- The profile database stores login/profile data, not user private keys or the blockchain's transaction history. Blockchain state remains on the network.
- The inst agent is rule-based. It does not use AI and cannot act as an autonomous wallet.

## Where to start

- To explore the UI and contracts safely: `pnpm start`.
- To try the deployed contracts with a test wallet: `pnpm web:dev:aevum`.
- To understand contract rules: start with the table in [Smart contracts](#smart-contracts), then read `packages/contracts/src/`.
- To understand wallet login and profile storage: read `api/`, `server/`, and `apps/web/web/src/profileStore.js`.
- To publish the web app: follow [Deploy the web app and API with Vercel](#deploy-the-web-app-and-api-with-vercel).
