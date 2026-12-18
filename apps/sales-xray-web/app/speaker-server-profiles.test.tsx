import { act, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import fixture from "../tests/fixtures/dipak-overview.json";
import { requestSalesXrayLogout } from "./account-navigation";
import { CallMap } from "./call-map";
import type { SalesReport, Transcript } from "./report-contract";
import { SpeakerProfilesContext, useSpeakerProfiles } from "./speaker-profiles";
import { SpeakerServerProfiles } from "./speaker-server-profiles";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const CALL = "4f0c2a77-1b53-4c55-8d11-9f3a2b6e7c10";
const transcript = fixture.transcript as Transcript;
const ids = [...new Set(transcript.segments.map((s) => s.speaker_id!))];
const key = `ac.xray.speakers.v1:${CALL}`;
let root: Root;
let host: HTMLDivElement;
let data: ReturnType<typeof initial>;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
let rejectPut: number | undefined;
let pendingPut: Promise<Response> | undefined;
function initial() {
  return {
    schema: "ac.sales-xray.speaker-map/1",
    submission_id: CALL,
    transcript_revision: transcript.revision as string | null,
    unavailable_reason: null as string | null,
    map_revision: null as string | null,
    report_basis: null,
    user_revision: 1,
    status: "confirmed",
    speakers: ids.map((speaker_id, index) => ({
      speaker_id,
      role: (index ? "prospect" : "you") as string | null,
      role_source: "confirmed",
      display_name: index ? "Fictional Buyer" : "Fictional Seller",
      icon: null as string | null,
    })),
  };
}
function response() {
  return new Response(JSON.stringify(data), {
    headers: { etag: `"call-label-${data.user_revision}"` },
  });
}
function Probe() {
  const { profiles, canSave } = useSpeakerProfiles(CALL);
  return <output data-can-save={canSave}>{JSON.stringify(profiles)}</output>;
}
async function render(scope = "first", enabled = true, source = transcript) {
  await act(async () =>
    root.render(
      <SpeakerServerProfiles
        key={scope}
        callId={CALL}
        transcriptRevision={transcript.revision}
        enabled={enabled}
      >
        <Probe />
        <CallMap
          callId={CALL}
          transcript={source}
          report={fixture.report as SalesReport}
          durationMs={transcript.duration_ms}
          onSeek={() => {}}
          onSelectEvidence={() => {}}
        />
      </SpeakerServerProfiles>,
    ),
  );
}
const button = (text: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === text,
  )!;
const input = () =>
  host.querySelector<HTMLInputElement>('[role="dialog"] input')!;
const puts = () =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT");
async function edit() {
  await act(async () =>
    host
      .querySelectorAll<HTMLButtonElement>(
        '[aria-label="Speakers"] > button',
      )[1]
      .click(),
  );
}
async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
beforeEach(() => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  data = initial();
  rejectPut = undefined;
  pendingPut = undefined;
  fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
    if (init?.method === "PUT") {
      if (rejectPut) return new Response(null, { status: rejectPut });
      if (pendingPut) return pendingPut;
      const body = JSON.parse(init.body as string);
      data = {
        ...data,
        user_revision: data.user_revision + 1,
        status: "confirmed",
        speakers: body.speakers.map((s: Record<string, unknown>) => ({
          ...s,
          role_source: "confirmed",
        })),
      };
    }
    return response();
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it.each(["unavailable", "empty predicted"])(
  "keeps an older call with an %s map quiet and retries when details become ready",
  async (state) => {
    data.status = state === "unavailable" ? "unavailable" : "predicted";
    data.transcript_revision =
      state === "unavailable" ? null : transcript.revision;
    data.unavailable_reason =
      state === "unavailable" ? "transcript_not_ready" : null;
    data.user_revision = 0;
    data.speakers = [];
    await render();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Speaker names not set yet");
    expect(host.querySelector("output")!.dataset.canSave).toBe("false");
    expect(host.querySelector("output")!.textContent).toBe("{}");
    expect(host.querySelector('[aria-label="Speakers"]')).not.toBeNull();
    await edit();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(puts()).toHaveLength(0);
    data = initial();
    await act(async () => button("Reload speaker details").click());
    expect(host.textContent).not.toContain("Speaker names not set yet");
    expect(host.querySelector("output")!.dataset.canSave).toBe("true");
    expect(host.querySelector("output")!.textContent).toContain(
      "Fictional Buyer",
    );
    await edit();
    expect(input().value).toBe("Fictional Buyer");
  },
);

it.each(["submission", "revision", "etag"])(
  "keeps a populated map fenced by its %s binding",
  async (field) => {
    const malformed = { ...data };
    if (field === "submission") malformed.submission_id = "another-call";
    if (field === "revision")
      malformed.transcript_revision = "another-revision";
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(malformed), {
        headers: {
          etag: field === "etag" ? '"call-label-0"' : '"call-label-1"',
        },
      }),
    );
    await render();
    expect(host.querySelector("output")!.textContent).toBe("{}");
    expect(host.querySelector("output")!.dataset.canSave).toBe("false");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  },
);

