import { notFound } from "next/navigation";

import { MarketPreview } from "./market-preview";

/** Local visual review of Your market with made-up companies. Never in a production build. */
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <MarketPreview />;
}
