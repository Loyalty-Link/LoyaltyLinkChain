import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createPublicClient, createWalletClient, http } from "viem";
import { hardhat } from "viem/chains";

const rpc = process.env.LOYALTY_RPC_URL ?? "http://127.0.0.1:8545";
const configFile = resolve(process.env.LOYALTY_CONFIG_FILE ?? "runtime/loyalty.json");
export const definitions = [
  { id: "cafe", name: "Café", redemptionValue: 1n },
  { id: "gym", name: "Gym", redemptionValue: 1n },
  { id: "cinema", name: "Cinema", redemptionValue: 2n },
];
export const readArtifact = async () => JSON.parse(await readFile(
  new URL("../artifacts/contracts/LoyaltyLink.sol/LoyaltyLink.json", import.meta.url), "utf8",
));

export async function publishConfig(config, path = configFile) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, JSON.stringify(config, null, 2) + "\n");
  await rename(`${path}.tmp`, path);
  console.log(`LoyaltyLink ready at ${config.address}. Demo configuration written to ${path}.`);
}

export async function deployDemo() {
  const publicClient = createPublicClient({ chain: hardhat, transport: http(rpc, { retryCount: 0 }) });
  const wallet = createWalletClient({ chain: hardhat, transport: http(rpc) });
  const [admin, customer, ...accounts] = await wallet.getAddresses();
  if (!customer || accounts.length < definitions.length) {
    throw new Error("The demo needs five unlocked local accounts.");
  }
  const partners = definitions.map(({ id, name }, index) => ({ id, name, address: accounts[index] }));
  const { abi, bytecode } = await readArtifact();
  const deployment = await wallet.deployContract({
    account: admin, abi, bytecode,
    args: [partners.map(({ address }) => address), definitions.map(({ redemptionValue }) => redemptionValue), 10n, 100n],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: deployment });
  const address = receipt.contractAddress;
  if (receipt.status !== "success" || !address) throw new Error("LoyaltyLink deployment failed.");

  for (const [fromIndex, from] of partners.entries()) {
    for (const [toIndex, to] of partners.entries()) {
      if (fromIndex === toIndex) continue;
      const { request } = await publicClient.simulateContract({
        account: admin, address, abi, functionName: "setRate",
        args: [from.address, to.address, definitions[fromIndex].redemptionValue, definitions[toIndex].redemptionValue],
      });
      const hash = await wallet.writeContract(request);
      if ((await publicClient.waitForTransactionReceipt({ hash })).status !== "success") {
        throw new Error(`Could not enable ${from.id} to ${to.id} exchange.`);
      }
    }
  }

  await publishConfig({
    address, abi, chainId: await publicClient.getChainId(),
    deploymentBlock: Number(receipt.blockNumber), customer, partners,
  });
}