it.each(['"call-label-1-gzip"', '"call-label-1-zstd"', 'W/"call-label-1"'])(
  "loads a populated map whose ETag the edge proxy rewrote (%s) and saves with the strong tag",
  async (etag) => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(data), { headers: { etag } }),
    );
    await render();
    expect(host.querySelector("output")!.textContent).toContain(
      "Fictional Buyer",
    );
    expect(host.querySelector("output")!.dataset.canSave).toBe("true");
    await edit();
    await type("Proxy Buyer");
    await act(async () => button("Save").click());
    expect(puts()[0][1]!.headers).toMatchObject({
      "If-Match": '"call-label-1"',
    });
  },
);

it("writes once on Save, waits for confirmation and reads the result in a fresh session", async () => {
  await render();
  await edit();
  await type("Updated Buyer");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Carpentry & building"]',
      )!
      .click(),
  );
  expect(puts()).toHaveLength(0);
  let resolve!: (r: Response) => void;
  pendingPut = new Promise((r) => {
    resolve = r;
  });
  await act(async () => button("Save").click());
  expect(button("Saving…").disabled).toBe(true);
  expect(host.querySelector("output")!.textContent).not.toContain(
    "Updated Buyer",
  );
  expect(localStorage.getItem(key)).toBeNull();
  const init = puts()[0][1]!;
  expect(init).toMatchObject({
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: { "If-Match": '"call-label-1"' },
  });
  const body = JSON.parse(init.body as string);
  expect(body.transcript_revision).toBe(transcript.revision);
  expect(body.speakers).toHaveLength(ids.length);
  expect(body.speakers[1]).toMatchObject({
    display_name: "Updated Buyer",
    icon: "carpentry",
  });
  data.user_revision++;
  data.speakers[1].display_name = "Updated Buyer";
  data.speakers[1].icon = "carpentry";
  await act(async () => resolve(response()));
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await render("fresh session");
  expect(host.querySelector("output")!.textContent).toContain("Updated Buyer");
  expect(host.querySelector("output")!.textContent).toContain("carpentry");
  expect(puts()).toHaveLength(1);
  expect(host.textContent).not.toContain("Saved on this device");
});

it("uses legacy choices only as an unsaved prefill, keeps predictions unconfirmed and clears legacy after Save", async () => {
  data.user_revision = 0;
  data.status = "predicted";
  data.speakers.forEach((s) => {
    s.role_source = "predicted";
  });
  localStorage.setItem(
    key,
    JSON.stringify({
      [ids[1]]: { name: "Old local name", role: "prospect", icon: "carpentry" },
    }),
  );
  await render();
  expect(host.querySelector("output")!.textContent).not.toContain(
    "Old local name",
  );
  expect(host.querySelector("output")!.textContent).toContain('"role":null');
  await edit();
  expect(input().value).toBe("Old local name");
  await act(async () => button("Cancel").click());
  expect(puts()).toHaveLength(0);
  expect(localStorage.getItem(key)).not.toBeNull();
  await edit();
  await act(async () => button("Save").click());
  expect(localStorage.getItem(key)).toBeNull();
  expect(host.querySelector("output")!.textContent).toContain("Old local name");
});

it("refreshes a conflicting ETag and retains the draft for an explicit retry", async () => {
  await render();
  await edit();
  await type("My unsaved draft");
  rejectPut = 409;
  data.user_revision = 2;
  data.speakers[1].display_name = "Changed elsewhere";
  await act(async () => button("Save").click());
  expect(input().value).toBe("My unsaved draft");
  expect(host.textContent).toContain("changed elsewhere");
  expect(host.querySelector("output")!.textContent).toContain(
    "Changed elsewhere",
  );
  rejectPut = undefined;
  await act(async () => button("Save").click());
  expect(puts()[1][1]!.headers).toMatchObject({ "If-Match": '"call-label-2"' });
});

