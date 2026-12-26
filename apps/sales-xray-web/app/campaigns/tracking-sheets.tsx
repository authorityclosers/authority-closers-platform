"use client";

/** The two small sheets of "Is tracking working?": the Pixel, once for every
 *  website, and the code that marks a test as a test at Meta. */
import { ArrowUpRight, Check } from "lucide-react";
import { useEffect, useState } from "react";

import { tick } from "../ui/haptics";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { readPixels, type Tracking } from "./campaigns-client";
import sheet from "./google-sheet.module.css";
import styles from "./tracking.module.css";

/** Meta's Pixel IDs are 15 or 16 digits; as wide as the website's own box. */
export const pixelId = (typed: string) => {
  const digits = typed.replace(/[\s-]/g, "");
  return /^[1-9]\d{12,16}$/.test(digits) ? digits : null;
};

export const testCode = (typed: string) => {
  const code = typed.trim();
  return /^[A-Za-z0-9_-]{4,40}$/.test(code) ? code : null;
};

export function PixelSheet({
  open,
  view,
  busy,
  onClose,
  onSave,
}: {
  open: boolean;
  view: Tracking;
  busy: boolean;
  onClose: () => void;
  onSave: (pixel: string | null) => void;
}) {
  const [found, setFound] = useState<{ id: string; name: string }[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const connected = view.metaConnected;
  useEffect(() => {
    if (!open || !connected) return;
    let here = true;
    readPixels().then(
      (pixels) => {
        if (here) setFound(pixels);
      },
      // Without Meta's list the ID can still be typed.
      () => undefined,
    );
    return () => {
      here = false;
    };
  }, [open, connected]);
  const now = picked ?? view.pixel ?? view.dataset;
  const id = typed ? pixelId(typed) : now;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Which Pixel is yours?"
      wide="center"
      data-sx-feature="tracking_pixel_sheet"
      footer={
        <Button
          variant="primary"
          className={sheet.start}
          disabled={!id || busy}
          data-sx-feature="tracking_pixel_save"
          onClick={() => {
            if (id) onSave(id);
          }}
        >
          {busy ? "Saving…" : "Put it on my website"}
        </Button>
      }
    >
      <div className={sheet.body}>
        {found.length ? (
          <div
            className={sheet.accounts}
            role="radiogroup"
            aria-label="Your Pixels at Meta"
          >
            {found.map((item) => (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={!typed && item.id === now}
                className={sheet.account}
                data-sx-feature="tracking_pixel_pick"
                onClick={() => {
                  tick();
                  setTyped("");
                  setPicked(item.id);
                }}
              >
                <span>
                  <strong>{item.name}</strong>
                  <small>{item.id}</small>
                </span>
                <i aria-hidden="true">
                  <Check size={16} strokeWidth={3} />
                </i>
              </button>
            ))}
          </div>
        ) : null}
        <label className={styles.field}>
          <span>{found.length ? "Or type its ID" : "Pixel ID"}</span>
          <input
            inputMode="numeric"
            autoComplete="off"
            placeholder={found.length ? "" : (view.pixel ?? "15 or 16 digits")}
            value={typed}
            aria-invalid={typed.length > 11 && !pixelId(typed)}
            data-sx-feature="tracking_pixel_type"
            onChange={(event) => setTyped(event.target.value)}
          />
        </label>
        <p className={sheet.fine}>
          Our one line starts it on every page. Browser and server send the same
          lead with the same ID, so Meta counts it once.
        </p>
        {view.pixel ? (
          <button
            type="button"
            className={styles.off}
            disabled={busy}
            data-sx-feature="tracking_pixel_off"
            onClick={() => onSave(null)}
          >
            Take the Pixel off my website
          </button>
        ) : null}
      </div>
    </Sheet>
  );
}

export function CodeSheet({
  open,
  dataset,
  kept,
  busy,
  onClose,
  onSend,
}: {
  open: boolean;
  dataset: string | null;
  kept?: string | null;
  busy: boolean;
  onClose: () => void;
  onSend: (code: string) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const value = typed ?? kept ?? "";
  const code = testCode(value);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Send Meta a test"
      wide="center"
      data-sx-feature="tracking_code_sheet"
      footer={
        <Button
          variant="primary"
          className={sheet.start}
          disabled={!code || busy}
          data-sx-feature="tracking_code_send"
          onClick={() => {
            if (code) onSend(code);
          }}
        >
          {busy ? "Sending…" : "Send the test"}
        </Button>
      }
    >
      <div className={sheet.body}>
        <a
          className={styles.outside}
          href={`https://www.facebook.com/events_manager2/list/dataset/${dataset ?? ""}/test_events`}
          target="_blank"
          rel="noreferrer"
          data-sx-feature="tracking_code_open_meta"
        >
          Open Test events at Meta
          <ArrowUpRight size={18} aria-hidden="true" />
        </a>
        <label className={styles.field}>
          <span>The code Meta shows there</span>
          <input
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="TEST12345"
            value={value}
            data-sx-feature="tracking_code_type"
            onChange={(event) => setTyped(event.target.value)}
          />
        </label>
        <p className={sheet.fine}>
          Keep Meta’s page open: “Sales XRay test” shows up there in a few
          seconds. It carries a made-up person.
        </p>
      </div>
    </Sheet>
  );
}
