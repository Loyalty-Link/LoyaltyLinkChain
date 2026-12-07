# LoyaltyLink Chain

This repository contains the LoyaltyLink Solidity contract, Hardhat configuration, deployment scripts, and tests. The contract handles points, purchases, and simulated obligations between demo partners. See [the prototype specification](docs/spec.md) for the business rules and interface.

For the complete demo, clone this repository as `LoyaltyLinkChain` next to `LoyaltyLinkUI`. Run `docker compose up --build --wait` from the `LoyaltyLinkUI` directory.

To develop and test the contract independently, use Node.js 24 and npm:

```sh
npm ci
npm test
npm run dev:chain
```

The last command starts the local RPC node at `127.0.0.1:8545`, deploys the contract and writes its address and ABI to `runtime/loyalty.json`. Set `LOYALTY_CONFIG_FILE` to write the deployment configuration elsewhere. Restarting the local node creates a fresh demo ledger.
