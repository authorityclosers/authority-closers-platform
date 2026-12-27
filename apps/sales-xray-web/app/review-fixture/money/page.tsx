import { notFound } from "next/navigation";

import { MoneyFixture } from "./preview";

/** Local visual review of Money to collect with made-up people. Never in a production build. */
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <MoneyFixture />;
}
