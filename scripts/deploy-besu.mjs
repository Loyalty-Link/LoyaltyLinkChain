import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  createPublicClient, createWalletClient, encodeDeployData, http, keccak256, parseTransaction,
  TransactionReceiptNotFoundError,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { chain, nodes } from "./besu-demo.mjs";
import { definitions, publishConfig, readArtifact } from "./deploy.mjs";

const rpcUrls = process.env.LOYALTY_BESU_RPC_URLS?.split(",") ?? nodes.map((node) => `http://${node}:8545`);
const bootstrapDir = process.env.LOYALTY_BOOTSTRAP_DIR ?? "/bootstrap";
const keys = JSON.parse(await readFile(join(bootstrapDir, "keys.json"), "utf8")).accounts;
const admin = privateKeyToAccount(keys.admin);
const partners = definitions.map(({ id, name }) => ({ id, name, address: privateKeyToAccount(keys[id]).address }));
const { abi, bytecode } = await readArtifact();
const args = [partners.map(({ address }) => address), definitions.map(({ redemptionValue }) => redemptionValue), 10n];

const endpoints = rpcUrls.map((url) => {
  const transport = http(url, { retryCount: 0, timeout: 2500 });
  return {
    client: createPublicClient({ chain, transport }),
    wallet: createWalletClient({ chain, transport, account: admin }),
  };
});

async function findReadyNode() {
  for (let attempt = 0; attempt < 75; attempt++) {
    const probes = await Promise.allSettled(endpoints.map(async (endpoint) => {
      const { client } = endpoint;
      const [id, head] = await Promise.all([client.getChainId(), client.getBlockNumber({ cacheTime: 0 })]);
      if (id !== chain.id || head < 1n) throw new Error("The Besu network has not produced a block yet.");
      return { ...endpoint, head };
    }));
    const ready = probes.filter(({ status }) => status === "fulfilled").map(({ value }) => value);
    if (ready.length) return ready.reduce((best, node) => node.head > best.head ? node : best);
    await delay(1000);
  }
  throw new Error("No Besu validator produced a block during startup.");
}

const { client, wallet } = await findReadyNode();
const { hash: genesisHash } = await client.getBlock({ blockNumber: 0n });
// Bump the journal version when deploying changed contract bytecode.
// Keep the legacy journal and blockchain data intact; restarts reuse this version.
const deploymentFile = join(bootstrapDir, "deployment-v4.json");
let deployment;
try {
  deployment = JSON.parse(await readFile(deploymentFile, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
if (deployment && deployment.genesisHash !== genesisHash) {
  throw new Error("The deployment journal belongs to a different Besu genesis block.");
}
const data = encodeDeployData({ abi, bytecode, args });
if (deployment && parseTransaction(deployment.serializedTransaction).data !== data) {
  throw new Error("The deployment journal was created for a different contract build. Use a new journal version before deploying the updated contract.");
}
if (!deployment) {
  const transaction = await wallet.prepareTransactionRequest({ data, type: "legacy" });
  const serializedTransaction = await admin.signTransaction(transaction);
  deployment = { genesisHash, serializedTransaction, hash: keccak256(serializedTransaction) };
  await writeFile(`${deploymentFile}.tmp`, JSON.stringify(deployment), { mode: 0o600 });
  await rename(`${deploymentFile}.tmp`, deploymentFile);
}

let receipt;
try {
  receipt = await client.getTransactionReceipt({ hash: deployment.hash });
} catch (error) {
  if (!(error instanceof TransactionReceiptNotFoundError)) throw error;
  try {
    await client.sendRawTransaction({ serializedTransaction: deployment.serializedTransaction });
  } catch (sendError) {
    if (!/already known|already imported|nonce too low|replacement transaction underpriced/i.test(sendError.message)) throw sendError;
  }
  receipt = await client.waitForTransactionReceipt({ hash: deployment.hash, timeout: 90000, checkReplacement: false });
}
const address = receipt.contractAddress;
const code = address ? await client.getCode({ address }) : undefined;
if (receipt.status !== "success" || !code || code === "0x") {
  throw new Error("LoyaltyLink deployment failed.");
}

for (const [fromIndex, from] of partners.entries()) {
  for (const [toIndex, to] of partners.entries()) {
    if (fromIndex === toIndex) continue;
    const route = [from.address, to.address];
    const numerator = definitions[fromIndex].redemptionValue;
    const denominator = definitions[toIndex].redemptionValue;
    const [existingNumerator, existingDenominator] = await client.readContract({
      address, abi, functionName: "rateOf", args: route,
    });
    if (existingNumerator !== numerator || existingDenominator !== denominator) {
      const hash = await wallet.writeContract({
        address, abi, functionName: "setRate", args: [...route, numerator, denominator], type: "legacy",
      });
      if ((await client.waitForTransactionReceipt({ hash, timeout: 90000 })).status !== "success") {
        throw new Error(`Could not enable ${from.id} to ${to.id} exchange.`);
      }
    }
  }
}

await publishConfig({
  address, abi, chainId: chain.id, genesisHash, deploymentBlock: Number(receipt.blockNumber), partners,
});
