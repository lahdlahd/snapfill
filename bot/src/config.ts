// Loads ../.env and ../deployments/testnet.env and builds viem clients for the three chains.
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  nonceManager,
  type Address,
  type Chain,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

for (const file of [".env", "deployments/testnet.env"]) {
  const path = resolve(ROOT, file);
  if (!existsSync(path)) {
    throw new Error(`Missing ${file}. Run ./script/deploy.sh first (see README).`);
  }
  loadEnv({ path, quiet: true });
}

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set in .env or deployments/testnet.env`);
  return v;
}

const chain = (id: number, name: string, symbol: string, rpc: string): Chain =>
  defineChain({
    id,
    name,
    nativeCurrency: { name: symbol, symbol, decimals: 18 },
    rpcUrls: { default: { http: [rpc] } },
  });

export const base = chain(Number(need("BASE_SEPOLIA_CHAIN_ID")), "Base Sepolia", "ETH", need("BASE_SEPOLIA_RPC"));
export const unichain = chain(
  Number(need("UNICHAIN_SEPOLIA_CHAIN_ID")),
  "Unichain Sepolia",
  "ETH",
  need("UNICHAIN_SEPOLIA_RPC"),
);
export const lasna = chain(Number(need("LASNA_CHAIN_ID")), "Reactive Lasna", "lREACT", need("LASNA_RPC"));

export const addr = {
  baseToken: need("BASE_TOKEN") as Address,
  originSettler: need("ORIGIN_SETTLER") as Address,
  uniToken: need("UNI_TOKEN") as Address,
  destSettler: need("DEST_SETTLER") as Address,
  reactive: need("REACTIVE") as Address,
  baseCallbackProxy: need("BASE_SEPOLIA_CALLBACK_PROXY") as Address,
  lasnaSystem: "0x8888888888888888888888888888888888888888" as Address,
};

export const explorers = {
  base: "https://sepolia.basescan.org/tx/",
  unichain: "https://sepolia.uniscan.xyz/tx/",
  lasna: "https://lasna.reactscan.net/tx/",
};

// The nonce manager hands out nonces locally, so back-to-back transactions never reuse a stale nonce
// from a load-balanced public RPC.
/** Accepts a key with or without 0x, surrounding quotes, spaces or a Windows line ending (as cast does). */
function privateKey(name: string, raw: string): Hex {
  const k = raw.trim().replace(/^["']|["']$/g, "").trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{64}$/.test(k)) {
    throw new Error(
      `${name} in .env is not a valid private key: expected 64 hex characters (optionally starting with 0x), ` +
        `got ${k.length} characters${/[^0-9a-fA-F]/.test(k) ? " including non-hex characters" : ""}. The key itself is not printed.`,
    );
  }
  return `0x${k}`;
}
const userKey = privateKey("PRIVATE_KEY", need("PRIVATE_KEY"));
const solverKey = process.env.SOLVER_PRIVATE_KEY ? privateKey("SOLVER_PRIVATE_KEY", process.env.SOLVER_PRIVATE_KEY) : userKey;
export const userAccount = privateKeyToAccount(userKey, { nonceManager });
export const solverAccount =
  solverKey === userKey ? userAccount : privateKeyToAccount(solverKey, { nonceManager });
export const solverRepayTo = (process.env.SOLVER_REPAY_ADDRESS || solverAccount.address) as Address;

const transport = (c: Chain) => http(c.rpcUrls.default.http[0], { retryCount: 3, retryDelay: 300 });

// cacheTime 0: viem otherwise caches the block number for up to 4 s, which delays order detection.
const fast = { cacheTime: 0, pollingInterval: 100 } as const;
export const pub = {
  base: createPublicClient({ chain: base, transport: transport(base), ...fast }),
  unichain: createPublicClient({ chain: unichain, transport: transport(unichain), ...fast }),
  lasna: createPublicClient({ chain: lasna, transport: transport(lasna), ...fast }),
};

export const wallet = {
  userBase: createWalletClient({ account: userAccount, chain: base, transport: transport(base) }),
  solverUnichain: createWalletClient({ account: solverAccount, chain: unichain, transport: transport(unichain) }),
};

export const num = (name: string, fallback: number): number => {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : Number(v);
};
