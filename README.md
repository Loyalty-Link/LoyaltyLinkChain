# LoyaltyLink Chain

This repository contains the LoyaltyLink Solidity contract, Besu network configuration, deployment scripts, and Hardhat tests. The contract handles points, purchases, and simulated obligations between demo partners. See [the prototype specification](docs/spec.md) for the business rules and interface.

For the complete demo, clone this repository as `LoyaltyLinkChain` next to `LoyaltyLinkUI`. Run `docker compose up --build --wait` from the `LoyaltyLinkUI` directory.

## Besu demo network

The Compose stack starts four directly connected QBFT validators: Café, Cinema, Gym, and Operator. The `init` job generates distinct validator identities and funded demo accounts on first boot and reuses them on later boots. The `deploy` job deploys one shared contract, sets the six exchange rates, and publishes the app configuration. It records the signed deployment before sending it so the same transaction can be recovered on restart.

## Contract development

To develop and test the contract independently, use Node.js 24 and npm:

```sh
npm ci
npm test
npm run dev:chain
```

The last command starts the single-node Hardhat development environment at `127.0.0.1:8545`, deploys the contract and writes its address and ABI to `runtime/loyalty.json`. Set `LOYALTY_CONFIG_FILE` to write the deployment configuration elsewhere. Restarting this development node creates a fresh ledger.
