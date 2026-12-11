import { Suspense, type ReactNode } from "react";
import { ConnectLeads } from "./wizard";

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<main>Loading lead setup…</main>}>
      <ConnectLeads>{children}</ConnectLeads>
    </Suspense>
  );
}
