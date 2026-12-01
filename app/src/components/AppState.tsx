"use client";
import { createContext, useContext } from "react";
import { useOrderTrack } from "@/lib/useOrderTrack";

type Ctx = ReturnType<typeof useOrderTrack>;
const C = createContext<Ctx | undefined>(undefined);

/** Holds the order being tracked, so it keeps running while you move between pages. */
export function AppState({ children }: { children: React.ReactNode }) {
  const t = useOrderTrack();
  return <C.Provider value={t}>{children}</C.Provider>;
}

export function useTrack() {
  const v = useContext(C);
  if (!v) throw new Error("useTrack outside AppState");
  return v;
}
