import { defineChain } from "viem";

export const chainId = 42421;
export const nodes = ["cafe", "cinema", "gym", "operator"];
export const roles = ["admin", "customer", "cafe", "gym", "cinema"];
export const chain = defineChain({
  id: chainId,
  name: "LoyaltyLink Besu",
  nativeCurrency: { name: "Test Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["http://cafe:8545"] } },
});
