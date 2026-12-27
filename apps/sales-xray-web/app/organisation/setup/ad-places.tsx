"use client";

/**
 * Where your stages go (26 Dec 2026): each ad platform on one line with what it
 * heard last and whether it took it. A tap opens one: on or off, where it goes,
 * what each stage is called there, a fault with its repair, and a test.
 */
import { Check, RotateCw } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { AppLogo } from "../../leads/app-card";
import { useAppConnect, type ConnectProvider } from "../../leads/app-connect";
import {
  call,
  confirmMatches,
  qualityLine,
  readAds,
  readQuality,
  retryEvent,
  saveDestination,
  type AdsView,
  type ProviderView,
  type Quality,
} from "../../leads/journey/journey-client";
import { StageGlyph } from "../../leads/journey/stage-glyph";
import { ago, LeadsError } from "../../leads/leads-client";
import { sayMetaNotConnected } from "../../leads/meta-connect-words";
import { notify } from "../../notice-center";
import {
  Door,
  Family,
  Fault,
  Go,
  Part,
  Pick,
  Say,
  Soft,
  Toggle,
  steps,
} from "../../settings/family";
import { Picker } from "../../ui/picker";
import { Sheet } from "../../ui/sheet";
import { everyWhileSeen } from "../../ui/while-seen";
import {
  RECEIVES,
  SETUP_ELSEWHERE,
  eventTone,
  eventWords,
  heard,
  isLearning,
  isSending,
  lastRefused,
  nameList,
  placeLine,
  placeState,
  repairWords,
  sentTo,
  weekLine,
  type PlaceState,
} from "./ad-places-model";
import styles from "./ad-places.module.css";

type Place = { id: string; name: string };
type Places = { adAccounts: Place[]; datasets: Place[] };

// In the phone app a Connect opens in the phone's own browser.
const APP_CONNECT: Record<string, ConnectProvider> = {
  meta: "meta",
  google_ads: "google",
};
const RETURNS: Record<string, string> = {
  linkedin: "LinkedIn",
  tiktok: "TikTok",
  microsoft: "Microsoft Ads",
};
const TONES: Record<PlaceState, "good" | "action" | "problem" | undefined> = {
  on: "good",
  check: "action",
  choose: "action",
  fault: "problem",
  off: undefined,
  connect: undefined,
};

const failed = (reason: unknown, title: string) =>
  notify({
    id: "journey-ads-error",
    tone: "error",
    title,
    message:
      reason instanceof LeadsError
        ? reason.message
        : "Check your connection and try again.",
  });

/** Back from a platform's Connect: how it went. */
function sayReturn() {
  const params = new URLSearchParams(window.location.search);
  for (const [slug, name] of Object.entries(RETURNS)) {
    const outcome = params.get(slug);
    if (!outcome) continue;
    const done = outcome === "connected";
    notify({
      id: `journey-connect-${slug}`,
      tone: done ? "success" : "error",
      title: done
        ? `${name} is connected`
        : outcome === "cancelled"
          ? `${name} wasn't connected`
          : `${name} didn't finish connecting`,
      message: done
        ? "Now pick where your stages go."
        : "Press Connect to try again.",
      timeout: done ? 5000 : undefined,
    });
  }
}

