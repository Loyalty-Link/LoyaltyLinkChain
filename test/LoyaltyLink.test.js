import assert from "node:assert/strict";
import { describe, it } from "node:test";
import hre from "hardhat";
import { parseEventLogs } from "viem";

const network = hre.network;
const { viem, provider } = await (network.create ? network.create() : network.connect());

async function advanceTo(timestamp) {
  await provider.request({ method: "evm_setNextBlockTimestamp", params: [Number(timestamp)] });
  await provider.request({ method: "evm_mine", params: [] });
}

async function fixture() {
  const [admin, cafe, gym, cinema, customer, outsider] = await viem.getWalletClients();
  const contract = await viem.deployContract("LoyaltyLink", [
    [cafe.account.address, gym.account.address, cinema.account.address],
    [1n, 1n, 2n],
    10n,
  ]);
  const c = cafe.account.address;
  const g = gym.account.address;
  const m = cinema.account.address;
  const u = customer.account.address;

  await contract.write.setRate([c, m, 1n, 2n], { account: admin.account });
  await contract.write.setRate([c, g, 1n, 1n], { account: admin.account });

  const publicClient = await viem.getPublicClient();
  async function readEvent(hash, eventName) {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, "success");
    const events = parseEventLogs({ abi: contract.abi, logs: receipt.logs, eventName });
    assert.equal(events.length, 1);
    return events[0].args;
  }

  async function earnCafePoints() {
    await contract.write.createPurchase([u, 1000n], { account: cafe.account });
    return contract.write.completePurchase([1n], { account: cafe.account });
  }

  return { contract, admin, cafe, gym, cinema, customer, outsider, c, g, m, u, earnCafePoints, readEvent };
}