it("does not publish failed or malformed acknowledgements", async () => {
  await render();
  await edit();
  await type("Unsaved Buyer");
  rejectPut = 503;
  await act(async () => button("Save").click());
  expect(input().value).toBe("Unsaved Buyer");
  expect(host.querySelector("output")!.textContent).not.toContain(
    "Unsaved Buyer",
  );
  expect(button("Save").disabled).toBe(false);
  rejectPut = undefined;
  pendingPut = Promise.resolve(
    new Response(JSON.stringify({ ...data, transcript_revision: "wrong" }), {
      headers: { etag: '"call-label-1"' },
    }),
  );
  await act(async () => button("Save").click());
  expect(input().value).toBe("Unsaved Buyer");
  expect(host.querySelector("output")!.textContent).not.toContain(
    "Unsaved Buyer",
  );
});

it("ignores a late write after the report/session is discarded and suppresses guest fallback", async () => {
  await render();
  await edit();
  await type("Old session draft");
  let resolve!: (r: Response) => void;
  pendingPut = new Promise((r) => {
    resolve = r;
  });
  await act(async () => button("Save").click());
  const signal = puts()[0][1]!.signal!;
  await render("signed out", false);
  expect(signal.aborted).toBe(true);
  data.speakers[1].display_name = "Old session draft";
  await act(async () => resolve(response()));
  expect(host.querySelector("output")!.textContent).toBe("{}");
  expect(localStorage.getItem(key)).toBeNull();
});

it("removes legacy speaker details only after server-confirmed logout", async () => {
  localStorage.setItem(key, "legacy");
  localStorage.setItem("unrelated", "keep");
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(requestSalesXrayLogout()).rejects.toThrow();
  expect(localStorage.getItem(key)).toBe("legacy");
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await requestSalesXrayLogout();
  expect(localStorage.getItem(key)).toBeNull();
  expect(localStorage.getItem("unrelated")).toBe("keep");
});

it("requires an explicit role for an unresolved third speaker before sending the full list", async () => {
  data.speakers.push({
    speaker_id: "third",
    display_name: "Fictional Third",
    role: null,
    role_source: "predicted",
    icon: null,
  });
  await render("three voices", true, {
    ...transcript,
    segments: [
      ...transcript.segments,
      { ...transcript.segments[0], id: "third-line", speaker_id: "third" },
    ],
  });
  await edit();
  expect(button("Save").disabled).toBe(true);
  expect(puts()).toHaveLength(0);
  const role = [
    ...host.querySelectorAll<HTMLButtonElement>(
      'button[aria-haspopup="listbox"]',
    ),
  ].find((b) => b.textContent?.includes("Role for Fictional Third"))!;
  await act(async () => role.click());
  await act(async () =>
    host
      .querySelector<HTMLElement>('[role="option"][data-key="other"]')!
      .click(),
  );
  expect(role.dataset.value).toBe("other");
  await act(async () => button("Save").click());
  expect(JSON.parse(puts()[0][1]!.body as string).speakers).toHaveLength(3);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

it("shows source-resolved seller and prospect suggestions with one-tap confirmation, never an automatic authority write", async () => {
  data = {
    ...initial(),
    status: "predicted",
    user_revision: 0,
    speakers: initial().speakers.map((row, i) => ({
      ...row,
      role: i ? "prospect" : "salesperson",
      role_source: "predicted",
    })),
  };
  await render();
  expect(
    host.querySelector('[aria-label="Detected speakers"]')?.textContent,
  ).toContain("Fictional Buyer");
  expect(puts()).toHaveLength(0);
  await act(async () => button("Confirm").click());
  expect(puts()).toHaveLength(1);
  expect(host.querySelector('[aria-label="Detected speakers"]')).toBeNull();
  expect(host.querySelector("output")!.textContent).toContain(
    '"role":"prospect"',
  );
});

it("publishes the card's room while it shows, so the report scrolls clear of it", async () => {
  // Flow 2 walk (13 Nov 2026): at the end of a report the card covered "Open
  // full coaching for this call".
  data = {
    ...initial(),
    status: "predicted",
    user_revision: 0,
    speakers: initial().speakers.map((row, i) => ({
      ...row,
      role: i ? "prospect" : "salesperson",
      role_source: "predicted",
    })),
  };
  await render();
  const room = () =>
    document.documentElement.style.getPropertyValue("--sx-speaker-room");
  expect(host.querySelector('[aria-label="Detected speakers"]')).not.toBeNull();
  expect(room()).toMatch(/^\d+px$/);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Not now"]')!.click(),
  );
  expect(room()).toBe("");
});

it("folds the card to its pill after the first screen, and a tap opens it", async () => {
  // Orchestrator (13 Nov 2026, Flow 2 G8): the one-line card sat over the
  // report for the whole read.
  data = {
    ...initial(),
    status: "predicted",
    user_revision: 0,
    speakers: initial().speakers.map((row, i) => ({
      ...row,
      role: i ? "prospect" : "salesperson",
      role_source: "predicted",
    })),
  };
  await render();
  const card = () => host.querySelector('[aria-label="Detected speakers"]');
  const panel = document.createElement("div");
  Object.defineProperty(panel, "clientHeight", { value: 700 });
  Object.defineProperty(panel, "scrollTop", { value: 300, writable: true });
  document.body.append(panel);
  try {
    // Still on the first screen: the card stays.
    await act(async () => panel.dispatchEvent(new Event("scroll")));
    expect(card()?.hasAttribute("data-folded")).toBe(false);
    panel.scrollTop = 720;
    await act(async () => panel.dispatchEvent(new Event("scroll")));
    expect(card()?.hasAttribute("data-folded")).toBe(true);
    const pill = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Check speakers",
    );
    await act(async () => pill!.click());
    expect(card()?.hasAttribute("data-folded")).toBe(false);
    expect(card()?.hasAttribute("data-open")).toBe(true);
  } finally {
    panel.remove();
  }
});

