/**
 * The repayment wait solvers face today, from the largest intent bridge's own documentation.
 * Across: relayers fill with their own capital and are repaid after fills are bundled (about every 1.5 hours)
 * and the bundle passes an optimistic challenge window. Its docs list the relayer's capital lock-up as
 * "until bundle settlement (~1.5 hours)".
 */
export const ACROSS = {
  lockupMinutes: 90,
  source: "https://docs.across.to/reference/actors-in-the-system",
  challengeSource: "https://docs.across.to/guides/concepts/intents-architecture",
};
