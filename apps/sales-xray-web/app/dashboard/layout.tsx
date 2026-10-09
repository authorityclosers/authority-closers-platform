"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";

import { useWorkspaceAccess } from "../workspace-access";

/** Gate the dashboard route before any dashboard content or reads mount. */
export default function DashboardLayout({ children }: { children: ReactNode }) {
  const access = useWorkspaceAccess();
  const router = useRouter();
  const authenticated = access?.authenticated;

  useEffect(() => {
    if (authenticated === false) router.replace("/");
  }, [authenticated, router]);

  return authenticated === true ? children : null;
}