it("lets the detected-speakers card wait without writing anything", async () => {
  data = {
    ...initial(),
    status: "predicted",
    user_revision: 0,
    speakers: initial().speakers.map((row, i) => ({
      ...row,
      role: i ? "prospect" : "salesperson",
      role_source: "predicted",
    })),
  };
  await render();
  expect(host.querySelector('[aria-label="Detected speakers"]')).not.toBeNull();
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Not now"]')!.click(),
  );
  expect(host.querySelector('[aria-label="Detected speakers"]')).toBeNull();
  expect(puts()).toHaveLength(0);
});

it("opens the one-line phone card with Check, without writing anything", async () => {
  data = {
    ...initial(),
    status: "predicted",
    user_revision: 0,
    speakers: initial().speakers.map((row, i) => ({
      ...row,
      role: i ? "prospect" : "salesperson",
      role_source: "predicted",
    })),
  };
  await render();
  const card = () =>
    host.querySelector<HTMLElement>('[aria-label="Detected speakers"]')!;
  // Closed: phones show only the question, Check and Not now (CSS).
  expect(card().hasAttribute("data-open")).toBe(false);
  await act(async () => button("Check").click());
  expect(card().hasAttribute("data-open")).toBe(true);
  expect(card().textContent).toContain("Salesperson");
  expect(puts()).toHaveLength(0);
});

it("names each detected voice with its role and first line, never a raw speaker id", async () => {
  data = {
    ...initial(),
    status: "predicted",
    user_revision: 0,
    speakers: initial().speakers.map((row, i) => ({
      ...row,
      display_name: null as unknown as string,
      role: i ? "prospect" : "salesperson",
      role_source: "predicted",
    })),
  };
  await act(async () =>
    root.render(
      <SpeakerServerProfiles
        callId={CALL}
        transcriptRevision={transcript.revision}
        enabled
        transcript={transcript}
      >
        <Probe />
      </SpeakerServerProfiles>,
    ),
  );
  const card = host.querySelector('[aria-label="Detected speakers"]')!;
  expect(card.textContent).toContain("Did we get the speakers right?");
  expect(card.textContent).toContain("Speaker 1");
  expect(card.textContent).toContain("Speaker 2");
  expect(card.textContent).toContain("Salesperson");
  expect(card.textContent).toContain("Prospect");
  expect(card.textContent).not.toMatch(new RegExp(ids.join("|")));
  expect(card.querySelectorAll("q").length).toBeGreaterThan(0);
});

it("changes roles on the card: a taken role swaps, names are kept, one save", async () => {
  data = {
    ...initial(),
    status: "predicted",
    user_revision: 0,
    speakers: initial().speakers.map((row, i) => ({
      ...row,
      role: i ? "prospect" : "salesperson",
      role_source: "predicted",
    })),
  };
  await render();
  await act(async () => button("Change").click());
  const card = host.querySelector('[aria-label="Detected speakers"]')!;
  const roleButton = (speaker: number, role: string) =>
    [
      ...card.querySelectorAll<HTMLButtonElement>(
        `[aria-label="Role for speaker ${speaker}"] button`,
      ),
    ].find((b) => b.textContent === role)!;
  // Speaker 1 is the prospect after all: speaker 2 takes the seller's role.
  await act(async () => roleButton(1, "Prospect").click());
  expect(roleButton(1, "Prospect").getAttribute("aria-pressed")).toBe("true");
  expect(roleButton(2, "Salesperson").getAttribute("aria-pressed")).toBe(
    "true",
  );
  await act(async () => button("Save").click());
  expect(puts()).toHaveLength(1);
  const sent = JSON.parse(puts()[0][1]!.body as string).speakers as {
    speaker_id: string;
    role: string;
    display_name: string | null;
  }[];
  expect(sent.find((row) => row.speaker_id === ids[0])).toMatchObject({
    role: "prospect",
    display_name: "Fictional Seller",
  });
  expect(sent.find((row) => row.speaker_id === ids[1])).toMatchObject({
    role: "salesperson",
    display_name: "Fictional Buyer",
  });
});

