export const dynamicParams = false;

export function generateStaticParams() {
  return ["page", "plan", "forms", "review", "done", "manage"].map((step) => ({
    step,
  }));
}

export default function Page() {
  return null;
}
