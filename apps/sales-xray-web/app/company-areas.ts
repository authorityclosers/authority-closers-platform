"use client";

import { createContext, useContext } from "react";
import { CALLS_PATH } from "./analysis-routes";

// Only complete paths select a screen. Parameters may select a lead or a
// follow-up list, but never select a different part of the website.
const screens = {
  "/auth/complete": "public",
  "/privacy": "public",
  "/terms": "public",
  "/contact": "public",
  "/data-deletion": "public",
  "/account-closed": "closed",
  "/organisation/invites": "invite",
  "/dashboard": "today",
  "/calls": "week",
  [CALLS_PATH]: "week",
  "/leads": "leads",
  "/settings": "settings",
  "/settings/team": "team",
  "/settings/privacy": "settings",
  "/settings/help": "settings",
  "/settings/security": "settings",
  "/help/your-data": "help",
} as const;

export type CompanyScreen = (typeof screens)[keyof typeof screens];
export function companyScreen(path: string): CompanyScreen | null {
  const route = path.replace(/\/$/, "");
  return Object.hasOwn(screens, route)
    ? screens[route as keyof typeof screens]
    : null;
}

export const CompanyArea = createContext<CompanyScreen | null>(null);
export const useCompanyArea = () => useContext(CompanyArea);