export function AdPlaces({ version }: { version: number }) {
  const [ads, setAds] = useState<AdsView | null>(null);
  const [lost, setLost] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  // Changes saved here: a read that began before one would bring back what it
  // replaced, so it is dropped.
  const changes = useRef(0);
  const change = (next: AdsView) => {
    changes.current += 1;
    setAds(next);
  };
  const load = useCallback(() => {
    const at = changes.current;
    readAds().then(
      (next) => {
        if (changes.current !== at) return;
        setAds(next);
        setLost(false);
      },
      () => setLost(true),
    );
  }, []);
  useEffect(load, [load, version]);
  useEffect(sayReturn, []);
  // While stages wait to settle (5 minutes), keep the lines moving.
  const settling = !!ads?.settling;
  useEffect(
    () => (settling ? everyWhileSeen(load, 30_000) : undefined),
    [settling, load],
  );

  if (!ads)
    return (
      <Family>
        {lost ? (
          <Fault
            act={
              <Soft feature="ad_places_again" onClick={load}>
                Try again
              </Soft>
            }
          >
            Your ad platforms didn&apos;t load.
          </Fault>
        ) : (
          <div
            role="status"
            aria-busy="true"
            aria-label="Loading your ad platforms"
            className={styles.ghost}
          >
            <i />
            <div>
              {[0, 1, 2].map((row) => (
                <span key={row} />
              ))}
            </div>
          </div>
        )}
      </Family>
    );

  const ready = ads.providers.filter(
    (item) => item.available && item.configured,
  );
  const later = ads.providers.filter(
    (item) => !item.available || !item.configured,
  );
  const states = ready.map((provider) => ({
    provider,
    state: placeState(provider),
  }));
  const wrong = states.find(({ state }) => state === "fault")?.provider;
  const learning = ready.filter(isLearning);
  const asking = states.find(
    ({ provider, state }) => isSending(state) && !isLearning(provider),
  )?.provider;
  const refused = learning.find((provider) => lastRefused(ads, provider));
  const names = nameList(learning.map((provider) => provider.name));
  const many = learning.length > 1;
  // One sentence, the first thing that needs somebody before what is well.
  const [title, sub] = wrong
    ? [`${wrong.name} needs you`, "Your stages wait until it is repaired"]
    : refused
      ? [
          `${refused.name} refused the last stage`,
          "Open it to see which one, and send it again",
        ]
      : learning.length
        ? [
            `${names} ${many ? "learn" : "learns"} from your stages`,
            `${many ? "They look" : "It looks"} for more people like your customers`,
          ]
        : asking
          ? [
              `${asking.name} waits for your yes`,
              "Open it and check the names. Nothing goes there before that.",
            ]
          : [
              "Tell your ads who became a customer",
              "They then look for more people like your customers",
            ];
  const picked = ready.find((provider) => provider.id === open);
  return (
    <Family>
      <Say
        tone={
          wrong || refused || (asking && !learning.length)
            ? "action"
            : undefined
        }
        sub={sub}
      >
        {title}
      </Say>
      <Part>
        {states.map(({ provider, state }) => (
          <Door
            key={provider.id}
            feature="ad_places_open"
            mark={<AppLogo brands={[provider.brand]} size={40} />}
            name={provider.name}
            said={placeLine(provider, ads)}
            tone={
              state === "on" && lastRefused(ads, provider)
                ? "problem"
                : TONES[state]
            }
            onClick={() => setOpen(provider.id)}
          />
        ))}
      </Part>
      {later.length ? (
        <p className={styles.quiet}>
          Not here yet: {nameList(later.map((item) => item.name))}
        </p>
      ) : null}
      <Sheet
        data-sx-feature="ad_places_sheet"
        open={!!picked}
        onClose={() => setOpen(null)}
        title={picked?.name ?? ""}
        lead={
          picked ? <AppLogo brands={[picked.brand]} size={36} /> : undefined
        }
      >
        {picked ? (
          <Platform
            key={picked.id}
            provider={picked}
            ads={ads}
            onChange={change}
            reload={load}
          />
        ) : null}
      </Sheet>
    </Family>
  );
}

