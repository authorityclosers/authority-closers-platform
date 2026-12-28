import { notFound } from "next/navigation";

import { ProductsFixture } from "./preview";

/** Local visual review of Products with made-up things. Never in a production build. */
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <ProductsFixture />;
}
