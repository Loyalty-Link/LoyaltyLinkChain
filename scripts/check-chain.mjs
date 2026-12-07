import { readFile } from "node:fs/promises";

try {
  const { address } = JSON.parse(await readFile(process.env.LOYALTY_CONFIG_FILE, "utf8"));
  const response = await fetch("http://127.0.0.1:8545", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getCode", params: [address, "latest"] }),
    signal: AbortSignal.timeout(1500),
  });
  const { result } = await response.json();
  if (!/^0x[\da-f]{2,}$/i.test(result)) process.exitCode = 1;
} catch {
  process.exitCode = 1;
}