/** One platform. Only one green button shows: the next thing it needs. */
function Platform({
  provider,
  ads,
  onChange,
  reload,
}: {
  provider: ProviderView;
  ads: AdsView;
  onChange: (next: AdsView) => void;
  reload: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [quality, setQuality] = useState<Quality | null>(null);
  const { destination } = provider;
  const state = placeState(provider);
  const asksQuality = provider.id === "meta" && !!destination;
  useEffect(() => {
    if (!asksQuality) return;
    let live = true;
    readQuality(provider.id).then(
      (found) => {
        if (live) setQuality(found);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [asksQuality, provider.id]);
  const app = APP_CONNECT[provider.id];
  const connect = useAppConnect(app ?? "meta", (outcome) => {
    if (outcome.result === "connected") reload();
    else sayMetaNotConnected(outcome);
  });
  const run = async (work: () => Promise<AdsView>, title: string) => {
    setBusy(true);
    try {
      onChange(await work());
      return true;
    } catch (reason) {
      failed(reason, title);
      // The page is behind: the next tap goes by what stands now.
      if (reason instanceof LeadsError && reason.status === 409) reload();
      return false;
    } finally {
      setBusy(false);
    }
  };
  const send = (
    to: Place,
    change: { on?: boolean; testCode?: string | null },
    title: string,
  ) =>
    run(
      () =>
        saveDestination(provider.id, {
          destinationId: to.id,
          destinationName: to.name,
          on: provider.on,
          testCode: provider.testCode,
          ...change,
        }),
      title,
    );
  const elsewhere = SETUP_ELSEWHERE[provider.id];
  // A plain link, so the page's own app hand-off can take the tap.
  const connectGo = (words: string) =>
    elsewhere ? (
      <Go feature="ad_places_setup" href={elsewhere}>
        {words}
      </Go>
    ) : provider.connectPath ? (
      <a
        data-sx-feature="ad_places_connect"
        className={steps.go}
        href={provider.connectPath}
        onClick={app ? connect : undefined}
      >
        {words}
      </a>
    ) : null;

  if (state === "connect")
    return (
      <Family className={styles.sheet}>
        <p className={styles.lead}>{provider.learns}</p>
        <p className={styles.quiet}>{provider.reaches}</p>
        {connectGo(`Connect ${provider.name}`)}
      </Family>
    );
  if (elsewhere && !destination)
    return (
      <Family className={styles.sheet}>
        <p className={styles.lead}>{provider.learns}</p>
        {connectGo(`Pick the ${provider.destinationWords}`)}
      </Family>
    );
  if (choosing || !destination)
    return (
      <Family className={styles.sheet}>
        <Chooser
          provider={provider}
          busy={busy}
          onCancel={destination ? () => setChoosing(false) : undefined}
          onPick={async (to) => {
            if (await send(to, { on: true }, "That wasn't saved"))
              setChoosing(false);
          }}
        />
      </Family>
    );

  const events = sentTo(ads, provider.id);
  const last = events[0];
  const fresh = provider.matches.filter(
    (item) => item.state === "new" && item.suggested,
  );
  const repair = repairWords(provider);
  return (
    <Family className={styles.sheet}>
      {provider.waitingOn ? (
        <Fault act={repair ? connectGo(repair) : null}>
          {provider.waitingOn}
        </Fault>
      ) : null}
      <Part>
        <Toggle
          feature="ad_places_on"
          title="Send my stages"
          text={provider.on ? weekLine(provider, ads) : "Switched off"}
          on={provider.on}
          disabled={busy}
          onChange={(on) =>
            on && elsewhere
              ? router.push(elsewhere)
              : void send(
                  destination,
                  { on },
                  on ? "Sending didn't start" : "Sending didn't stop",
                )
          }
        />
        <Row
          small="They go to"
          end={
            elsewhere ? (
              <Small feature="ad_places_setup" href={elsewhere}>
                Change
              </Small>
            ) : (
              <Small
                feature="ad_places_change"
                onClick={() => setChoosing(true)}
              >
                Change
              </Small>
            )
          }
        >
          {destination.name}
        </Row>
        {last ? (
          <Sent event={last} provider={provider} busy={busy} onRetry={run} />
        ) : null}
      </Part>

      <Names
        key={provider.matches.map((item) => item.stageKey).join()}
        provider={provider}
        fresh={fresh.length}
        editing={editing}
        busy={busy}
        quiet={!!repair}
        onEdit={setEditing}
        onConfirm={async (names) => {
          if (
            await run(
              () => confirmMatches(provider.id, ads.version, names),
              "Those names weren't saved",
            )
          )
            setEditing(false);
        }}
      />

      {quality ? (
        <Part>
          <Row small="How well it finds them">
            {qualityLine(provider.name, quality)}
            {quality.score < 6
              ? ". Leads with an email and a phone match best."
              : ""}
          </Row>
        </Part>
      ) : null}

      {provider.naming === "stage" && !elsewhere ? (
        <Test
          key={provider.testCode ?? ""}
          provider={provider}
          busy={busy}
          onSave={(testCode) =>
            void send(destination, { testCode }, "The test wasn't started")
          }
        />
      ) : null}

      {events.length > 1 ? (
        <details className={styles.fold}>
          <summary data-sx-feature="ad_places_lately">
            What went before that
          </summary>
          <div>
            {events.slice(1).map((event) => (
              <Sent
                key={event.id}
                event={event}
                provider={provider}
                busy={busy}
                onRetry={run}
              />
            ))}
          </div>
        </details>
      ) : null}
      <details className={styles.fold}>
        <summary data-sx-feature="ad_places_receives">
          What {provider.name} gets
        </summary>
        <div className={styles.words}>
          <p>{RECEIVES[provider.id]}</p>
          <p>
            Scrambled means it can match its own users, but not read it. Names,
            notes and calls never leave Sales XRay.
          </p>
          <p>
            Only stages you agreed to are sent, 5 minutes after a move. A lead
            that skips ahead also sends the stages it skipped.
          </p>
        </div>
      </details>
    </Family>
  );
}

function Row({
  small,
  children,
  end,
}: {
  small: string;
  children: ReactNode;
  end?: ReactNode;
}) {
  return (
    <div className={styles.row}>
      <span>
        <small>{small}</small>
        <b>{children}</b>
      </span>
      {end}
    </div>
  );
}

function Small({
  children,
  onClick,
  href,
  disabled,
  label,
  feature,
}: {
  children: ReactNode;
  onClick?: () => void;
  href?: string;
  disabled?: boolean;
  label?: string;
  feature: string;
}) {
  return href ? (
    <a data-sx-feature={feature} className={steps.mini} href={href}>
      {children}
    </a>
  ) : (
    <button
      data-sx-feature={feature}
      type="button"
      className={steps.mini}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** One stage that went: who, when, and whether the platform took it. */
function Sent({
  event,
  provider,
  busy,
  onRetry,
}: {
  event: AdsView["recent"][number];
  provider: ProviderView;
  busy: boolean;
  onRetry: (work: () => Promise<AdsView>, title: string) => Promise<boolean>;
}) {
  const tone = eventTone(event);
  return (
    <div className={styles.row}>
      <span>
        <b>
          {event.stageLabel}, {event.leadName}
        </b>
        <small data-tone={tone}>
          {eventWords(event, provider.name)}, {ago(event.eventTime)}
          {event.test ? ", a test" : ""}
        </small>
      </span>
      {tone === "good" ? (
        <Check className={styles.took} aria-hidden="true" />
      ) : tone === "problem" ? (
        <Small
          feature="ad_places_retry"
          label={`Send ${event.leadName}'s stage again`}
          disabled={busy}
          onClick={() =>
            void onRetry(() => retryEvent(event.id), "It didn't go again")
          }
        >
          <RotateCw size={18} aria-hidden="true" />
        </Small>
      ) : null}
    </div>
  );
}

/** What each stage is called there. */
function Names({
  provider,
  fresh,
  editing,
  busy,
  quiet,
  onEdit,
  onConfirm,
}: {
  provider: ProviderView;
  /** Stages it has not agreed to yet. */
  fresh: number;
  editing: boolean;
  busy: boolean;
  /** Another button is the main one now. */
  quiet: boolean;
  onEdit: (editing: boolean) => void;
  onConfirm: (names: Record<string, string | null>) => Promise<void>;
}) {
  // As they stand now, also where the stages changed while they were edited.
  const stand = () =>
    Object.fromEntries(
      provider.matches.map((item) => [item.stageKey, heard(item)]),
    );
  const [names, setNames] = useState<Record<string, string | null>>(stand);
  const set = (key: string, name: string | null) =>
    setNames((all) => ({ ...all, [key]: name }));
  const start = () => {
    setNames(stand());
    onEdit(true);
  };
  const agree = () =>
    void onConfirm(
      Object.fromEntries(
        provider.matches
          .filter((item) => item.state === "new" && item.suggested)
          .map((item) => [item.stageKey, item.suggested]),
      ),
    );
  return (
    <Part
      title={`What ${provider.name} hears`}
      end={
        editing ? (
          <Small feature="ad_places_names_cancel" onClick={() => onEdit(false)}>
            Cancel
          </Small>
        ) : (
          <Small feature="ad_places_names_edit" disabled={busy} onClick={start}>
            Change
          </Small>
        )
      }
      flat
    >
      <ul className={styles.names}>
        {provider.matches.map((item) => {
          const name = editing ? (names[item.stageKey] ?? null) : heard(item);
          const label = `What ${provider.name} hears for ${item.stageLabel}`;
          return (
            <li key={item.stageKey} data-off={name ? undefined : ""}>
              <StageGlyph
                kind={item.kind}
                milestone={item.milestone}
                size={28}
              />
              <span>{item.stageLabel}</span>
              {!editing ? (
                <b>
                  {name ? (item.words ?? name) : "Nothing"}
                  {item.state === "new" && name ? <em>New</em> : null}
                </b>
              ) : provider.options?.length ? (
                <Picker
                  data-sx-feature="ad_places_name_pick"
                  sxKeys={[]}
                  title={label}
                  ariaLabel={label}
                  value={name || null}
                  all={{ label: "Nothing" }}
                  options={provider.options.map((option) => ({
                    key: option.id,
                    label: option.words,
                  }))}
                  onChange={(key) => set(item.stageKey, key)}
                />
              ) : (
                <input
                  data-sx-feature="ad_places_name"
                  aria-label={label}
                  autoComplete="off"
                  maxLength={50}
                  placeholder="Nothing"
                  value={name ?? ""}
                  onChange={(event) =>
                    set(item.stageKey, event.target.value || null)
                  }
                />
              )}
            </li>
          );
        })}
      </ul>
      {editing ? (
        <Go
          feature="ad_places_names_save"
          busy={busy}
          onClick={() => void onConfirm(names)}
        >
          Save names
        </Go>
      ) : fresh && quiet ? (
        <Soft feature="ad_places_agree" disabled={busy} onClick={agree}>
          Looks right
        </Soft>
      ) : fresh ? (
        <Go feature="ad_places_agree" busy={busy} onClick={agree}>
          {fresh === 1 ? "The new one looks right" : "The new ones look right"}
        </Go>
      ) : null}
    </Part>
  );
}

/** Meta's own test page, with its code. */
function Test({
  provider,
  busy,
  onSave,
}: {
  provider: ProviderView;
  busy: boolean;
  onSave: (testCode: string | null) => void;
}) {
  const saved = provider.testCode;
  const [code, setCode] = useState("");
  if (saved)
    return (
      <Part title="Test">
        <Row
          small={`Look in ${provider.name} Events Manager, Test events`}
          end={
            <Small
              feature="ad_places_test_stop"
              disabled={busy}
              onClick={() => onSave(null)}
            >
              Stop
            </Small>
          }
        >
          Test {saved} is on
        </Row>
      </Part>
    );
  return (
    <details className={styles.fold}>
      <summary data-sx-feature="ad_places_test">See a stage arrive</summary>
      <form
        className={styles.words}
        onSubmit={(event) => {
          event.preventDefault();
          if (code && !busy) onSave(code);
        }}
      >
        <p>
          Copy the code from {provider.name} Events Manager, Test events. The
          next stage a lead reaches shows there.
        </p>
        <span className={styles.code}>
          <input
            data-sx-feature="ad_places_test_code"
            aria-label={`${provider.name} test code`}
            autoComplete="off"
            enterKeyHint="done"
            maxLength={32}
            placeholder="TEST12345"
            value={code}
            onChange={(event) => setCode(event.target.value.trim())}
          />
          <button
            data-sx-feature="ad_places_test_start"
            data-sx-kind="submit"
            type="submit"
            className={steps.mini}
            disabled={!code || busy}
          >
            Start test
          </button>
        </span>
      </form>
    </details>
  );
}

/** Where a platform's stages go: its own list, a new one (Meta), or a number. */
function Chooser({
  provider,
  busy,
  onPick,
  onCancel,
}: {
  provider: ProviderView;
  busy: boolean;
  onPick: (place: Place) => Promise<void>;
  onCancel?: () => void;
}) {
  const [found, setFound] = useState<Places | null>(null);
  const [picked, setPicked] = useState<Place | null>(provider.destination);
  const [making, setMaking] = useState(false);
  const [working, setWorking] = useState(false);
  const [typed, setTyped] = useState("");
  const [account, setAccount] = useState("");
  const [name, setName] = useState("Sales XRay lead stages");
  const meta = provider.id === "meta";
  const { id, name: platform, destinationWords } = provider;
  const [lost, setLost] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    const read = meta
      ? call<Places>("/meta/datasets")
      : call<Place[]>(`/journey/ads/${id}/destinations`).then((datasets) => ({
          adAccounts: [],
          datasets,
        }));
    read.then(
      (data) => {
        if (!live) return;
        setFound(data);
        setAccount(data.adAccounts[0]?.id ?? "");
        if (data.datasets.length === 1)
          setPicked((value) => value ?? data.datasets[0]);
        if (meta && !data.datasets.length) setMaking(true);
      },
      () => {
        if (live) setLost(true);
      },
    );
    return () => {
      live = false;
    };
  }, [meta, id, attempt]);
  const create = async () => {
    setWorking(true);
    try {
      const made = await call<Place>("/meta/datasets", {
        method: "POST",
        body: JSON.stringify({ adAccountId: account, name: name.trim() }),
      });
      setFound((value) =>
        value ? { ...value, datasets: [made, ...value.datasets] } : value,
      );
      setPicked(made);
      setMaking(false);
    } catch (reason) {
      failed(reason, "It wasn't made");
    } finally {
      setWorking(false);
    }
  };
  return (
    <div className={styles.choose}>
      <h3>
        Which {platform} {destinationWords}?
      </h3>
      {found ? (
        <div className={steps.picks} data-tight="">
          {found.datasets.map((place) => (
            <Pick
              key={place.id}
              feature="ad_places_pick"
              title={place.name}
              text={place.id}
              on={!making && picked?.id === place.id}
              onPick={() => {
                setPicked(place);
                setMaking(false);
              }}
            />
          ))}
        </div>
      ) : lost ? (
        <Fault
          act={
            <Soft
              feature="ad_places_list_again"
              onClick={() => {
                setLost(false);
                setAttempt((times) => times + 1);
              }}
            >
              Try again
            </Soft>
          }
        >
          {`Your ${platform} ${destinationWords}s didn't load.`}
        </Fault>
      ) : (
        <div className={styles.waiting} role="status" aria-label="Looking" />
      )}
      {found && meta && making ? (
        <Part>
          <label className={styles.line}>
            <small>Name of the new one</small>
            <input
              data-sx-feature="ad_places_new_name"
              autoComplete="off"
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {found.adAccounts.length > 1 ? (
            <div className={styles.line}>
              <small>Ad account</small>
              <Picker
                data-sx-feature="ad_places_account"
                sxKeys={[]}
                title="Ad account"
                ariaLabel="Ad account"
                value={account || null}
                options={found.adAccounts.map((item) => ({
                  key: item.id,
                  label: item.name,
                }))}
                onChange={(key) => setAccount(key ?? "")}
              />
            </div>
          ) : null}
        </Part>
      ) : null}
      {found && meta && !making ? (
        <Soft feature="ad_places_new" onClick={() => setMaking(true)}>
          Make a new one
        </Soft>
      ) : null}
      {found && !found.datasets.length && provider.manualDestination ? (
        <Part>
          <label className={styles.line}>
            <small>{provider.manualDestination}</small>
            <input
              data-sx-feature="ad_places_number"
              aria-label={`${platform} ${destinationWords} id`}
              autoComplete="off"
              maxLength={40}
              value={typed}
              onChange={(event) => {
                const next = event.target.value.trim();
                setTyped(next);
                setPicked(
                  next
                    ? { id: next, name: `${destinationWords} ${next}` }
                    : null,
                );
              }}
            />
          </label>
        </Part>
      ) : found && !found.datasets.length && !meta ? (
        <p className={styles.quiet}>
          {platform} has no {destinationWords} for this account yet.
        </p>
      ) : null}
      {making && found ? (
        <Go
          feature="ad_places_new_make"
          busy={working}
          disabled={!account || !name.trim()}
          onClick={() => void create()}
        >
          Make it
        </Go>
      ) : (
        <Go
          feature="ad_places_start"
          busy={busy}
          disabled={!picked}
          onClick={() => picked && void onPick(picked)}
        >
          Send my stages here
        </Go>
      )}
      {onCancel || (making && found?.datasets.length) ? (
        <button
          data-sx-feature="ad_places_back"
          type="button"
          className={styles.cancel}
          onClick={() =>
            making && found?.datasets.length ? setMaking(false) : onCancel?.()
          }
        >
          Back
        </button>
      ) : null}
    </div>
  );
}
