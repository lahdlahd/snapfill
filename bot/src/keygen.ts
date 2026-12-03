// Creates a fresh solver key for trying SNAPFILL as an independent solver, and saves it in ../.env
// (git-ignored). The key is never printed. Run: npm run keygen
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const envPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../.env");
const existing = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
const line = existing.split(/\r?\n/).find((l) => /^\s*(SOLVER_PRIVATE_KEY|PRIVATE_KEY)\s*=/.test(l));

if (line) {
  const raw = line.split("=").slice(1).join("=").trim().replace(/^["']|["']$/g, "");
  const key = (raw.startsWith("0x") ? raw : `0x${raw}`) as `0x${string}`;
  console.log(`A key is already set in ${envPath}; nothing changed.`);
  console.log(`Solver address: ${privateKeyToAccount(key).address}`);
} else {
  const key = generatePrivateKey();
  appendFileSync(envPath, `${existing && !existing.endsWith("\n") ? "\n" : ""}SOLVER_PRIVATE_KEY=${key}\n`, { mode: 0o600 });
  console.log(`Saved a new solver key in ${envPath} (git-ignored; the key is not printed).`);
  console.log(`Solver address: ${privateKeyToAccount(key).address}`);
}
console.log("Next: send a little Unichain Sepolia ETH to that address for gas, then run: npm run solver");
console.log("The solver mints its own test sfUSD on Unichain Sepolia and is repaid in sfUSD on Base Sepolia.");
