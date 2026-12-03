// Chains, contract addresses and read clients. Addresses default to the live testnet deployment and can
// be overridden with NEXT_PUBLIC_* variables. Nothing here is secret.
import { createPublicClient, defineChain, fallback, http, type Address, type Transport } from "viem";

// Next inlines NEXT_PUBLIC_* only when each variable is written out in full, so they are listed here.
const E = {
  NEXT_PUBLIC_BASE_SEPOLIA_RPC: process.env.NEXT_PUBLIC_BASE_SEPOLIA_RPC,
  NEXT_PUBLIC_UNICHAIN_SEPOLIA_RPC: process.env.NEXT_PUBLIC_UNICHAIN_SEPOLIA_RPC,
  NEXT_PUBLIC_LASNA_RPC: process.env.NEXT_PUBLIC_LASNA_RPC,
  NEXT_PUBLIC_ORIGIN_SETTLER: process.env.NEXT_PUBLIC_ORIGIN_SETTLER,
  NEXT_PUBLIC_BASE_TOKEN: process.env.NEXT_PUBLIC_BASE_TOKEN,
  NEXT_PUBLIC_DEST_SETTLER: process.env.NEXT_PUBLIC_DEST_SETTLER,
  NEXT_PUBLIC_UNI_TOKEN: process.env.NEXT_PUBLIC_UNI_TOKEN,
  NEXT_PUBLIC_REACTIVE: process.env.NEXT_PUBLIC_REACTIVE,
  NEXT_PUBLIC_REFUNDER: process.env.NEXT_PUBLIC_REFUNDER,
  NEXT_PUBLIC_REFUND_RELAY: process.env.NEXT_PUBLIC_REFUND_RELAY,
  NEXT_PUBLIC_AUTO_REFUND_SINCE: process.env.NEXT_PUBLIC_AUTO_REFUND_SINCE,
};
const env = (k: keyof typeof E, d: string) => (E[k] ? E[k]! : d);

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
  refunder: env("NEXT_PUBLIC_REFUNDER", "0x18C22E9E10328116a02B0398dB0aAf3332CC75b3") as Address,
  refundRelay: env("NEXT_PUBLIC_REFUND_RELAY", "0x50D15D302e640A9aBe57D7c23f5a67d0a03B4692") as Address,
  callbackProxy: "0x476F44b11F5C942c58f4c8E3d0300E5710743585" as Address,
};

export const REPO_URL = "https://github.com/lahdlahd/snapfill";

// Every public RPC rate-limits. Each chain gets its official endpoint first and, unless a custom RPC
// was configured, a second public endpoint that viem switches to when the first one fails.
const BACKUP = {
  base: "https://base-sepolia-rpc.publicnode.com",
  unichain: "https://unichain-sepolia.api.onfinality.io/public",
} as const;

export const RPC = {
  base: [baseSepolia.rpcUrls.default.http[0], ...(E.NEXT_PUBLIC_BASE_SEPOLIA_RPC ? [] : [BACKUP.base])],
  unichain: [unichainSepolia.rpcUrls.default.http[0], ...(E.NEXT_PUBLIC_UNICHAIN_SEPOLIA_RPC ? [] : [BACKUP.unichain])],
  lasna: [lasna.rpcUrls.default.http[0]],
};

const transport = (urls: string[]): Transport =>
  urls.length === 1
    ? http(urls[0], { retryCount: 1, timeout: 10_000 })
    : fallback(
        urls.map((u) => http(u, { retryCount: 0, timeout: 10_000 })),
        { retryCount: 1 },
      );

const read = { cacheTime: 0, pollingInterval: 250 } as const;
export const clients = {
  base: createPublicClient({ chain: baseSepolia, transport: transport(RPC.base), ...read }),
  unichain: createPublicClient({ chain: unichainSepolia, transport: transport(RPC.unichain), ...read }),
  lasna: createPublicClient({ chain: lasna, transport: transport(RPC.lasna), ...read }),
};
export type ChainKey = keyof typeof clients;
export const CHAIN_NAME: Record<ChainKey, string> = { base: "Base Sepolia", unichain: "Unichain Sepolia", lasna: "Reactive Lasna" };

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
/** A short, human message from a viem error. */
export const errText = (e: unknown) => {
  const err = e as { shortMessage?: string; details?: string; message?: string };
  const short = String(err.shortMessage ?? err.message ?? e).split("\n")[0].replace(/\.$/, "");
  // "RPC Request failed" alone says nothing: keep the server's own reason when it gave one.
  const m = /rpc request failed/i.test(short) && err.details ? `${short}: ${String(err.details).split("\n")[0].slice(0, 120)}` : short;
  if (/429|rate|too many/i.test(m)) return "rate limited by the public RPC";
  if (/timed? ?out|timeout/i.test(m)) return "the RPC timed out";
  if (/fetch|network|cors|http request failed/i.test(m)) return "the RPC could not be reached";
  return m;
};
export const sfusd = (units: bigint) => (Number(units) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });

/** Solvers whose operator is known. Anyone else who fills is shown by address only. */
export const KNOWN_SOLVERS: Record<string, string> = {
  "0x6cb6a806f3c11682d8b6dd698b93609e57e54ae7": "SNAPFILL demo solver, run by the SNAPFILL team",
};

/** Orders opened by this address are scheduled demo traffic from the hosted solver (DEMO_ORDER_MINUTES). */
export const DEMO_USER = "0x6cb6a806f3c11682d8b6dd698b93609e57e54ae7";
export const isDemo = (user: string) => user.toLowerCase() === DEMO_USER;

/** Orders opened after this time (unix s) are tracked by SnapfillRefunder and refunded automatically. */
export const AUTO_REFUND_SINCE = Number(env("NEXT_PUBLIC_AUTO_REFUND_SINCE", "1796208600")); // 2 Dec 2026 10:50 UTC

/** A wallet error in plain words. Returns "reconnect" when the wallet no longer authorises this site. */
export function walletErr(e: unknown): { text: string; reconnect?: boolean } {
  const err = e as { shortMessage?: string; message?: string; code?: number; cause?: { code?: number } };
  const msg = String(err.shortMessage ?? err.message ?? e);
  const code = err.code ?? err.cause?.code;
  if (code === 4001 || /rejected|denied/i.test(msg)) return { text: "You rejected the request in your wallet." };
  if (code === 4100 || /not been authorized|unauthorized/i.test(msg))
    return { text: "Your wallet no longer authorises this site (it may be locked, or set to another account). Unlock it, then reconnect.", reconnect: true };
  return { text: msg.split("\n")[0] };
}
