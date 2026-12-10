# LoyaltyLink demo specification

LoyaltyLink connects the separate loyalty programmes of a café, a gym and a cinema. A customer earns points after a partner confirms a simulated purchase, manually exchanges points in the app, and applies the destination partner's points to a new purchase. The same app provides a customer view and a partner portal. Four Besu QBFT validators run on one PC and share one Solidity contract. The contract restricts partner operations by account.

## Business rules

- All currency amounts are integer euro cents. Points are whole integers. The café and gym redeem 1 point for 1 cent. The cinema redeems 1 point for 2 cents. Each partner awards 10 points per euro actually paid, rounded down, up to 100 points per purchase. Prices and rates below are demo settings.
- A partner opens a purchase for a specific customer and a positive price. The customer may redeem that partner's points once per open purchase. The maximum number of points is the price divided by the redemption value, rounded up. The discount is capped at the price. A fully covered purchase leaves zero cents payable, including when a final whole point covers the remaining fraction. The partner closes the purchase, confirming the simulated payment, and the contract awards points once based on the amount actually paid. A fully covered purchase earns zero points.
- Exchange is manual and atomic. Every enabled direction uses a fixed rational rate. The demo enables all six directions based on redemption value, e.g. 100 café points become 50 cinema points. Fractional output rounds down. The contract rejects zero output and respects the minimum output accepted by the customer. Balances are scoped to the customer and issuing partner.
- At exchange, the source partner owes the destination partner the redemption value of the credited points. Record the cumulative obligation in cents for that directed pair. Redemption does not create another obligation. Monetary settlement and purchase payments are simulated. The demo has no commission, expiry or refund flow.
- Wallets are represented by distinct test addresses for each partner and the customer. On Besu, the web app signs transactions for these demo accounts and submits them via a local RPC proxy. The contract checks the sender's role independently of the validator used.

## Contract interface

Contract name `LoyaltyLink`. Constructor takes `address[] partnerAccounts, uint256[] redemptionCentsPerPoint, uint256 pointsPerEuro, uint256 issuanceCap`. Nonzero partner and rate values denote authorised or enabled entries. Deployment configures the fixture rates. The deploying account is the admin and sets the rates.

| Function | Behaviour / ABI return fields |
| --- | --- |
| `setRate(address fromPartner, address toPartner, uint256 numerator, uint256 denominator)` | Admin-only. Authorised distinct partners, both rate terms positive. |
| `balanceOf(address customer, address partner) view` | `uint256` |
| `rateOf(address fromPartner, address toPartner) view` | `(uint256 numerator, uint256 denominator)`; zero for an unconfigured route. |
| `quoteExchange(address fromPartner, address toPartner, uint256 pointsIn) view` | `(uint256 pointsOut, uint256 compensationCents)` |
| `exchange(address fromPartner, address toPartner, uint256 pointsIn, uint256 minPointsOut)` | Customer spends own source points and gets destination points; updates the obligation. |
| `createPurchase(address customer, uint256 priceCents)` | Partner opens a purchase. IDs start at 1. |
| `purchaseOf(uint256 purchaseId) view` | **Flat tuple** `(address partner, address customer, uint256 priceCents, uint256 discountCents, uint256 redeemedPoints, bool completed)`. Unknown ID returns zero partner. |
| `redemptionCentsPerPoint(address partner) view` | `uint256` |
| `redeem(uint256 purchaseId, uint256 points)` | Assigned customer applies a positive discount once to an open purchase. |
| `completePurchase(uint256 purchaseId)` | Purchase's partner closes it and awards points. |
| `obligationOf(address fromPartner, address toPartner) view` | `uint256` cents |

Log events with exactly these argument names and indexing:

- `PurchaseCreated(uint256 indexed purchaseId, address indexed partner, address indexed customer, uint256 priceCents)`
- `PointsRedeemed(uint256 indexed purchaseId, address indexed partner, address indexed customer, uint256 points, uint256 discountCents)`
- `PurchaseCompleted(uint256 indexed purchaseId, address indexed partner, address indexed customer, uint256 paidCents, uint256 pointsEarned)`
- `PointsExchanged(address indexed customer, address indexed fromPartner, address indexed toPartner, uint256 pointsIn, uint256 pointsOut, uint256 compensationCents)`

## Runtime configuration for the web app

Fetch `/config/loyalty.json` at startup. The deployer supplies `address` (contract), `abi` (JSON ABI array), `chainId` (number), `deploymentBlock` (number), `customer` (address), and `partners` (array of `{id, name, address}` with IDs `cafe`, `gym`, `cinema`). The Besu configuration adds `genesisHash` and `demoKeys` (customer and partner signing keys indexed by address). The browser sends signed transactions to a same-origin endpoint under `/rpc/` with one path for each validator: `cafe`, `cinema`, `gym`, and `operator`. The web server binds to host loopback. Local Hardhat development keeps the unlocked accounts and single `/rpc` path.

## Acceptance scenario

Complete a €10 café purchase for 100 café points. Exchange them for 50 cinema points and observe the café's €1 obligation. Apply the 50 points to a €6 cinema purchase for €1 off and €5 due, then close the purchase. In a separate test, a €1 cinema purchase can be covered in full by 50 cinema points. Repeat the test as needed with a fresh chain. Verify that insufficient balances, unauthorised issuance, a second redemption and points in excess of the full-coverage amount are rejected.
