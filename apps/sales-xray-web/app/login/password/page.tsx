"use client";

import { LoginScreen } from "../login-screen";

/**
 * Sign-in that opens on the password form, drawn that way from the first
 * paint (a static page, so no email step flashes first). The signed-out
 * welcome's "Use my existing password" comes here (Play review, 21 Dec 2026:
 * one tap from the app's first screen to the password field).
 */
export default function PasswordLoginPage() {
  return <LoginScreen startWith="password" />;
}
