/**
 * "Sales manager · Admin of Bright Homes": your role (job title), then the
 * business you are in, saying when you run it (owner, 10 Dec 2026: role and
 * company from the first login; bug B23: nothing said "you are Admin of X").
 * Shared by Home and the You menu.
 */
export function helloLine(
  title: string | null,
  business: string | null,
  access: string | null = null,
): string | null {
  const name = business?.trim();
  const place = name
    ? access === "owner"
      ? `Owner of ${name}`
      : access === "admin"
        ? `Admin of ${name}`
        : name
    : null;
  return [title?.trim(), place].filter(Boolean).join(" · ") || null;
}
