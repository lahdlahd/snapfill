// Measures how long Across relayers actually wait to be repaid on the same route SNAPFILL runs:
// deposits on Base, filled on Unichain. Read-only, public mainnet RPCs, no keys.
//
// For every relayer fill on Unichain of a Base deposit in the window, it finds the Across root bundle that
// covers the fill's Unichain block (HubPool ProposeRootBundle on Ethereum, Unichain's entry in
// bundleEvaluationBlockNumbers), follows that bundle to the repayment chain (RelayedRootBundle with the same
// relayerRefundRoot), and takes the ExecutedRelayerRefundRoot that pays the relayer. The wait is the time from
// the fill's block to that refund's block.
//
// Run: npm run across-wait -- --days 3
// Optional RPC overrides: ETH_RPC, BASE_RPC, UNICHAIN_RPC, OPTIMISM_RPC, ARBITRUM_RPC
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  fallback,
  getAddress,
  http,
  parseAbiItem,
  stringToHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";

const arg = (name: string, d: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const DAYS = arg("days", 3);
const SETTLE_HOURS = arg("settle-hours", 6); // leave out the newest fills: their bundles may not be paid yet
const MAX_FILLS = arg("max-fills", 400);

const BASE_ID = 8453;
const UNI_ID = 130;
// Addresses from across-protocol/contracts broadcast/deployed-addresses.json
const HUB_POOL: Address = "0xc186fA914353c44b2E33eBE05f21846F1048bEda";
const CONFIG_STORE: Address = "0x3B03509645713718B78951126E0A6de6f10043f5";
const SPOKE: Record<number, Address> = {
  1: "0x5c7BCd6E7De5423a257D81B442095A1a6ced35C5",
  8453: "0x09aea4b2242abC8bb4BB78D537A67a245A7bEC64",
  130: "0x09aea4b2242abC8bb4BB78D537A67a245A7bEC64",
  10: "0x6f26Bf09B1C792e3228e5467807a900A503c0281",
  42161: "0xe35e9842fceaCA96570B734083f4a58e8F7C5f2A",
};

const rpcs: Record<number, string[]> = {
  1: [process.env.ETH_RPC, "https://ethereum-rpc.publicnode.com", "https://eth.llamarpc.com", "https://1rpc.io/eth", "https://eth.drpc.org"].filter(Boolean) as string[],
  8453: [process.env.BASE_RPC, "https://base-rpc.publicnode.com", "https://mainnet.base.org", "https://base.llamarpc.com", "https://1rpc.io/base"].filter(Boolean) as string[],
  130: [process.env.UNICHAIN_RPC, "https://mainnet.unichain.org", "https://unichain-rpc.publicnode.com"].filter(Boolean) as string[],
  10: [process.env.OPTIMISM_RPC, "https://optimism-rpc.publicnode.com", "https://mainnet.optimism.io"].filter(Boolean) as string[],
  42161: [process.env.ARBITRUM_RPC, "https://arbitrum-one-rpc.publicnode.com", "https://arb1.arbitrum.io/rpc"].filter(Boolean) as string[],
};
const NAMES: Record<number, string> = { 1: "Ethereum", 8453: "Base", 130: "Unichain", 10: "Optimism", 42161: "Arbitrum" };
const client: Record<number, PublicClient> = {};
for (const [id, urls] of Object.entries(rpcs))
  client[Number(id)] = createPublicClient({ transport: fallback(urls.map((u) => http(u, { retryCount: 1, retryDelay: 500, timeout: 20_000 })), { rank: false }) }) as PublicClient;

const FilledRelay = parseAbiItem(
  "event FilledRelay(bytes32 inputToken, bytes32 outputToken, uint256 inputAmount, uint256 outputAmount, uint256 repaymentChainId, uint256 indexed originChainId, uint256 indexed depositId, uint32 fillDeadline, uint32 exclusivityDeadline, bytes32 exclusiveRelayer, bytes32 indexed relayer, bytes32 depositor, bytes32 recipient, bytes32 messageHash, (bytes32 updatedRecipient, bytes32 updatedMessageHash, uint256 updatedOutputAmount, uint8 fillType) relayExecutionInfo)",
);
const ProposeRootBundle = parseAbiItem(
  "event ProposeRootBundle(uint32 challengePeriodEndTimestamp, uint8 poolRebalanceLeafCount, uint256[] bundleEvaluationBlockNumbers, bytes32 indexed poolRebalanceRoot, bytes32 indexed relayerRefundRoot, bytes32 slowRelayRoot, address indexed proposer)",
);
const RelayedRootBundle = parseAbiItem("event RelayedRootBundle(uint32 indexed rootBundleId, bytes32 indexed relayerRefundRoot, bytes32 indexed slowRelayRoot)");
const ExecutedRelayerRefundRoot = parseAbiItem(
  "event ExecutedRelayerRefundRoot(uint256 amountToReturn, uint256 indexed chainId, uint256[] refundAmounts, uint32 indexed rootBundleId, uint32 indexed leafId, address l2TokenAddress, address[] refundAddresses, bool deferredRefunds, address caller)",
);
const globalConfigAbi = [
  { type: "function", name: "globalConfig", stateMutability: "view", inputs: [{ name: "", type: "bytes32" }], outputs: [{ name: "", type: "string" }] },
] as const;

const cl = (id: number) => client[id]!;
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const tsCache = new Map<string, number>();
async function blockTs(chain: number, n: bigint) {
  const k = `${chain}:${n}`;
  if (!tsCache.has(k)) tsCache.set(k, Number((await cl(chain).getBlock({ blockNumber: n })).timestamp));
  return tsCache.get(k)!;
}

/** First block at or after a unix time (binary search on block timestamps). */
async function blockAt(chain: number, ts: number) {
  const head = await cl(chain).getBlockNumber();
  let lo = 0n,
    hi = head;
  if ((await blockTs(chain, head)) < ts) return head;
  while (lo < hi) {
    const mid = (lo + hi) / 2n;
    if ((await blockTs(chain, mid)) < ts) lo = mid + 1n;
    else hi = mid;
  }
  return lo;
}

/** getLogs over a long range in chunks that shrink when an RPC refuses and grow when it copes. */
async function logsIn<T>(chain: number, from: bigint, to: bigint, get: (a: bigint, b: bigint) => Promise<T[]>, start = 5_000n) {
  const out: T[] = [];
  let step = start,
    a = from,
    lastShown = 0;
  while (a <= to) {
    const b = a + step - 1n > to ? to : a + step - 1n;
    try {
      out.push(...(await get(a, b)));
      a = b + 1n;
      if (step < 50_000n) step = (step * 3n) / 2n;
    } catch (e) {
      if (step <= 50n) throw e;
      step /= 2n;
      await sleep(300);
    }
    const pct = Math.floor((Number(a - from) / Math.max(1, Number(to - from))) * 100);
    if (pct >= lastShown + 10 || a > to) {
      log(`  ${NAMES[chain]}: ${Math.min(100, pct)}% (${out.length} logs, step ${step} blocks)`);
      lastShown = pct;
    }
  }
  return out;
}

function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]!;
  return { n: s.length, min: s[0]!, p10: q(0.1), median: q(0.5), p90: q(0.9), max: s[s.length - 1]! };
}
const hm = (sec: number) => (sec >= 3600 ? `${(sec / 3600).toFixed(2)} h` : sec >= 60 ? `${(sec / 60).toFixed(1)} min` : `${sec} s`);

