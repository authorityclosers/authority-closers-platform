import type { Metadata } from "next";

import { AppsView } from "./apps-view";

export const metadata: Metadata = {
  title: "Get the Sales XRay apps · Authority Closers",
  description:
    "Find Sales XRay on Google Play and the App Store, or install it on your computer.",
};

export default function AppsPage() {
  return <AppsView />;
}
