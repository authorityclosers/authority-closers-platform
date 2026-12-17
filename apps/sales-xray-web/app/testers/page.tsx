import type { Metadata } from "next";

import { TestersPage } from "./testers-page";

export const metadata: Metadata = {
  title: "Test Sales XRay",
  description:
    "Join the Sales XRay early-access group for Android and help shape the app.",
};

export default function Page() {
  return <TestersPage />;
}
