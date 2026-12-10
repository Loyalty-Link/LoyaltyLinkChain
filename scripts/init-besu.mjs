import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { toHex, toRlp } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { chainId, nodes, roles } from "./besu-demo.mjs";

const bootstrapDir = process.env.LOYALTY_BOOTSTRAP_DIR ?? "/bootstrap";
const keysDir = process.env.LOYALTY_VALIDATOR_KEYS_DIR ?? "/keys";
const networkDir = process.env.LOYALTY_NETWORK_DIR ?? "/network";
await mkdir(bootstrapDir, { recursive: true });

const manifestPath = join(bootstrapDir, "keys.json");
let keys;
try {
  keys = JSON.parse(await readFile(manifestPath, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  keys = {
    validators: Object.fromEntries(nodes.map((node) => [node, generatePrivateKey()])),
    accounts: Object.fromEntries(roles.map((role) => [role, generatePrivateKey()])),
  };
  await writeFile(`${manifestPath}.tmp`, JSON.stringify(keys, null, 2), { mode: 0o600 });
  await rename(`${manifestPath}.tmp`, manifestPath);
}

const subnet = process.env.LOYALTY_BESU_SUBNET ?? "172.30.45";
const peerEndpoints = process.env.LOYALTY_BESU_PEERS?.split(",");
const validators = nodes.map((node, index) => {
  const account = privateKeyToAccount(keys.validators[node]);
  return { node, account, endpoint: peerEndpoints?.[index] ?? `${subnet}.${index + 11}:30303` };
});

for (const { node } of validators) {
  const directory = join(keysDir, node);
  const keyFile = join(directory, "key");
  await mkdir(directory, { recursive: true });
  await writeFile(keyFile, keys.validators[node].slice(2), { mode: 0o444, flag: "wx" })
    .catch(async (error) => {
      if (error.code !== "EEXIST") throw error;
      if ((await readFile(keyFile, "utf8")) !== keys.validators[node].slice(2)) {
        throw new Error(`The ${node} validator key belongs to a different bootstrap volume.`);
      }
    });
}

const genesis = {
  config: {
    chainId, londonBlock: 0, shanghaiTime: 0, cancunTime: 0,
    qbft: { blockperiodseconds: 2, requesttimeoutseconds: 4, epochlength: 30000 },
  },
  nonce: "0x0",
  timestamp: "0x0",
  extraData: toRlp([
    `0x${"00".repeat(32)}`, validators.map(({ account }) => account.address.toLowerCase()).sort(),
    [], "0x", [],
  ]),
  gasLimit: "0x989680",
  difficulty: "0x1",
  mixHash: "0x63746963616c2062797a616e74696e65206661756c7420746f6c6572616e6365",
  alloc: Object.fromEntries(Object.values(keys.accounts).map((key) => [
    privateKeyToAccount(key).address.slice(2).toLowerCase(), { balance: toHex(100n * 10n ** 18n) },
  ])),
};

const peers = validators.map(({ account, endpoint }) =>
  `enode://${account.publicKey.slice(4)}@${endpoint}`,
);
await mkdir(networkDir, { recursive: true });
await writeFile(join(networkDir, "genesis.json"), JSON.stringify(genesis, null, 2));
await writeFile(join(networkDir, "static-nodes.json"), JSON.stringify(peers, null, 2));
console.log("Prepared genesis and full-mesh peers for four LoyaltyLink validators.");