it("opens the card from the report when the guess left a speaker without a role, and Save or Cancel closes it", async () => {
  // Dipak, 18 Dec 2026: the guess covered only one voice, so no card showed
  // and Call Statistics could only say "Mark who is who".
  data = {
    ...initial(),
    status: "predicted",
    user_revision: 0,
    speakers: initial().speakers.map((row, i) => ({
      ...row,
      role: i ? null : "salesperson",
      role_source: "predicted",
    })),
  };
  function Opener() {
    const openSpeakers = useContext(SpeakerProfilesContext)?.openSpeakers;
    return openSpeakers ? (
      <button type="button" onClick={openSpeakers}>
        Mark speakers
      </button>
    ) : null;
  }
  const show = async (scope: string) =>
    act(async () =>
      root.render(
        <SpeakerServerProfiles
          key={scope}
          callId={CALL}
          transcriptRevision={transcript.revision}
          enabled
          transcript={transcript}
        >
          <Opener />
        </SpeakerServerProfiles>,
      ),
    );
  await show("mark");
  const card = () => host.querySelector('[aria-label="Detected speakers"]');
  expect(card()).toBeNull();
  await act(async () => button("Mark speakers").click());
  expect(card()?.textContent).toContain("Who is who on this call?");
  await act(async () => button("Cancel").click());
  expect(card()).toBeNull();
  expect(puts()).toHaveLength(0);
  await act(async () => button("Mark speakers").click());
  const role = (speaker: number, word: string) =>
    [
      ...card()!.querySelectorAll<HTMLButtonElement>(
        `[aria-label="Role for speaker ${speaker}"] button`,
      ),
    ].find((b) => b.textContent === word)!;
  await act(async () => role(2, "Prospect").click());
  await act(async () => button("Save").click());
  expect(puts()).toHaveLength(1);
  expect(card()).toBeNull();
  expect(
    (
      JSON.parse(puts()[0][1]!.body as string).speakers as { role: string }[]
    ).map((row) => row.role),
  ).toEqual(["salesperson", "prospect"]);
});

it("puts a swapped two-person call right with one tap on Salesperson", async () => {
  data = {
    ...initial(),
    status: "confirmed",
    user_revision: 0,
    speakers: initial().speakers.map((row, i) => ({
      ...row,
      role: i ? "prospect" : "salesperson",
      role_source: "confirmed",
    })),
  };
  function Opener() {
    const open = useContext(SpeakerProfilesContext)?.openSpeakers;
    return open ? (
      <button type="button" onClick={open}>
        Speakers
      </button>
    ) : null;
  }
  await act(async () =>
    root.render(
      <SpeakerServerProfiles
        callId={CALL}
        transcriptRevision={transcript.revision}
        enabled
        transcript={transcript}
      >
        <Opener />
      </SpeakerServerProfiles>,
    ),
  );
  await act(async () => button("Speakers").click());
  const pick = (speaker: number, word: string) =>
    act(async () =>
      [
        ...host.querySelectorAll<HTMLButtonElement>(
          `[aria-label="Role for speaker ${speaker}"] button`,
        ),
      ]
        .find((b) => b.textContent === word)!
        .click(),
    );
  const picked = () =>
    [...host.querySelectorAll('[aria-label^="Role for speaker"]')].map(
      (group) => group.querySelector('[aria-pressed="true"]')?.textContent,
    );
  expect(picked()).toEqual(["Salesperson", "Prospect"]);
  await pick(2, "Salesperson");
  expect(picked()).toEqual(["Prospect", "Salesperson"]);
  await pick(1, "You");
  expect(picked()).toEqual(["You", "Prospect"]);
  // You to Salesperson on the same voice leaves the other alone.
  await pick(1, "Salesperson");
  expect(picked()).toEqual(["Salesperson", "Prospect"]);
  await pick(2, "Salesperson");
  await act(async () => button("Save").click());
  expect(
    (
      JSON.parse(puts()[0][1]!.body as string).speakers as { role: string }[]
    ).map((row) => row.role),
  ).toEqual(["prospect", "salesperson"]);
});
