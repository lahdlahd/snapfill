import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { baseSepolia } from "./config";

// Orders are opened on Base Sepolia, so it is the only chain the wallet needs.
export const wagmiConfig = createConfig({
  chains: [baseSepolia],
  connectors: [injected()],
  // Each installed wallet announces itself (EIP-6963) and gets its own connector.
  multiInjectedProviderDiscovery: true,
  transports: { [baseSepolia.id]: http() },
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
