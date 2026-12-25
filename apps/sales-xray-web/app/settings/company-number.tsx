"use client";

/**
 * Settings → Selling → Company number: a number of the company's own in three
 * taps and one paper (owner, 25 Dec 2026: all of it inside the app).
 *
 * 1. Give me a number, or I already have one. 2. One paper. 3. Start.
 * Then this screen says where it stands until the number is live; calls go
 * from each seller's own phone all that time. It shows only where the
 * company's switch is on (server: lead_desk/telephony/number_setup.py).
 */

import { Check, FileText, LoaderCircle, PhoneCall } from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";

import {
  chooseNumber,
  readNumber,
  sendPaper,
  spacedNumber,
  startNumber,
  type CompanyNumber,
} from "../leads/company-call-client";
import { Button, Field, Segmented, Skeleton } from "../ui/kit";
import styles from "./company-number.module.css";

const ASK_AGAIN_MS = 15_000;
const MAX_PAPER = 5 * 1024 * 1024;
const PAPER_TYPES = "application/pdf,image/jpeg,image/png";
const SHORT: Record<string, string> = {
  gst: "GST",
  udyam: "Udyam",
  incorporation: "Company",
};
const STAGES = ["Paper checked", "Number given", "Switched on"];

const words = (error: unknown) =>
  error instanceof Error ? error.message : "That didn't work. Try again.";

/** Its place in Selling until the number is live. */
export function CompanyNumberCard({ value }: { value: CompanyNumber }) {
  const line =
    value.step === "working"
      ? "On its way. Nothing to do now."
      : value.step === "refused"
        ? "Add the paper again"
        : value.step === "help"
          ? "Our team is on it"
          : "One number for your whole team";
  return (
    <Link
      href="/settings/selling/number"
      className={styles.card}
      data-sx-feature="settings_company_number_open"
    >
      <span className={styles.phoneSmall} aria-hidden="true" />
      <span className={styles.cardWords}>
        <strong>Company number</strong>
        <span>{line}</span>
      </span>
    </Link>
  );
}

export function CompanyNumberScreen() {
  const [value, setValue] = useState<CompanyNumber | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(
    (signal?: AbortSignal) =>
      readNumber(signal).then(
        (next) => {
          setValue(next);
          setFailed(false);
        },
        () => {
          if (!signal?.aborted) setFailed(true);
        },
      ),
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal);
    return () => controller.abort();
  }, [read]);

  // While it is on its way, the screen follows by itself.
  const working = value?.step === "working";
  useEffect(() => {
    if (!working) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void read(controller.signal);
    }, ASK_AGAIN_MS);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [working, read]);

  const act = async (work: () => Promise<CompanyNumber>) => {
    setBusy(true);
    setError(null);
    try {
      setValue(await work());
    } catch (reason) {
      setError(words(reason));
    } finally {
      setBusy(false);
    }
  };

  if (!value)
    return failed ? (
      <Slab title="This didn't load" say="Check your internet, then try again.">
        <Button
          data-sx-feature="settings_company_number_retry"
          variant="primary"
          onClick={() => void read()}
        >
          Try again
        </Button>
      </Slab>
    ) : (
      <div className={styles.screen} aria-busy="true">
        <Skeleton height={320} />
      </div>
    );

  if (!value.available)
    return (
      <Slab
        title="Not here yet"
        say="Your company doesn't have this yet. Calls go from your phone."
      />
    );

  if (value.step === "live")
    return (
      <Slab
        title={value.number ? spacedNumber(value.number) : "Your number"}
        figure
        say={
          value.legalWait
            ? "It's yours. Calls from it start after the legal check; until then they go from your phone."
            : "Live. Tap Call on a lead: your phone rings first, then theirs."
        }
      >
        <Link
          href="/settings/selling"
          className={styles.link}
          data-sx-feature="settings_company_number_calling"
        >
          Calling settings
        </Link>
      </Slab>
    );

  if (value.step === "help")
    return (
      <Slab
        title="We're sorting this out"
        say="Our team is on it. Until then, calls go from your phone."
      />
    );

  if (value.step === "working") return <OnItsWay stage={value.stage} />;

  if (!value.canManage)
    return (
      <Slab
        title="A number for your company"
        say="Your owner or admin sets it up. Until then, calls go from your phone."
      />
    );

  if (value.step === "choose")
    return (
      <Slab
        title="A number for your company"
        say="Your whole team calls from it. Your leads see one number."
        error={error}
      >
        <Button
          data-sx-feature="settings_company_number_new"
          variant="primary"
          disabled={busy}
          onClick={() => void act(() => chooseNumber("new"))}
        >
          Give me a number
        </Button>
        <Button
          data-sx-feature="settings_company_number_have"
          disabled={busy}
          onClick={() => void act(() => chooseNumber("have"))}
        >
          I already have one
        </Button>
      </Slab>
    );

  if (value.step === "ready")
    return (
      <Ready
        value={value}
        busy={busy}
        error={error}
        onStart={(mobile) => void act(() => startNumber(mobile))}
        onChange={() => setValue({ ...value, step: "paper" })}
      />
    );

  return (
    <Paper
      value={value}
      busy={busy}
      error={error}
      onError={setError}
      onSend={(paper) => void act(() => sendPaper(paper))}
    />
  );
}

/** One thing said big, the company's phone above it, and what to tap. */
function Slab({
  title,
  say,
  figure = false,
  error = null,
  children,
}: {
  title: string;
  say: ReactNode;
  figure?: boolean;
  error?: string | null;
  children?: ReactNode;
}) {
  return (
    <section className={styles.screen}>
      <span className={styles.phone} aria-hidden="true" />
      <h2 className={styles.title} data-figure={figure ? "" : undefined}>
        {title}
      </h2>
      <p className={styles.say}>{say}</p>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      {children ? <div className={styles.taps}>{children}</div> : null}
    </section>
  );
}

function OnItsWay({ stage }: { stage: number }) {
  return (
    <section className={styles.screen}>
      <span className={styles.phone} aria-hidden="true" />
      <h2 className={styles.title}>Your number is on its way</h2>
      <p className={styles.say}>
        Nothing to do now. Until it&apos;s here, calls go from your phone.
      </p>
      <ol className={styles.stages} aria-live="polite">
        {STAGES.map((name, index) => {
          const state =
            index + 1 < stage ? "done" : index + 1 === stage ? "now" : "next";
          return (
            <li
              key={name}
              data-state={state}
              aria-current={state === "now" ? "step" : undefined}
            >
              {state === "done" ? (
                <Check size={20} aria-hidden="true" />
              ) : state === "now" ? (
                <LoaderCircle size={20} aria-hidden="true" />
              ) : (
                <span className={styles.gap} aria-hidden="true" />
              )}
              {name}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Paper({
  value,
  busy,
  error,
  onError,
  onSend,
}: {
  value: CompanyNumber;
  busy: boolean;
  error: string | null;
  onError: (words: string | null) => void;
  onSend: (paper: {
    type: string;
    business: string;
    name: string;
    data: string;
  }) => void;
}) {
  const [type, setType] = useState(
    value.paper?.type ?? value.papers[0]?.type ?? "gst",
  );
  const [business, setBusiness] = useState(value.business ?? "");
  const file = useRef<HTMLInputElement>(null);
  const label =
    value.papers.find((paper) => paper.type === type)?.label ??
    "GST certificate";

  const picked = async (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0];
    event.target.value = "";
    if (!chosen) return;
    onError(null);
    try {
      const ready = await smallEnough(chosen);
      onSend({
        type,
        business: business.trim(),
        name: chosen.name.slice(0, 200),
        data: await inBase64(ready),
      });
    } catch (reason) {
      onError(words(reason));
    }
  };

  return (
    <section className={styles.screen}>
      <span className={styles.phone} aria-hidden="true" />
      <h2 className={styles.title}>
        {value.step === "refused" ? "Add the paper again" : "Add one paper"}
      </h2>
      <p className={styles.say}>
        {value.step === "refused" && value.reason
          ? value.reason
          : value.kind === "have"
            ? "Calls here can't show a SIM's number, so you get a new one. Your own keeps working."
            : "It shows the number belongs to your company."}
      </p>
      <div className={styles.form}>
        <div className={styles.kinds}>
          <Segmented
            data-sx-feature="settings_company_number_paper_type"
            label="Which paper"
            items={value.papers.map((paper) => ({
              key: paper.type,
              label: SHORT[paper.type] ?? paper.label,
            }))}
            value={type}
            onChange={setType}
          />
        </div>
        <Field label="Company name on the paper">
          <input
            data-sx-feature="settings_company_number_business"
            className={styles.input}
            autoComplete="organization"
            maxLength={120}
            value={business}
            onChange={(event) => setBusiness(event.target.value)}
          />
        </Field>
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <div className={styles.taps}>
        <input
          ref={file}
          data-sx-feature="settings_company_number_paper_file"
          className={styles.file}
          type="file"
          accept={PAPER_TYPES}
          aria-label={label}
          tabIndex={-1}
          onChange={(event) => void picked(event)}
        />
        <Button
          data-sx-feature="settings_company_number_paper_add"
          variant="primary"
          disabled={busy || business.trim().length < 2}
          onClick={() => file.current?.click()}
        >
          {busy ? "Adding…" : `Add ${label}`}
        </Button>
        <p className={styles.small}>
          A PDF or a clear photo of the whole page.
        </p>
      </div>
    </section>
  );
}

function Ready({
  value,
  busy,
  error,
  onStart,
  onChange,
}: {
  value: CompanyNumber;
  busy: boolean;
  error: string | null;
  onStart: (mobile: string | null) => void;
  onChange: () => void;
}) {
  const [mobile, setMobile] = useState(value.myMobile ?? "");
  return (
    <section className={styles.screen}>
      <span className={styles.phone} aria-hidden="true" />
      <h2 className={styles.title}>Ready to start</h2>
      <p className={styles.say}>
        {value.paper
          ? "The phone company checks your paper, then your number is switched on."
          : "We switch your number on."}{" "}
        Until then, calls go from your phone.
      </p>
      <div className={styles.form}>
        {value.paper ? (
          <div className={styles.paper}>
            <FileText size={20} aria-hidden="true" />
            <span>
              <strong>{value.paper.label}</strong>
              <span>{value.business}</span>
            </span>
            <button
              type="button"
              className={styles.change}
              data-sx-feature="settings_company_number_paper_change"
              onClick={onChange}
            >
              Change
            </button>
          </div>
        ) : null}
        <Field
          label="Your mobile"
          hint="It rings first when you call a lead, and when a lead calls back."
        >
          <input
            data-sx-feature="settings_company_number_mobile"
            className={styles.input}
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={mobile}
            onChange={(event) => setMobile(event.target.value)}
          />
        </Field>
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <div className={styles.taps}>
        <Button
          data-sx-feature="settings_company_number_start"
          variant="primary"
          disabled={busy || mobile.trim().length === 0}
          onClick={() => onStart(mobile.trim() || null)}
        >
          <PhoneCall size={18} aria-hidden="true" />
          {busy ? "Starting…" : "Start my number"}
        </Button>
      </div>
    </section>
  );
}

/** A phone's photo is often over the 5 MB a paper may be: made smaller here. */
async function smallEnough(file: File): Promise<Blob> {
  if (file.size <= MAX_PAPER) return file;
  if (!file.type.startsWith("image/"))
    throw new Error("That file is over 5 MB. Add a smaller one.");
  const picture = await createImageBitmap(file);
  const scale = Math.min(1, 2600 / Math.max(picture.width, picture.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(picture.width * scale);
  canvas.height = Math.round(picture.height * scale);
  canvas
    .getContext("2d")
    ?.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  const smaller = await new Promise<Blob | null>((done) =>
    canvas.toBlob(done, "image/jpeg", 0.88),
  );
  if (!smaller || smaller.size > MAX_PAPER)
    throw new Error("That photo is over 5 MB. Add a smaller one.");
  return smaller;
}

function inBase64(blob: Blob): Promise<string> {
  return new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => fail(new Error("That file didn't open. Try again."));
    reader.readAsDataURL(blob);
  });
}