async function main() {
  const now = Math.floor(Date.now() / 1000);
  const winEnd = now - SETTLE_HOURS * 3600;
  const winStart = winEnd - DAYS * 86400;
  log(`window: fills between ${new Date(winStart * 1000).toISOString()} and ${new Date(winEnd * 1000).toISOString()} (Base → Unichain)`);

  // Which entry of bundleEvaluationBlockNumbers is Unichain
  const idxJson = await cl(1).readContract({
    address: CONFIG_STORE,
    abi: globalConfigAbi,
    functionName: "globalConfig",
    args: [stringToHex("CHAIN_ID_INDICES", { size: 32 })],
  });
  const indices: number[] = JSON.parse(idxJson).map(Number);
  const uniIdx = indices.indexOf(UNI_ID);
  if (uniIdx < 0) throw new Error(`Unichain (130) not in CHAIN_ID_INDICES: ${idxJson}`);
  log(`Unichain is entry ${uniIdx} of ${indices.length} in each bundle's block list`);

  // 1. Relayer fills on Unichain of Base deposits
  const [uFrom, uTo] = [await blockAt(UNI_ID, winStart), await blockAt(UNI_ID, winEnd)];
  log(`Unichain blocks ${uFrom}..${uTo}: reading FilledRelay for origin Base`);
  // Reading Unichain fills is the slow part (public RPCs serve ~1,000 blocks a call), so they are cached and a
  // re-run only reads the blocks it has not seen.
  type Fill = { blockNumber: bigint; transactionHash: Hex; relayer: Hex; repaymentChainId: number; fillType: number };
  const cacheFile = resolve(dirname(fileURLToPath(import.meta.url)), "../../deployments/across-wait/cache-unichain-fills.json");
  let cache: { from: string; to: string; fills: { b: string; tx: Hex; r: Hex; c: number; t: number }[] } | undefined;
  try {
    cache = JSON.parse(readFileSync(cacheFile, "utf8"));
  } catch {}
  const read = async (a: bigint, b: bigint): Promise<Fill[]> =>
    a > b
      ? []
      : (
          await logsIn(UNI_ID, a, b, (x, y) =>
            cl(UNI_ID).getLogs({ address: SPOKE[UNI_ID]!, event: FilledRelay, args: { originChainId: BigInt(BASE_ID) }, fromBlock: x, toBlock: y }),
          )
        ).map((f) => ({
          blockNumber: f.blockNumber!,
          transactionHash: f.transactionHash!,
          relayer: f.args.relayer as Hex,
          repaymentChainId: Number(f.args.repaymentChainId),
          fillType: Number(f.args.relayExecutionInfo!.fillType),
        }));
  let all: Fill[];
  if (cache && BigInt(cache.from) <= uTo && BigInt(cache.to) >= uFrom) {
    const [cf, ct] = [BigInt(cache.from), BigInt(cache.to)];
    log(`reusing cached fills for Unichain blocks ${cf}..${ct}`);
    const cached: Fill[] = cache.fills.map((x) => ({ blockNumber: BigInt(x.b), transactionHash: x.tx, relayer: x.r, repaymentChainId: x.c, fillType: x.t }));
    const before = uFrom < cf ? await read(uFrom, cf - 1n) : [];
    const after = uTo > ct ? await read(ct + 1n, uTo) : [];
    all = [...before, ...cached, ...after];
    const lo = uFrom < cf ? uFrom : cf,
      hi = uTo > ct ? uTo : ct;
    cache = { from: String(lo), to: String(hi), fills: all.map((f) => ({ b: String(f.blockNumber), tx: f.transactionHash, r: f.relayer, c: f.repaymentChainId, t: f.fillType })) };
    all = all.filter((f) => f.blockNumber >= uFrom && f.blockNumber <= uTo);
  } else {
    all = await read(uFrom, uTo);
    cache = { from: String(uFrom), to: String(uTo), fills: all.map((f) => ({ b: String(f.blockNumber), tx: f.transactionHash, r: f.relayer, c: f.repaymentChainId, t: f.fillType })) };
  }
  mkdirSync(dirname(cacheFile), { recursive: true });
  writeFileSync(cacheFile, JSON.stringify(cache));
  const total = all.length;
  let fills = all.filter((f) => f.fillType !== 2); // slow fills are paid by the protocol, not a relayer
  if (fills.length > MAX_FILLS) {
    const k = fills.length / MAX_FILLS;
    fills = Array.from({ length: MAX_FILLS }, (_, i) => fills[Math.floor(i * k)]!);
  }
  log(`${total} fills found, ${fills.length} relayer fills measured${fills.length < total ? " (evenly sampled)" : ""}`);
  if (!fills.length) throw new Error("no fills in the window; try --days 7");

  // 2. Bundles proposed on Ethereum from a little before the window until now
  const [eFrom, eTo] = [await blockAt(1, winStart - 4 * 3600), await cl(1).getBlockNumber()];
  log(`Ethereum blocks ${eFrom}..${eTo}: reading HubPool ProposeRootBundle`);
  const props = (await logsIn(1, eFrom, eTo, (a, b) => cl(1).getLogs({ address: HUB_POOL, event: ProposeRootBundle, fromBlock: a, toBlock: b }), 10_000n)).map(
    (p) => ({
      root: p.args.relayerRefundRoot as Hex,
      uniEnd: p.args.bundleEvaluationBlockNumbers![uniIdx]!,
      challengeEnd: Number(p.args.challengePeriodEndTimestamp),
      block: p.blockNumber!,
      tx: p.transactionHash!,
      proposedAt: 0,
    }),
  );
  for (const p of props) p.proposedAt = await blockTs(1, p.block);
  log(`${props.length} bundle proposals`);

  // 3. On each repayment chain: which proposals were relayed (rootBundleId) and when each relayer was paid
  const repayChains = [...new Set(fills.map((f) => f.repaymentChainId).concat([BASE_ID]))].filter((c) => SPOKE[c]);
  const relayed: Record<number, Map<Hex, number>> = {};
  const refunds: Record<number, { id: number; addrs: string[]; block: bigint; tx: Hex; deferred: boolean }[]> = {};
  for (const c of repayChains) {
    const [from, to] = [await blockAt(c, winStart - 4 * 3600), await cl(c).getBlockNumber()];
    log(`${NAMES[c]} blocks ${from}..${to}: reading RelayedRootBundle and ExecutedRelayerRefundRoot`);
    const rel = await logsIn(c, from, to, (a, b) => cl(c).getLogs({ address: SPOKE[c]!, event: RelayedRootBundle, fromBlock: a, toBlock: b }));
    relayed[c] = new Map(rel.map((r) => [r.args.relayerRefundRoot as Hex, Number(r.args.rootBundleId)]));
    const ex = await logsIn(c, from, to, (a, b) =>
      cl(c).getLogs({ address: SPOKE[c]!, event: ExecutedRelayerRefundRoot, args: { chainId: BigInt(c) }, fromBlock: a, toBlock: b }),
    );
    refunds[c] = ex.map((e) => ({
      id: Number(e.args.rootBundleId),
      addrs: (e.args.refundAddresses ?? []).map((x) => x.toLowerCase()),
      block: e.blockNumber!,
      tx: e.transactionHash!,
      deferred: !!e.args.deferredRefunds,
    }));
    log(`  ${rel.length} bundles relayed, ${ex.length} refund leaves executed`);
  }

  // 4. Match every fill to the refund that paid it
  const rows: Record<string, unknown>[] = [];
  let unmatched = 0;
  for (const f of fills) {
    const relayer = getAddress(`0x${f.relayer.slice(26)}`).toLowerCase();
    const fillTs = await blockTs(UNI_ID, f.blockNumber!);
    const asked = f.repaymentChainId;
    let hit: { c: number; p: (typeof props)[number]; r: NonNullable<(typeof refunds)[number]>[number] } | undefined;
    for (const c of [asked, BASE_ID].filter((x, i, a) => SPOKE[x] && a.indexOf(x) === i)) {
      // the first relayed bundle whose Unichain range reaches this fill's block
      const p = props.filter((x) => x.uniEnd >= f.blockNumber! && relayed[c]?.has(x.root)).sort((a, b) => Number(a.uniEnd - b.uniEnd))[0];
      if (!p) continue;
      const id = relayed[c]!.get(p.root)!;
      const r = refunds[c]!.filter((x) => x.id === id && x.addrs.includes(relayer)).sort((a, b) => Number(a.block - b.block))[0];
      if (r) {
        hit = { c, p, r };
        break;
      }
    }
    if (!hit) {
      unmatched++;
      continue;
    }
    const paidTs = await blockTs(hit.c, hit.r.block);
    rows.push({
      fillTx: f.transactionHash,
      fillBlock: Number(f.blockNumber),
      fillTs,
      relayer,
      repaymentChain: hit.c,
      bundleProposedTx: hit.p.tx,
      bundleProposedTs: hit.p.proposedAt,
      challengeEndTs: hit.p.challengeEnd,
      refundTx: hit.r.tx,
      refundTs: paidTs,
      deferred: hit.r.deferred,
      waitS: paidTs - fillTs,
    });
  }

  const w = rows.filter((r) => !r.deferred).map((r) => r.waitS as number);
  if (!w.length) throw new Error(`no fill could be matched to its refund (${unmatched} unmatched)`);
  const s = stats(w);
  const part = (a: string, b: string) => stats(rows.filter((r) => !r.deferred).map((r) => (r[b] as number) - (r[a] as number)));
  const toProp = part("fillTs", "bundleProposedTs"),
    challenge = part("bundleProposedTs", "challengeEndTs"),
    toPay = part("challengeEndTs", "refundTs");
  const byChain = Object.fromEntries(repayChains.map((c) => [NAMES[c], rows.filter((r) => r.repaymentChain === c).length]));

  const md = `# Across relayer repayment wait, Base → Unichain (mainnet)

- Measured: ${new Date(now * 1000).toISOString()}
- Fills: relayer fills on Unichain of deposits from Base, ${new Date(winStart * 1000).toISOString()} to ${new Date(winEnd * 1000).toISOString()} (${DAYS} days, ending ${SETTLE_HOURS} h before the run so their bundles had time to pay)
- ${total} fills in the window, ${fills.length} measured${fills.length < total ? " (evenly sampled)" : ""}, ${w.length} matched to the refund that paid the relayer, ${unmatched} not matched, ${rows.length - w.length} paid as deferred refunds (left out)
- Repaid on: ${Object.entries(byChain)
    .map(([k, v]) => `${k} ${v}`)
    .join(", ")}

## Fill on Unichain → relayer repaid

| | Median | p10 | p90 | Min | Max | n |
|---|---|---|---|---|---|---|
| Whole wait | ${hm(s.median)} | ${hm(s.p10)} | ${hm(s.p90)} | ${hm(s.min)} | ${hm(s.max)} | ${s.n} |
| Fill → bundle proposed on Ethereum | ${hm(toProp.median)} | ${hm(toProp.p10)} | ${hm(toProp.p90)} | ${hm(toProp.min)} | ${hm(toProp.max)} | ${toProp.n} |
| Proposed → challenge window ends | ${hm(challenge.median)} | ${hm(challenge.p10)} | ${hm(challenge.p90)} | ${hm(challenge.min)} | ${hm(challenge.max)} | ${challenge.n} |
| Challenge ends → refund paid on repayment chain | ${hm(toPay.median)} | ${hm(toPay.p10)} | ${hm(toPay.p90)} | ${hm(toPay.min)} | ${hm(toPay.max)} | ${toPay.n} |

## How this was measured

Read-only from public mainnet RPCs. For each FilledRelay on Unichain's SpokePool with originChainId 8453, the
covering bundle is the first HubPool ProposeRootBundle (Ethereum) whose Unichain entry in
bundleEvaluationBlockNumbers (index from AcrossConfigStore CHAIN_ID_INDICES) is at or after the fill's block and
that was relayed to the repayment chain (RelayedRootBundle with the same relayerRefundRoot). The repayment is that
bundle's ExecutedRelayerRefundRoot listing the relayer. Times are block timestamps. Every row's transactions are in
waits.csv. Script: bot/src/across-wait.ts.
`;
  const dir = resolve(dirname(fileURLToPath(import.meta.url)), `../../deployments/across-wait/${new Date(now * 1000).toISOString().replace(/[:.]/g, "-")}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/summary.md`, md);
  writeFileSync(`${dir}/waits.json`, JSON.stringify({ window: { winStart, winEnd }, uniIdx, rows }, null, 1));
  const cols = Object.keys(rows[0]!);
  writeFileSync(`${dir}/waits.csv`, [cols.join(","), ...rows.map((r) => cols.map((c) => String(r[c])).join(","))].join("\n") + "\n");
  console.log("\n" + md);
  log(`saved to ${dir}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
