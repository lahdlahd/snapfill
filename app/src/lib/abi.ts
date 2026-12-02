// Minimal ABIs for the SNAPFILL contracts (must match src/*.sol).

export const orderComponents = [
  { name: "originChainId", type: "uint256" },
  { name: "originSettler", type: "address" },
  { name: "user", type: "address" },
  { name: "nonce", type: "uint256" },
  { name: "inputToken", type: "address" },
  { name: "inputAmount", type: "uint256" },
  { name: "destChainId", type: "uint256" },
  { name: "destSettler", type: "address" },
  { name: "outputToken", type: "address" },
  { name: "outputAmount", type: "uint256" },
  { name: "recipient", type: "address" },
  { name: "fillDeadline", type: "uint32" },
] as const;

export const originSettlerAbi = [
  {
    type: "event",
    name: "Open",
    inputs: [
      { name: "orderId", type: "bytes32", indexed: true },
      { name: "user", type: "address", indexed: true },
      { name: "order", type: "tuple", indexed: false, components: orderComponents },
    ],
  },
  {
    type: "event",
    name: "Settled",
    inputs: [
      { name: "orderId", type: "bytes32", indexed: true },
      { name: "solver", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
      { name: "fillChainId", type: "uint256", indexed: false },
      { name: "fillTxHash", type: "bytes32", indexed: false },
      { name: "fillBlockNumber", type: "uint256", indexed: false },
      { name: "openedAt", type: "uint64", indexed: false },
    ],
  },
  {
    type: "event",
    name: "Refunded",
    inputs: [
      { name: "orderId", type: "bytes32", indexed: true },
      { name: "user", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "SettleIgnored",
    inputs: [
      { name: "orderId", type: "bytes32", indexed: true },
      { name: "status", type: "uint8", indexed: false },
    ],
  },
  {
    type: "function",
    name: "refund",
    stateMutability: "nonpayable",
    inputs: [{ name: "orderId", type: "bytes32" }],
    outputs: [],
  },
  {
    type: "function",
    name: "orders",
    stateMutability: "view",
    inputs: [{ name: "orderId", type: "bytes32" }],
    outputs: [
      { name: "status", type: "uint8" },
      { name: "user", type: "address" },
      { name: "inputToken", type: "address" },
      { name: "inputAmount", type: "uint256" },
      { name: "fillDeadline", type: "uint32" },
      { name: "openedAt", type: "uint64" },
    ],
  },
  {
    type: "function",
    name: "REFUND_GRACE",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "open",
    stateMutability: "nonpayable",
    inputs: [
      { name: "inputToken", type: "address" },
      { name: "inputAmount", type: "uint256" },
      { name: "outputToken", type: "address" },
      { name: "outputAmount", type: "uint256" },
      { name: "recipient", type: "address" },
      { name: "fillDeadline", type: "uint32" },
    ],
    outputs: [{ name: "orderId", type: "bytes32" }],
  },
] as const;

export const destinationSettlerAbi = [
  {
    type: "event",
    name: "Filled",
    inputs: [
      { name: "orderId", type: "bytes32", indexed: true },
      { name: "filler", type: "address", indexed: true },
      { name: "repaymentAddress", type: "address", indexed: false },
      { name: "originChainId", type: "uint256", indexed: false },
      { name: "originSettler", type: "address", indexed: false },
      { name: "recipient", type: "address", indexed: false },
      { name: "outputAmount", type: "uint256", indexed: false },
    ],
  },
  {
    type: "function",
    name: "fill",
    stateMutability: "nonpayable",
    inputs: [
      { name: "order", type: "tuple", components: orderComponents },
      { name: "repaymentAddress", type: "address" },
    ],
    outputs: [{ name: "orderId", type: "bytes32" }],
  },
  {
    type: "function",
    name: "filledBy",
    stateMutability: "view",
    inputs: [{ name: "orderId", type: "bytes32" }],
    outputs: [{ type: "address" }],
  },
] as const;

export const snapfillReactiveAbi = [
  {
    type: "event",
    name: "OrderSeen",
    inputs: [
      { name: "orderId", type: "bytes32", indexed: true },
      { name: "originTxHash", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "FillHeld",
    inputs: [
      { name: "orderId", type: "bytes32", indexed: true },
      { name: "repayTo", type: "address", indexed: false },
      { name: "fillTxHash", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "FillRejected",
    inputs: [
      { name: "orderId", type: "bytes32", indexed: true },
      { name: "fillTxHash", type: "uint256", indexed: false },
      { name: "originChainId", type: "uint256", indexed: false },
      { name: "originSettler", type: "address", indexed: false },
    ],
  },
  {
    type: "event",
    name: "SettlementRequested",
    inputs: [
      { name: "orderId", type: "bytes32", indexed: true },
      { name: "repayTo", type: "address", indexed: true },
      { name: "fillTxHash", type: "uint256", indexed: false },
    ],
  },
] as const;

export const reactiveReadAbi = [
  {
    type: "function",
    name: "orders",
    stateMutability: "view",
    inputs: [{ name: "orderId", type: "bytes32" }],
    outputs: [
      { name: "stage", type: "uint8" },
      { name: "repayTo", type: "address" },
      { name: "fillTxHash", type: "uint256" },
      { name: "fillBlockNumber", type: "uint256" },
    ],
  },
] as const;

export const payableAbi = [
  {
    type: "function",
    name: "debt",
    stateMutability: "view",
    inputs: [{ name: "_contract", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

export const erc20Abi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "a", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "o", type: "address" },
      { name: "s", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "s", type: "address" },
      { name: "v", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "mint",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
] as const;

/** OriginSettler.settle, to decode the callback transaction Reactive delivered on Base. */
export const settleAbi = [
  {
    type: "function",
    name: "settle",
    stateMutability: "nonpayable",
    inputs: [
      { name: "reactive_", type: "address" },
      { name: "orderId", type: "bytes32" },
      { name: "solver", type: "address" },
      { name: "fillChainId", type: "uint256" },
      { name: "fillTxHash", type: "uint256" },
      { name: "fillBlockNumber", type: "uint256" },
    ],
    outputs: [],
  },
] as const;

export const refundRelayAbi = [
  { type: "event", name: "AutoRefunded", inputs: [{ name: "orderId", type: "bytes32", indexed: true }] },
  {
    type: "event",
    name: "RefundSkipped",
    inputs: [
      { name: "orderId", type: "bytes32", indexed: true },
      { name: "reason", type: "bytes", indexed: false },
    ],
  },
] as const;
