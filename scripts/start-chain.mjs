import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { deployDemo } from "./deploy.mjs";

const configFile = resolve(process.env.LOYALTY_CONFIG_FILE ?? "runtime/loyalty.json");
const rpc = process.env.LOYALTY_RPC_URL ?? "http://127.0.0.1:8545";
const host = process.env.LOYALTY_CHAIN_HOST ?? "127.0.0.1";
const cli = fileURLToPath(new URL("cli.js", import.meta.resolve("hardhat")));
await rm(configFile, { force: true });
const node = spawn(process.execPath, [cli, "node", "--hostname", host], { stdio: "inherit" });
node.on("error", (error) => { console.error(error); process.exitCode = 1; });
node.on("exit", (code) => { process.exitCode ??= code ?? 1; });
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => { process.exitCode = 0; node.kill(signal); });
}

try {
  for (let attempt = 0; ; attempt++) {
    if (node.exitCode !== null || node.signalCode !== null || !node.pid) {
      throw new Error("Local Hardhat node stopped during startup.");
    }
    try {
      const response = await fetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
        signal: AbortSignal.timeout(1000),
      });
      if ((await response.json()).result === "0x7a69") break;
    } catch {
      // The node has not started listening yet.
    }
    if (attempt === 39) throw new Error("Local Hardhat RPC did not become ready.");
    await delay(500);
  }
  await deployDemo();
} catch (error) {
  if (process.exitCode !== 0) {
    console.error(error);
    process.exitCode = 1;
  }
  node.kill();
}
