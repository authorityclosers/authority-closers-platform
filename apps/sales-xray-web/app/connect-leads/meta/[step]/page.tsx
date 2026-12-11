export const dynamicParams = false;

export function generateStaticParams() {
  return ["page", "forms", "review", "done"].map((step) => ({ step }));
}

export default function Page() {
  return null;
}
