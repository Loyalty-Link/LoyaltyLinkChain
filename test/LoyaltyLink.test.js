import assert from "node:assert/strict";
import { describe, it } from "node:test";
import hre from "hardhat";
import { parseEventLogs } from "viem";

const network = hre.network;
const { viem } = await (network.create ? network.create() : network.connect());

async function fixture() {
  const [admin, cafe, gym, cinema, customer, outsider] = await viem.getWalletClients();
  const contract = await viem.deployContract("LoyaltyLink", [
    [cafe.account.address, gym.account.address, cinema.account.address],
    [1n, 1n, 2n],
    10n,
    100n,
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

  it("rounds down and caps points earned from confirmed payments", async () => {
    const { contract, gym, g, u } = await fixture();
    await contract.write.createPurchase([u, 100_000n], { account: gym.account });
    await contract.write.completePurchase([1n], { account: gym.account });
    assert.equal(await contract.read.balanceOf([u, g]), 100n);
    await contract.write.createPurchase([u, 109n], { account: gym.account });
    await contract.write.completePurchase([2n], { account: gym.account });
    assert.equal(await contract.read.balanceOf([u, g]), 110n);
  });
});
