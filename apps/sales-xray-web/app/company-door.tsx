"use client";

import {
  ArrowRight,
  Building2,
  Eye,
  EyeOff,
  LockKeyhole,
  Moon,
  PhoneCall,
  Sun,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import { DeletionHelp } from "./deletion-help";
import { phoneHistory } from "./leads/native-phone";
import { useCompanyOnline } from "./company-online";
import { useTheme } from "./lightbox/theme-provider";
import { BrandMark } from "./shell/brand-lockup";
import { useIPhoneApp } from "./in-app-client";
import { noteSignIn } from "./telemetry";
import styles from "./company-door.module.css";

export function CompanyFrame({
  title,
  lead,
  children,
}: {
  title: ReactNode;
  lead?: ReactNode;
  children: ReactNode;
}) {
  const theme = useTheme();
  const dark = theme?.resolved === "dark";
  const Mode = dark ? Sun : Moon;
  return (
    <main className={`xray-app ${styles.page}`}>
      <header className={styles.header}>
        <div className={styles.bar}>
          <div className={styles.brand} role="img" aria-label="Sales XRay">
            <BrandMark markOnly onDark />
            <span>Sales XRay</span>
          </div>
          {theme && (
            <button
              type="button"
              data-sx-feature="company_theme"
              aria-label={dark ? "Use light theme" : "Use dark theme"}
              onClick={() => theme.setPreference(dark ? "light" : "dark")}
            >
              <Mode aria-hidden size={21} />
            </button>
          )}
        </div>
        <h1>{title}</h1>
        {lead && <div className={styles.lead}>{lead}</div>}
      </header>
      {children}
    </main>
  );
}

// No feature claims until the phone reports support for this session.
// Read it from the phone again on return, ignoring stale replies and event data.
function useSignInCalls(iphone: boolean) {
  const [state, setState] = useState<"on" | "paused_signed_out" | null>(null);
  useEffect(() => {
    if (iphone || !/Android/i.test(navigator.userAgent)) return;
    let generation = 0;
    async function refresh() {
      const current = ++generation;
      try {
        const raw = await phoneHistory("callLogHealth");
        const health = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (current === generation)
          setState(
            health?.v === 1 &&
              (health.state === "paused_signed_out" || health.state === "on")
              ? health.state
              : null,
          );
      } catch {
        if (current === generation) setState(null);
      }
    }
    void refresh();
    window.addEventListener("sx:call-log-health", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      generation++;
      window.removeEventListener("sx:call-log-health", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [iphone]);
  return iphone ? null : state;
}

/** The server's own least length for a password of one's own. */
const OWN_PASSWORD = 12;
const moreLetters = (typed: number) => {
  const more = OWN_PASSWORD - typed;
  return more > 0 ? `${more} more letters or numbers` : "";
};

export function CompanySignIn({
  onAuthenticated,
  providers,
  busy,
  providerStatus,
}: {
  onAuthenticated: () => void;
  providers: ReactNode;
  busy: boolean;
  providerStatus?: ReactNode;
}) {
  const iphone = useIPhoneApp();
  const online = useCompanyOnline();
  const calls = useSignInCalls(iphone);
  const [changing, setChanging] = useState(false);
  const [show, setShow] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [forgot, setForgot] = useState(false);
  const [short, setShort] = useState("");
  const login = useRef<HTMLInputElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const own = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    function clear() {
      request.current?.abort();
      for (const field of [login, first, own])
        if (field.current) field.current.value = "";
      setChanging(false);
      setShow(false);
      setPending(false);
      setError("");
      setForgot(false);
    }
    window.addEventListener("pagehide", clear);
    return () => {
      request.current?.abort();
      window.removeEventListener("pagehide", clear);
    };
  }, []);
  useEffect(() => {
    if (changing) own.current?.focus();
  }, [changing]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || busy || !online) return;
    if (
      changing &&
      (!own.current?.value || own.current.value === first.current?.value)
    ) {
      setError("Choose your own password. Don’t reuse the start password.");
      return;
    }
    if (changing && (own.current?.value.length ?? 0) < OWN_PASSWORD) {
      setShort(moreLetters(own.current?.value.length ?? 0));
      own.current?.focus();
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setPending(true);
    try {
      const result = await fetch("/v1/auth/password/login", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(20000),
        ]),
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          email: login.current?.value.trim(),
          password: first.current?.value,
          ...(changing ? { new_password: own.current?.value } : {}),
        }),
      });
      if (controller.signal.aborted) return;
      if (result.status === 409 && !changing) {
        setChanging(true);
        setShow(false);
      } else if (result.ok && (await result.json()).authenticated === true) {
        if (first.current) first.current.value = "";
        if (own.current) own.current.value = "";
        noteSignIn("password");
        onAuthenticated();
      } else {
        setError(
          result.status === 429
            ? "Too many attempts. Try again later."
            : changing
              ? "Choose a different password with at least 12 characters. If your start password has expired, ask your administrator."
              : "Check your company login and password, then try again.",
        );
      }
    } catch {
      if (!controller.signal.aborted)
        setError(
          "Couldn’t connect. Check your internet connection and try again.",
        );
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  const disabled = busy || pending || !online;
  const reveal = (
    <button
      aria-label={show ? "Hide password" : "Show password"}
      aria-pressed={show}
      data-sx-feature="company_show_password"
      type="button"
      onClick={() => setShow(!show)}
    >
      {show ? <EyeOff size={21} /> : <Eye size={21} />}
    </button>
  );
  return (
    <CompanyFrame
      title={
        changing ? (
          "Choose your own password"
        ) : (
          <>
            Sign in with <br />
            your company&apos;s <br />
            <span>Sales XRay account</span>
          </>
        )
      }
      lead={
        changing ? (
          "Your administrator gave you a start password. Now choose your own."
        ) : calls === "paused_signed_out" ? (
          <button
            type="button"
            className={styles.resume}
            data-sx-feature="company_resume_sign_in"
            onClick={() =>
              (login.current?.value ? first : login).current?.focus()
            }
          >
            <PhoneCall size={17} aria-hidden />
            <span>Call logging is off. Sign in to turn it on.</span>
          </button>
        ) : (
          <>
            <PhoneCall size={17} aria-hidden />
            {calls === "on"
              ? "Save calls to leads automatically."
              : "Keep calls and leads together."}
          </>
        )
      }
    >
      <div className={styles.body}>
        {/* The app says itself what is missing; the browser's own box is long,
            in its own words, and covers the button. */}
        <form
          className={styles.form}
          onSubmit={submit}
          aria-busy={disabled}
          noValidate={changing}
        >
          <label hidden={changing} htmlFor="company-login">
            Company login
          </label>
          <div className={styles.field} hidden={changing}>
            <Building2 size={21} aria-hidden />
            <input
              id="company-login"
              ref={login}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="Login name or work email"
              maxLength={320}
              required
              readOnly={changing || pending || busy}
              data-sx-feature="company_login"
            />
          </div>
          <label hidden={changing} htmlFor="company-password">
            Password
          </label>
          <div className={styles.field} hidden={changing}>
            <LockKeyhole size={21} aria-hidden />
            <input
              id="company-password"
              ref={first}
              type={show && !changing ? "text" : "password"}
              autoComplete="current-password"
              required
              maxLength={256}
              readOnly={pending || busy || changing}
              data-sx-feature="company_password"
            />
            {!changing && reveal}
          </div>
          {/* The same words for everybody: they say nothing of a login. */}
          {!changing && (
            <div className={styles.forgot}>
              <button
                type="button"
                data-sx-feature="company_forgot_password"
                aria-expanded={forgot}
                aria-controls="company-forgot"
                onClick={() => setForgot(!forgot)}
              >
                Forgot password?
              </button>
              <p id="company-forgot" role="status">
                {forgot &&
                  "Ask your company’s administrator for a new start password. Sign in with it here, then choose your own."}
              </p>
            </div>
          )}
          {changing && (
            <>
              <label htmlFor="own-password">New password</label>
              <p id="own-password-help">
                Use at least 12 characters. Don’t reuse the start password.
              </p>
              <div className={styles.field}>
                <LockKeyhole size={21} aria-hidden />
                <input
                  id="own-password"
                  aria-describedby="own-password-help own-password-short"
                  ref={own}
                  type={show ? "text" : "password"}
                  autoComplete="new-password"
                  minLength={OWN_PASSWORD}
                  aria-invalid={short ? true : undefined}
                  onChange={(event) => {
                    if (short) setShort(moreLetters(event.target.value.length));
                  }}
                  maxLength={256}
                  required
                  readOnly={pending || busy}
                  data-sx-feature="company_new_password"
                />
                {reveal}
              </div>
              <p id="own-password-short" className={styles.short} role="status">
                {short}
              </p>
            </>
          )}
          {!online && (
            <p role="status">You’re offline. Reconnect to sign in.</p>
          )}
          {error && <p role="alert">{error}</p>}
          <button
            type="submit"
            className={styles.primary}
            disabled={disabled}
            data-sx-feature="company_sign_in"
            data-sx-kind="submit"
          >
            {pending
              ? "Signing in…"
              : changing
                ? "Save and open Home"
                : "Sign in"}
            <ArrowRight size={21} aria-hidden />
          </button>
          {changing && (
            <button
              type="button"
              disabled={pending || busy}
              className={styles.quiet}
              data-sx-feature="company_login_back"
              onClick={() => {
                setChanging(false);
                setShow(false);
                setError("");
                if (first.current) first.current.value = "";
              }}
            >
              Back to sign in
            </button>
          )}
        </form>
        {!changing && providers && (
          <fieldset disabled={pending || !online} className={styles.providers}>
            <legend className={styles.divider}>or</legend>
            {providers}
            <p>Use the address your company knows.</p>
          </fieldset>
        )}
        {!changing && providerStatus}
      </div>
      <footer>
        No login yet? <strong>Ask your administrator.</strong>
        {!changing && <DeletionHelp />}
      </footer>
    </CompanyFrame>
  );
}
