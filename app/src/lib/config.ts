// Chains, contract addresses and read clients. Addresses default to the live testnet deployment and can
// be overridden with NEXT_PUBLIC_* variables. Nothing here is secret.
import { createPublicClient, defineChain, http, type Address } from "viem";

const env = (k: string, d: string) => (process.env[k] && process.env[k] !== "" ? process.env[k]! : d);

export const baseSepolia = defineChain({
  id: 84532,
  name: "Base Sepolia",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [env("NEXT_PUBLIC_BASE_SEPOLIA_RPC", "https://sepolia.base.org")] } },
  blockExplorers: { default: { name: "Basescan", url: "https://sepolia.basescan.org" } },
  testnet: true,
});

export const unichainSepolia = defineChain({
  id: 1301,
  name: "Unichain Sepolia",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [env("NEXT_PUBLIC_UNICHAIN_SEPOLIA_RPC", "https://sepolia.unichain.org")] } },
  blockExplorers: { default: { name: "Uniscan", url: "https://sepolia.uniscan.xyz" } },
  testnet: true,
});

export const lasna = defineChain({
  id: 5318007,
  name: "Reactive Lasna",
  nativeCurrency: { name: "lREACT", symbol: "lREACT", decimals: 18 },
  rpcUrls: { default: { http: [env("NEXT_PUBLIC_LASNA_RPC", "https://lasna-rpc.rnk.dev/")] } },
  blockExplorers: { default: { name: "Reactscan", url: "https://lasna.reactscan.net" } },
  testnet: true,
});

export const addr = {
  originSettler: env("NEXT_PUBLIC_ORIGIN_SETTLER", "0x6ABdFd862F1d4Aa1eda1A71D8542c7a149194D0d") as Address,
  baseToken: env("NEXT_PUBLIC_BASE_TOKEN", "0xfb5014a596f07392e44Cb210096eF52014dE17FF") as Address,
  destSettler: env("NEXT_PUBLIC_DEST_SETTLER", "0xfb5014a596f07392e44Cb210096eF52014dE17FF") as Address,
  uniToken: env("NEXT_PUBLIC_UNI_TOKEN", "0x6266733C48fD7F114F68eEeb2f063063a755bf21") as Address,
  reactive: env("NEXT_PUBLIC_REACTIVE", "0x6266733C48fD7F114F68eEeb2f063063a755bf21") as Address,
  callbackProxy: "0x476F44b11F5C942c58f4c8E3d0300E5710743585" as Address,
};

export const REPO_URL = "https://github.com/lahdlahd/snapfill";

const read = { cacheTime: 0, pollingInterval: 250 } as const;
export const clients = {
  base: createPublicClient({ chain: baseSepolia, transport: http(undefined, { retryCount: 2 }), ...read }),
  unichain: createPublicClient({ chain: unichainSepolia, transport: http(undefined, { retryCount: 2 }), ...read }),
  lasna: createPublicClient({ chain: lasna, transport: http(undefined, { retryCount: 2 }), ...read }),
};

export const txUrl = {
  base: (h: string) => `https://sepolia.basescan.org/tx/${h}`,
  unichain: (h: string) => `https://sepolia.uniscan.xyz/tx/${h}`,
  lasna: (h: string) => `https://lasna.reactscan.net/tx/${h}`,
};
export const addressUrl = {
  base: (a: string) => `https://sepolia.basescan.org/address/${a}`,
  unichain: (a: string) => `https://sepolia.uniscan.xyz/address/${a}`,
  lasna: (a: string) => `https://lasna.reactscan.net/address/${a}`,
};

export const short = (h: string) => `${h.slice(0, 6)}…${h.slice(-4)}`;
export const sfusd = (units: bigint) => (Number(units) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });
