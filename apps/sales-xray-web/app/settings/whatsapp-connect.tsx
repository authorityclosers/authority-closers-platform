"use client";

/**
 * Connect WhatsApp: what happens and what to have ready, one button, and after
 * Meta's window every step as it is done (owner, 26 Dec 2026: "log in with Meta
 * and WhatsApp must connect at once"). The server does one step per ask and
 * keeps it, so a closed page or a sleeping phone loses nothing: the page reads
 * where it was and goes on. A step that stops says why and offers one way on.
 */
import {
  Check,
  Loader2,
  Lock,
  MessageCircleQuestion,
  MessagesSquare,
  Plus,
  Smartphone,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { BRANDS } from "../brands/brand-registry";
import {
  startConnect,
  useAppConnect,
  type ConnectOutcome,
} from "../leads/app-connect";
import { inPhoneApp } from "../leads/native-phone";
import { LeadsError } from "../leads/leads-client";
import { BrandMark } from "../report-entities";
import { goToProvider } from "../sign-in-connect";
import { Empty } from "../ui/kit";
import {
  PhoneAction,
  PhoneChoice,
  PhoneFold,
  PhoneLink,
  PhoneRows,
  PhoneRowsGhost,
} from "./phone-rows";
import {
  doStep,
  readSetup,
  readTrip,
  startUrl,
  stopOf,
  tripSearch,
  type Return,
  type Setup,
  type SetupNumber,
  type SetupStep,
  type StepKey,
  type Way,
} from "./whatsapp-connect-client";
import shared from "./app-screens.module.css";
import styles from "./whatsapp-connect.module.css";

const ASK_US = `mailto:support@authorityclosers.com?subject=${encodeURIComponent(
  "Please connect WhatsApp",
)}`;
/** A step this near is waited for here; a longer wait is the server's. */
const SOON_S = 400;
const HELLO_MS = 3000;
const HELLO_FOR_MS = 5 * 60_000;
const whatsappMark = BRANDS.find((brand) => brand.key === "whatsapp");

const words = (error: unknown) =>
  error instanceof LeadsError
    ? error.message
    : "Check your connection and try again.";

/* ---------- Where it stands ---------- */

function useSetup() {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [misses, setMisses] = useState(0);
  // A read that began before a step was done is old.
  const saves = useRef(0);
  const latest = useRef<Setup | null>(null);
  // The steps whose way on opened another page: asked again on the way back.
  const opened = useRef<{ id: string; key: StepKey } | null>(null);

  const show = useCallback((next: Setup) => {
    latest.current = next;
    setSetup(next);
  }, []);
  const read = useCallback(async () => {
    const began = saves.current;
    try {
      const next = await readSetup();
      setFailed(null);
      setMisses(0);
      if (began === saves.current) show(next);
    } catch (error) {
      setRefused(error instanceof LeadsError && error.status === 403);
      setFailed(words(error));
    }
  }, [show]);
  const step = useCallback(
    async (id: string, body: { again?: StepKey; pin?: string } = {}) => {
      if (body.again || body.pin) setBusy(`${id}:${body.again ?? "number"}`);
      try {
        const next = await doStep(id, body);
        saves.current += 1;
        setMisses(0);
        setFailed(null);
        if (latest.current)
          show({
            ...latest.current,
            numbers: latest.current.numbers.map((one) =>
              one.id === id ? next : one,
            ),
          });
      } catch (error) {
        setMisses((count) => count + 1);
        setFailed(words(error));
      } finally {
        setBusy(null);
      }
    },
    [show],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the state is set once the answer is here
    void read();
  }, [read]);

  // The next step by itself; after a lost connection a little later each time.
  const coming = setup?.numbers.find(
    (one) => typeof one.nextIn === "number" && one.nextIn <= SOON_S,
  );
  useEffect(() => {
    if (!coming) return;
    const pause = misses
      ? Math.min(30_000, 2000 * 2 ** misses)
      : Math.max(500, (coming.nextIn ?? 0) * 1000);
    const timer = window.setTimeout(() => void step(coming.id), pause);
    return () => window.clearTimeout(timer);
  }, [coming, misses, step]);

  // Back from another page, another app or a sleep: see where it stands now.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState !== "visible") return;
      const again = opened.current;
      opened.current = null;
      if (again) void step(again.id, { again: again.key });
      else void read();
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("online", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("online", back);
    };
  }, [read, step]);

  return {
    setup,
    failed,
    refused,
    busy,
    read,
    step,
    leaving: (id: string, key: StepKey) => {
      opened.current = { id, key };
    },
  };
}

/** The trip's end from the address, once; then the address is plain again. */
function useTrip() {
  const [trip, setTrip] = useState<Return | null>(null);
  useEffect(() => {
    const found = readTrip(window.location.search);
    if (!found) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the address is only here in the browser
    setTrip(found);
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname + window.location.hash,
    );
  }, []);
  return [trip, setTrip] as const;
}

/* ---------- Before Meta ---------- */

const TRIP = [
  {
    title: "Sign in to Facebook",
    sub: "The account with full control of your business.",
  },
  {
    title: "Choose your number",
    sub: "Go on until Meta says it is finished.",
  },
  {
    title: "Come back here",
    sub: "We set up the rest and show you each step.",
  },
];

function Trip() {
  return (
    <PhoneRows label="What happens">
      {TRIP.map((step, index) => (
        <PhoneLink
          key={step.title}
          compact
          face={
            <span className={styles.count} aria-hidden="true">
              {index + 1}
            </span>
          }
          title={step.title}
          sub={step.sub}
        />
      ))}
    </PhoneRows>
  );
}

function Ready({ items }: { items: readonly string[] }) {
  return (
    <ul className={styles.ready} aria-label="Have ready">
      {items.map((item) => (
        <li key={item}>
          <Check size={16} strokeWidth={2.5} aria-hidden="true" />
          {item}
        </li>
      ))}
    </ul>
  );
}

/** Why it stopped and what to do, over the button that goes on. */
function Stop({ way }: { way: Way }) {
  return (
    <section className={styles.stop} role="alert">
      <h2>
        <TriangleAlert size={18} aria-hidden="true" />
        {way.title}
      </h2>
      <p>{way.why}</p>
      <p>{way.fix}</p>
      {way.do === "open" && way.url ? (
        <a
          className={shared.primary}
          data-sx-feature="settings_whatsapp_fix"
          href={way.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          {way.action}
        </a>
      ) : way.do === "ask" ? (
        <a
          className={shared.primary}
          data-sx-feature="settings_app_ask_us"
          href={ASK_US}
        >
          {way.action}
        </a>
      ) : null}
    </section>
  );
}

/** What Meta's window said, when it said it only there. */
function Said({ refusals }: { refusals: readonly Way[] }) {
  const [shown, setShown] = useState(false);
  if (!refusals.length) return null;
  if (!shown)
    return (
      <PhoneRows name="Help">
        <PhoneAction
          icon={MessageCircleQuestion}
          title="Did Meta show a message?"
          feature="settings_whatsapp_said"
          onTap={() => setShown(true)}
        />
      </PhoneRows>
    );
  return (
    <PhoneRows label="What did Meta say?">
      {refusals.map((way) => (
        <PhoneFold
          key={way.key}
          title={way.title}
          feature="settings_whatsapp_said_open"
        >
          <div className={shared.why}>
            <p>{way.fix}</p>
            {way.do === "open" && way.url ? (
              <a
                className={shared.textLink}
                data-sx-feature="settings_whatsapp_fix"
                href={way.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {way.action}
              </a>
            ) : way.do === "ask" ? (
              <a
                className={shared.textLink}
                data-sx-feature="settings_app_ask_us"
                href={ASK_US}
              >
                {way.action}
              </a>
            ) : null}
          </div>
        </PhoneFold>
      ))}
    </PhoneRows>
  );
}

function Start({
  setup,
  stop,
  onApp,
  going,
  onPick,
  onGo,
  onBack,
}: {
  setup: Setup;
  stop: Way | null;
  onApp: boolean;
  going: boolean;
  onPick: (onApp: boolean) => void;
  onGo: () => void;
  /** To the numbers that are here already. */
  onBack?: () => void;
}) {
  // The stop's own button is the filled one; Meta comes after it.
  const second = stop?.do === "open" || stop?.do === "ask";
  const button = setup.open ? (
    <button
      type="button"
      className={second ? shared.secondary : shared.primary}
      data-sx-feature="settings_whatsapp_connect"
      aria-busy={going || undefined}
      disabled={going}
      onClick={onGo}
    >
      {going
        ? "Opening Facebook"
        : stop
          ? "Connect again"
          : "Connect with Meta"}
    </button>
  ) : second ? null : (
    <a
      className={shared.primary}
      data-sx-feature="settings_app_ask_us"
      href={ASK_US}
    >
      Ask us
    </a>
  );
  return (
    <>
      {stop ? (
        <>
          <Stop way={stop} />
          {button}
        </>
      ) : (
        <header className={shared.hero}>
          <span className={shared.mark} aria-hidden="true">
            {whatsappMark ? <BrandMark brand={whatsappMark} size={64} /> : null}
          </span>
          <p className={shared.state}>
            {setup.open
              ? "Messages to your number come into Chats, and you answer them there."
              : "For now we connect your number together with you. Write to us, and have this ready."}
          </p>
        </header>
      )}
      <PhoneRows name="Which number">
        <PhoneChoice
          icon={Smartphone}
          tone="leads"
          title="My Business app number"
          sub="It stays on your phone too."
          picked={onApp}
          feature="settings_whatsapp_keep_app"
          onPick={() => onPick(true)}
        >
          <Ready
            items={[
              "The phone with WhatsApp Business, updated. Meta gives a code to scan or type in it.",
              "On ordinary WhatsApp? Move to WhatsApp Business first.",
              "New chats come here. Older ones stay on the phone.",
            ]}
          />
        </PhoneChoice>
        <PhoneChoice
          icon={Plus}
          tone="company"
          title="A new number"
          sub="It can’t be on WhatsApp now."
          picked={!onApp}
          feature="settings_whatsapp_new_number"
          onPick={() => onPick(false)}
        >
          <Ready
            items={[
              "The phone with this number: Meta sends a code by SMS or calls.",
              "Your business’s name, as customers know it.",
            ]}
          />
        </PhoneChoice>
      </PhoneRows>
      {stop ? null : button}
      {stop ? null : (
        <>
          <Trip />
          <p className={shared.quiet}>
            Meta bills your business for its messages; Sales XRay adds nothing.
          </p>
        </>
      )}
      <Said refusals={setup.refusals} />
      {onBack ? (
        <PhoneRows label="Here already">
          {setup.numbers.map((number) => (
            <PhoneAction
              key={number.id}
              icon={Smartphone}
              title={number.displayNumber}
              sub={lineOf(number)}
              feature="settings_whatsapp_back"
              onTap={onBack}
            />
          ))}
        </PhoneRows>
      ) : null}
    </>
  );
}

/* ---------- After Meta ---------- */

function Face({ state }: { state: SetupStep["state"] }) {
  return (
    <span className={styles.face} data-state={state} aria-hidden="true">
      {state === "done" ? (
        <Check size={18} strokeWidth={2.75} />
      ) : state === "now" ? (
        <Loader2 size={18} strokeWidth={2.5} />
      ) : state === "stuck" ? (
        <TriangleAlert size={17} strokeWidth={2.25} />
      ) : null}
    </span>
  );
}

const clock = (at: string) =>
  new Date(at).toLocaleString(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });

function Pin({
  busy,
  filled,
  way,
  onPin,
}: {
  busy: boolean;
  filled: boolean;
  way: Way;
  onPin: (pin: string) => void;
}) {
  const [pin, setPin] = useState("");
  return (
    <form
      className={styles.pin}
      onSubmit={(event) => {
        event.preventDefault();
        if (pin.length === 6) onPin(pin);
      }}
    >
      <input
        aria-label="The number’s 6-digit PIN"
        inputMode="numeric"
        autoComplete="off"
        maxLength={6}
        value={pin}
        placeholder="6 digits"
        data-sx-feature="settings_whatsapp_pin"
        onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))}
      />
      <button
        type="submit"
        className={filled ? shared.primary : shared.secondary}
        data-sx-feature="settings_whatsapp_pin_send"
        aria-busy={busy || undefined}
        disabled={busy || pin.length !== 6}
      >
        {way.action}
      </button>
      {way.url ? (
        <a
          className={shared.textLink}
          data-sx-feature="settings_whatsapp_fix"
          href={way.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open WhatsApp Manager
        </a>
      ) : null}
    </form>
  );
}

/** One way on for a step that stopped. */
function WayOn({
  step,
  way,
  busy,
  filled,
  onAgain,
  onPin,
  onLeave,
  onConnect,
}: {
  step: SetupStep;
  way: Way;
  busy: boolean;
  filled: boolean;
  onAgain: () => void;
  onPin: (pin: string) => void;
  onLeave: () => void;
  onConnect: () => void;
}) {
  const look = filled ? shared.primary : shared.secondary;
  if (way.do === "pin")
    return <Pin busy={busy} filled={filled} way={way} onPin={onPin} />;
  if (way.do === "wait")
    return step.until ? (
      <p className={styles.until}>Next try: {clock(step.until)}</p>
    ) : null;
  if (way.do === "ask")
    return (
      <a className={look} data-sx-feature="settings_app_ask_us" href={ASK_US}>
        {way.action}
      </a>
    );
  if (way.do === "open" && way.url)
    return (
      <>
        <a
          className={look}
          data-sx-feature="settings_whatsapp_fix"
          href={way.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onLeave}
        >
          {way.action}
        </a>
        <button
          type="button"
          className={styles.again}
          data-sx-feature="settings_whatsapp_step_again"
          aria-busy={busy || undefined}
          disabled={busy}
          onClick={onAgain}
        >
          Check again
        </button>
      </>
    );
  return (
    <button
      type="button"
      className={look}
      data-sx-feature="settings_whatsapp_step_again"
      aria-busy={busy || undefined}
      disabled={busy}
      onClick={way.do === "connect" ? onConnect : onAgain}
    >
      {way.action}
    </button>
  );
}

/** The first message, to and from oneself. */
function Hello({
  number,
  filled,
  onOpen,
}: {
  number: SetupNumber;
  filled: boolean;
  onOpen: () => void;
}) {
  const hello = number.hello;
  if (!hello) return null;
  const works = hello.state === "delivered";
  const under =
    hello.state === "none"
      ? number.onApp
        ? "Your WhatsApp opens with a message to press send on. Use a phone with another number."
        : "Your WhatsApp opens with a message ready. Press send, and the answer comes back."
      : hello.words;
  return (
    <section className={styles.hello} aria-label="Try it">
      {hello.link && !works ? (
        <a
          className={filled ? shared.primary : shared.secondary}
          data-sx-feature="settings_whatsapp_hello"
          href={hello.link}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onOpen}
        >
          {hello.state === "none" ? "Say hi from my WhatsApp" : "Say hi again"}
        </a>
      ) : null}
      <p role="status" data-state={hello.state}>
        {works ? (
          <Check size={18} strokeWidth={2.5} aria-hidden="true" />
        ) : hello.state === "failed" ? (
          <TriangleAlert size={18} aria-hidden="true" />
        ) : null}
        {under}
      </p>
      {works ? (
        <Link
          className={shared.primary}
          data-sx-feature="settings_whatsapp_open_chats"
          href="/chats"
        >
          Open Chats
        </Link>
      ) : null}
    </section>
  );
}

function lineOf(number: SetupNumber): string {
  if (!number.steps.length) return "Connected";
  const stuck = number.steps.filter((step) => step.state === "stuck");
  if (stuck.length)
    return number.ready
      ? "Connected. One thing is left."
      : stuck.every((step) => step.way?.do === "wait")
        ? "Almost there. WhatsApp asks to wait."
        : "Almost there. One thing needs you.";
  if (typeof number.nextIn === "number")
    return "Setting it up. If you leave, it goes on by itself.";
  return "Connected";
}

function OneNumber({
  number,
  first,
  setup,
  onConnect,
  onHello,
}: {
  number: SetupNumber;
  /** The page's one filled button is in this number. */
  first: boolean;
  setup: ReturnType<typeof useSetup>;
  onConnect: () => void;
  onHello: () => void;
}) {
  const needs = number.ready
    ? undefined
    : number.steps.find((step) => step.state === "stuck");
  const wrong = number.steps.some((step) => step.state === "stuck");
  const working = typeof number.nextIn === "number" && !wrong;
  return (
    <section className={styles.number} aria-label={number.displayNumber}>
      <header className={styles.head}>
        <h2>{number.displayNumber}</h2>
        {number.verifiedName ? <p>{number.verifiedName}</p> : null}
        <p
          role="status"
          data-tone={wrong ? "warn" : working ? undefined : "good"}
        >
          {lineOf(number)}
        </p>
      </header>
      <Hello number={number} filled={first && !needs} onOpen={onHello} />
      {number.steps.length ? (
        <PhoneRows name="Setting it up">
          {number.steps.map((step) => {
            const way = step.state === "stuck" ? step.way : null;
            return (
              <PhoneFold
                key={step.key}
                compact
                face={<Face state={step.state} />}
                title={way ? way.title : step.title}
                sub={way ? undefined : step.words || undefined}
                control={null}
                open={Boolean(way)}
              >
                {way ? (
                  <div className={`${shared.why} ${styles.way}`}>
                    <p>
                      {way.why} {way.fix}
                    </p>
                    {step.said && step.said !== way.fix ? (
                      <p>Meta says: {step.said}</p>
                    ) : null}
                    <WayOn
                      step={step}
                      way={way}
                      busy={setup.busy === `${number.id}:${step.key}`}
                      filled={first && step === needs}
                      onAgain={() =>
                        void setup.step(number.id, { again: step.key })
                      }
                      onPin={(pin) => void setup.step(number.id, { pin })}
                      onLeave={() => setup.leaving(number.id, step.key)}
                      onConnect={onConnect}
                    />
                  </div>
                ) : null}
              </PhoneFold>
            );
          })}
        </PhoneRows>
      ) : null}
    </section>
  );
}

function Progress({
  setup,
  numbers,
  onConnect,
  onAnother,
}: {
  setup: ReturnType<typeof useSetup>;
  numbers: SetupNumber[];
  onConnect: (onApp: boolean) => void;
  onAnother: () => void;
}) {
  const { read } = setup;
  const [asked, setAsked] = useState(0);
  // Said hi: watch for it to come in and for the answer to land.
  const waits = numbers.some(
    ({ hello }) =>
      hello?.state === "answering" ||
      hello?.state === "sent" ||
      (asked > 0 && hello?.state === "none"),
  );
  useEffect(() => {
    if (!waits) return;
    const began = Date.now();
    const timer = window.setInterval(() => {
      if (Date.now() - began > HELLO_FOR_MS) window.clearInterval(timer);
      else if (document.visibilityState === "visible") void read();
    }, HELLO_MS);
    return () => window.clearInterval(timer);
  }, [waits, asked, read]);
  const ready = numbers.some((one) => one.ready);
  const tried = numbers.some((one) => one.hello?.state === "delivered");
  const met = numbers.some(
    (one) =>
      one.ready && (!one.steps.length || one.hello?.state === "delivered"),
  );
  return (
    <>
      {numbers.map((number, index) => (
        <OneNumber
          key={number.id}
          number={number}
          first={index === 0 && !met}
          setup={setup}
          onConnect={() => onConnect(number.onApp)}
          onHello={() => setAsked((count) => count + 1)}
        />
      ))}
      {ready ? (
        <PhoneRows name="Go on">
          {tried ? null : (
            <PhoneLink
              icon={MessagesSquare}
              tone="leads"
              title="Open Chats"
              href="/chats"
              feature="settings_whatsapp_open_chats"
            />
          )}
          <PhoneLink
            icon={Sparkles}
            tone="company"
            title="AI replies"
            sub="Choose how much the AI may do."
            href="/settings/ai-replies"
          />
          <PhoneAction
            icon={Plus}
            title="Connect another number"
            feature="settings_whatsapp_another"
            onTap={onAnother}
          />
        </PhoneRows>
      ) : null}
    </>
  );
}

/* ---------- The page ---------- */

export function WhatsAppConnect() {
  const setup = useSetup();
  const [trip, setTrip] = useTrip();
  const [onApp, setOnApp] = useState(true);
  const [adding, setAdding] = useState(false);
  const [going, setGoing] = useState(false);
  const [broke, setBroke] = useState<string | null>(null);
  const { read } = setup;

  // Inside the phone app Meta opens in the phone's own browser.
  const heard = (outcome: ConnectOutcome) => {
    setGoing(false);
    if (outcome.message) setBroke(outcome.message);
    else {
      setAdding(false);
      setTrip(readTrip(tripSearch(outcome.result)));
      void read();
    }
  };
  useAppConnect("whatsapp", heard);
  useEffect(() => {
    const another = new URLSearchParams(window.location.search).has("another");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the address is only here in the browser
    if (another) setAdding(true);
  }, []);
  // Back with the browser's own Back: the button works again.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === "visible") setGoing(false);
    };
    window.addEventListener("pageshow", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("pageshow", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, []);

  const go = (keepsApp: boolean) => {
    setGoing(true);
    setBroke(null);
    const start = startUrl(keepsApp);
    if (inPhoneApp())
      void startConnect("whatsapp", start).then(
        (outcome) => outcome && heard(outcome),
      );
    else goToProvider(start);
  };

  if (setup.refused)
    return (
      <Empty
        icon={Lock}
        title="Owners and admins connect apps"
        text="Ask an owner or admin of your organisation to connect it."
      />
    );
  if (!setup.setup)
    return setup.failed ? (
      <div className={shared.failed} role="alert">
        <p>{setup.failed}</p>
        <button
          type="button"
          className={shared.secondary}
          data-sx-feature="settings_app_try_again"
          onClick={() => void read()}
        >
          Try again
        </button>
      </div>
    ) : (
      <div className={shared.screen} aria-busy="true">
        <div className={shared.heroGhost} aria-hidden="true" />
        <PhoneRowsGhost rows={[2, 3]} label="Loading" />
      </div>
    );
  const { numbers, refusals, others } = setup.setup;
  const stop = stopOf(trip, [...refusals, ...others]);
  const starting = adding || !numbers.length || Boolean(stop);
  return (
    <div className={`${shared.screen} ${styles.page}`}>
      {broke || setup.failed ? (
        <p className={styles.broke} role="alert">
          {broke ?? setup.failed}
        </p>
      ) : null}
      {starting ? (
        <Start
          setup={setup.setup}
          stop={stop}
          onApp={onApp}
          going={going}
          onPick={setOnApp}
          onGo={() => go(onApp)}
          onBack={
            numbers.length
              ? () => {
                  setTrip(null);
                  setAdding(false);
                }
              : undefined
          }
        />
      ) : (
        <Progress
          setup={setup}
          numbers={numbers}
          onAnother={() => setAdding(true)}
          onConnect={(keepsApp) => {
            setOnApp(keepsApp);
            if (setup.setup?.open) go(keepsApp);
            else setAdding(true);
          }}
        />
      )}
    </div>
  );
}
