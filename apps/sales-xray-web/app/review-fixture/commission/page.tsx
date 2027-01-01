import { notFound } from "next/navigation";

import { CommissionFixture } from "./preview";

/** Local visual review of Commission with made-up sellers and sums. Never in a production build. */
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <CommissionFixture />;
}