describe("LoyaltyLink", () => {
  it("isolates two customers' balances, purchases, exchanges and redemption permissions", async () => {
    const { contract, cafe, cinema, customer, outsider, c, m, u, earnCafePoints } = await fixture();
    const second = outsider.account.address;
    await earnCafePoints();
    await contract.write.createPurchase([second, 300n], { account: cafe.account });
    await contract.write.completePurchase([2n], { account: cafe.account });
    assert.equal(await contract.read.balanceOf([u, c]), 100n);
    assert.equal(await contract.read.balanceOf([second, c]), 30n);
    await contract.write.exchange([c, m, 100n, 50n], { account: customer.account });
    assert.equal(await contract.read.balanceOf([second, c]), 30n);
    assert.equal(await contract.read.balanceOf([second, m]), 0n);
    await contract.write.createPurchase([u, 200n], { account: cinema.account });
    await assert.rejects(contract.write.redeem([3n, 1n], { account: outsider.account }), /WrongCustomer/);
    await contract.write.redeem([3n, 50n], { account: customer.account });
    assert.equal((await contract.read.purchaseOf([3n]))[1].toLowerCase(), u.toLowerCase());
    assert.equal((await contract.read.purchaseOf([2n]))[1].toLowerCase(), second.toLowerCase());
    assert.equal(await contract.read.balanceOf([second, c]), 30n);
  });

  it("awards café points, exchanges them atomically, records compensation and applies a partial cinema discount", async () => {
    const { contract, cafe, cinema, customer, c, m, u, earnCafePoints, readEvent } = await fixture();
    const earned = await readEvent(await earnCafePoints(), "PurchaseCompleted");
    assert.equal(earned.paidCents, 1000n);
    assert.equal(earned.pointsEarned, 100n);
    assert.equal(await contract.read.balanceOf([u, c]), 100n);

    assert.deepEqual(await contract.read.rateOf([c, m]), [1n, 2n]);
    assert.deepEqual(await contract.read.quoteExchange([c, m, 100n]), [50n, 100n]);
    const exchanged = await readEvent(
      await contract.write.exchange([c, m, 100n, 50n], { account: customer.account }),
      "PointsExchanged",
    );
    assert.equal(exchanged.pointsIn, 100n);
    assert.equal(exchanged.pointsOut, 50n);
    assert.equal(exchanged.compensationCents, 100n);
    assert.equal(exchanged.fromPartner.toLowerCase(), cafe.account.address.toLowerCase());
    assert.equal(await contract.read.balanceOf([u, c]), 0n);
    assert.equal(await contract.read.balanceOf([u, m]), 50n);
    assert.equal(await contract.read.obligationOf([c, m]), 100n);
    assert.equal(await contract.read.obligationOf([m, c]), 0n);

    const purchase = await readEvent(
      await contract.write.createPurchase([u, 600n], { account: cinema.account }),
      "PurchaseCreated",
    );
    assert.equal(purchase.purchaseId, 2n);
    const redeemed = await readEvent(
      await contract.write.redeem([purchase.purchaseId, 50n], { account: customer.account }),
      "PointsRedeemed",
    );
    assert.equal(redeemed.discountCents, 100n);
    assert.equal(await contract.read.balanceOf([u, m]), 0n);
    const completed = await readEvent(
      await contract.write.completePurchase([purchase.purchaseId], { account: cinema.account }),
      "PurchaseCompleted",
    );
    assert.equal(completed.paidCents, 500n);
    assert.equal(completed.pointsEarned, 50n);
    assert.deepEqual((await contract.read.purchaseOf([purchase.purchaseId])).slice(2), [600n, 100n, 50n, true]);
    assert.equal(await contract.read.balanceOf([u, m]), 50n);
    assert.equal(await contract.read.obligationOf([c, m]), 100n);
  });

  it("completes a fully covered purchase with zero payment and zero new points", async () => {
    const { contract, cinema, customer, c, m, u, earnCafePoints, readEvent } = await fixture();
    await earnCafePoints();
    await contract.write.exchange([c, m, 100n, 50n], { account: customer.account });
    await contract.write.createPurchase([u, 100n], { account: cinema.account });
    await contract.write.redeem([2n, 50n], { account: customer.account });

    const completed = await readEvent(
      await contract.write.completePurchase([2n], { account: cinema.account }),
      "PurchaseCompleted",
    );
    assert.equal(completed.paidCents, 0n);
    assert.equal(completed.pointsEarned, 0n);
    assert.equal(await contract.read.balanceOf([u, m]), 0n);
    assert.equal(await contract.read.obligationOf([c, m]), 100n);
  });

  it("rounds the points needed for full coverage up and caps the discount at the exact purchase price", async () => {
    const { contract, cinema, customer, m, u, readEvent } = await fixture();
    await contract.write.createPurchase([u, 520n], { account: cinema.account });
    await contract.write.completePurchase([1n], { account: cinema.account });
    await contract.write.createPurchase([u, 101n], { account: cinema.account });

    await assert.rejects(contract.write.redeem([2n, 52n], { account: customer.account }), /InvalidDiscount/);
    const redeemed = await readEvent(
      await contract.write.redeem([2n, 51n], { account: customer.account }),
      "PointsRedeemed",
    );
    assert.equal(redeemed.points, 51n);
    assert.equal(redeemed.discountCents, 101n);
    const completed = await readEvent(
      await contract.write.completePurchase([2n], { account: cinema.account }),
      "PurchaseCompleted",
    );
    assert.equal(completed.paidCents, 0n);
    assert.equal(completed.pointsEarned, 0n);
    assert.equal(await contract.read.balanceOf([u, m]), 1n);
  });

  it("restricts rate changes and purchase operations to the assigned roles", async () => {
    const { contract, cafe, gym, customer, outsider, c, m, u } = await fixture();
    await assert.rejects(contract.write.setRate([c, m, 1n, 1n], { account: cafe.account }), /NotAdmin/);
    await assert.rejects(contract.write.createPurchase([u, 1000n], { account: outsider.account }), /UnauthorisedPartner/);
    await contract.write.createPurchase([u, 1000n], { account: cafe.account });
    await assert.rejects(contract.write.completePurchase([1n], { account: gym.account }), /WrongPartner/);
    await assert.rejects(contract.write.redeem([1n, 1n], { account: outsider.account }), /WrongCustomer/);
    await contract.write.completePurchase([1n], { account: cafe.account });
    await assert.rejects(contract.write.completePurchase([1n], { account: cafe.account }), /PurchaseAlreadyCompleted/);
    await assert.rejects(contract.write.redeem([1n, 1n], { account: customer.account }), /PurchaseAlreadyCompleted/);
    assert.equal(await contract.read.balanceOf([u, c]), 100n);
  });

  it("rejects invalid exchanges without changing balances or compensation", async () => {
    const { contract, customer, c, g, m, u, earnCafePoints } = await fixture();
    await earnCafePoints();
    assert.deepEqual(await contract.read.quoteExchange([c, m, 3n]), [1n, 2n]);
    await assert.rejects(contract.write.exchange([c, m, 1n, 0n], { account: customer.account }), /ZeroExchangeOutput/);
    await assert.rejects(contract.write.exchange([c, m, 102n, 51n], { account: customer.account }), /InsufficientPoints/);
    await assert.rejects(contract.write.exchange([c, m, 100n, 51n], { account: customer.account }), /MinimumOutputNotMet/);
    await assert.rejects(contract.write.exchange([m, g, 10n, 1n], { account: customer.account }), /RouteUnavailable/);
    assert.equal(await contract.read.balanceOf([u, c]), 100n);
    assert.equal(await contract.read.balanceOf([u, m]), 0n);
    assert.equal(await contract.read.obligationOf([c, m]), 0n);
  });

  it("rejects overspending, excessive discounts, and a second application to the same purchase", async () => {
    const { contract, cinema, customer, c, m, u, earnCafePoints } = await fixture();
    await earnCafePoints();
    await contract.write.exchange([c, m, 100n, 50n], { account: customer.account });
    await contract.write.createPurchase([u, 200n], { account: cinema.account });
    await assert.rejects(contract.write.redeem([2n, 51n], { account: customer.account }), /InsufficientPoints/);

    await contract.write.createPurchase([u, 50n], { account: cinema.account });
    await assert.rejects(contract.write.redeem([3n, 26n], { account: customer.account }), /InvalidDiscount/);
    await contract.write.redeem([3n, 25n], { account: customer.account });
    await assert.rejects(contract.write.redeem([3n, 1n], { account: customer.account }), /AlreadyRedeemed/);
    assert.equal(await contract.read.balanceOf([u, m]), 25n);
  });

  it("expires earned points after exactly 365 days and spends the oldest first", async () => {
    const { contract, cafe, customer, c, u, earnCafePoints } = await fixture();
    const hash = await earnCafePoints();
    const publicClient = await viem.getPublicClient();
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
    const [firstExpiry, firstPoints] = await contract.read.nextExpiry([u, c]);
    assert.equal(firstPoints, 100n);
    assert.equal(await contract.read.POINT_VALIDITY(), 365n * 86400n);
    assert.equal(firstExpiry, block.timestamp + 365n * 86400n);
    await advanceTo(firstExpiry - 300n * 86400n);
    await contract.write.createPurchase([u, 1000n], { account: cafe.account });
    await contract.write.completePurchase([2n], { account: cafe.account });
    await contract.write.createPurchase([u, 500n], { account: cafe.account });
    await contract.write.redeem([3n, 40n], { account: customer.account });
    assert.deepEqual(await contract.read.nextExpiry([u, c]), [firstExpiry, 60n]);
    await advanceTo(firstExpiry - 1n);
    assert.equal(await contract.read.balanceOf([u, c]), 160n);
    await advanceTo(firstExpiry);
    assert.equal(await contract.read.balanceOf([u, c]), 100n);
    const [secondExpiry, secondPoints] = await contract.read.nextExpiry([u, c]);
    assert.ok(secondExpiry > firstExpiry);
    assert.equal(secondPoints, 100n);
    await advanceTo(secondExpiry);
    assert.equal(await contract.read.balanceOf([u, c]), 0n);
    assert.deepEqual(await contract.read.nextExpiry([u, c]), [0n, 0n]);
    await contract.write.createPurchase([u, 100n], { account: cafe.account });
    await assert.rejects(contract.write.redeem([4n, 1n], { account: customer.account }), /InsufficientPoints/);
  });

  it("preserves the original expiration across exchange, including mixed lots and rounding", async () => {
    const { contract, cafe, cinema, customer, c, m, u } = await fixture();
    await contract.write.createPurchase([u, 10n], { account: cafe.account });
    await contract.write.completePurchase([1n], { account: cafe.account });
    const [firstExpiry] = await contract.read.nextExpiry([u, c]);
    await advanceTo(firstExpiry - 300n * 86400n);
    await contract.write.createPurchase([u, 30n], { account: cafe.account });
    await contract.write.completePurchase([2n], { account: cafe.account });
    await contract.write.createPurchase([u, 100n], { account: cinema.account });
    await contract.write.completePurchase([3n], { account: cinema.account });
    await contract.write.exchange([c, m, 4n, 2n], { account: customer.account });
    assert.equal(await contract.read.balanceOf([u, c]), 0n);
    assert.equal(await contract.read.balanceOf([u, m]), 12n);
    assert.deepEqual(await contract.read.nextExpiry([u, m]), [firstExpiry, 1n]);
    await advanceTo(firstExpiry);
    assert.equal(await contract.read.balanceOf([u, m]), 11n);
    assert.equal(await contract.read.obligationOf([c, m]), 4n);
  });

  it("cannot exchange expired points and failed spending leaves valid lots intact", async () => {
    const { contract, cafe, customer, c, m, u, earnCafePoints } = await fixture();
    await earnCafePoints();
    const [firstExpiry] = await contract.read.nextExpiry([u, c]);
    await advanceTo(firstExpiry - 100n * 86400n);
    await contract.write.createPurchase([u, 100n], { account: cafe.account });
    await contract.write.completePurchase([2n], { account: cafe.account });
    await advanceTo(firstExpiry);
    await assert.rejects(contract.write.exchange([c, m, 12n, 6n], { account: customer.account }), /InsufficientPoints/);
    assert.equal(await contract.read.balanceOf([u, c]), 10n);
    assert.equal(await contract.read.balanceOf([u, m]), 0n);
    assert.equal(await contract.read.obligationOf([c, m]), 0n);
    await contract.write.exchange([c, m, 10n, 5n], { account: customer.account });
    assert.equal(await contract.read.balanceOf([u, m]), 5n);
  });

  it("awards uncapped points from confirmed payments and rounds down", async () => {
    const { contract, gym, g, u } = await fixture();
    await contract.write.createPurchase([u, 100_000n], { account: gym.account });
    await contract.write.completePurchase([1n], { account: gym.account });
    assert.equal(await contract.read.balanceOf([u, g]), 10_000n);
    await contract.write.createPurchase([u, 109n], { account: gym.account });
    await contract.write.completePurchase([2n], { account: gym.account });
    assert.equal(await contract.read.balanceOf([u, g]), 10_010n);
  });
});
