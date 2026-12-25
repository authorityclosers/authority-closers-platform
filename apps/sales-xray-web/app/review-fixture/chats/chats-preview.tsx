"use client";

/**
 * Chats with fictional leads on WhatsApp, Messenger and Instagram, for
 * screenshots on GitHub (wb-ci --visual). The real Chats page draws; its
 * reads are answered here and nothing leaves the browser.
 * `?open=1` opens the first WhatsApp chat (on a phone, full screen);
 * `?state=<name>` shows one state (chat-states.ts), and `?state=all` lists them.
 */

import { useEffect, useState } from "react";

import { ChatsRoute } from "../../chats/chats-page";
import { enqueue } from "../../chats/outbox";
import { WorkspaceAccessContext } from "../../workspace-access";
import {
  answers,
  isState,
  lead,
  ON_THE_LIST,
  openedHash,
  OWNER,
  STATES,
  TENANT,
  type ChatState,
} from "./chat-states";

const SESSION = "00000000-0000-4000-8000-000000000005";
const WHO = `${OWNER}:${TENANT}`;
const KEEP = "sx.chats.out:";

const asked = (name: string) =>
  typeof window === "undefined"
    ? null
    : new URLSearchParams(window.location.search).get(name);
const stateNow = (): ChatState | null => {
  const state = asked("state");
  return isState(state) ? state : null;
};

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** How the made-up server takes a message, by state. */
function take(path: string, state: ChatState | null, words: string) {
  if (state === "sending" || state === "late")
    return new Promise<Response>(() => {});
  if (state === "offline")
    return Promise.reject(new TypeError("Failed to fetch"));
  if (state === "refused")
    return Promise.resolve(
      reply({ detail: "They have been written to enough today." }, 409),
    );
  const chat = answers(Date.now(), path, state) as {
    messages: unknown[];
  } | null;
  return Promise.resolve(
    chat
      ? reply({
          ...chat,
          messages: [
            ...chat.messages,
            {
              id: "sent",
              direction: "out",
              kind: "text",
              text: words,
              status: "sent",
              at: new Date().toISOString(),
              by: "Priya",
            },
          ],
        })
      : reply({ detail: "Sample data only." }, 404),
  );
}

function install() {
  if (typeof window === "undefined") return true;
  const state = stateNow();
  // Every look starts clean: only this page's own made-up messages go.
  for (const key of Object.keys(window.localStorage))
    if (key.startsWith(KEEP) && window.localStorage.getItem(key)?.includes(WHO))
      window.localStorage.removeItem(key);
  if (state === "late") {
    const id = "00000000-0000-4000-8000-0000000000aa";
    window.localStorage.setItem(
      KEEP + id,
      JSON.stringify({
        id,
        who: WHO,
        chat: `whatsapp:${lead(0)}`,
        to: { channel: "whatsapp", leadId: lead(0), accountId: null },
        at: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        kind: "text",
        text: "I'm at the gate",
        state: "waiting",
        tries: 1,
      }),
    );
  }
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const path = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0];
    if (!path.startsWith("/v1/")) return real(input, init);
    if (init?.method === "POST" && /\/whatsapp(\/|$)/.test(path)) {
      const body =
        typeof init.body === "string" ? JSON.parse(init.body) : { text: "" };
      return take(path, state, body.text ?? "Hi Asha, are you still looking?");
    }
    const body = answers(Date.now(), path, state);
    return body === null
      ? reply({ detail: "Sample data only." }, 404)
      : reply(body);
  };
  return true;
}

/** A made-up photo, drawn here. */
const photo = () =>
  new Promise<File | null>((done) => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 420;
    const pen = canvas.getContext("2d");
    if (!pen) return done(null);
    pen.fillStyle = "teal";
    pen.fillRect(0, 0, 640, 420);
    pen.fillStyle = "white";
    pen.fillRect(180, 160, 280, 260);
    canvas.toBlob(
      (blob) =>
        done(blob && new File([blob], "flat.jpg", { type: "image/jpeg" })),
      "image/jpeg",
    );
  });

/** What only a tap brings up. */
async function act(state: ChatState) {
  const press = (feature: string) =>
    document
      .querySelector<HTMLButtonElement>(`[data-sx-feature="${feature}"]`)
      ?.click();
  if (state === "new") press("chats_new_open");
  if (state === "filters") press("chats_filter_sheet_open");
  if (state === "template") press("chats_template_composer_open");
  const to = { channel: "whatsapp", leadId: lead(0), accountId: null } as const;
  if (state === "sending" || state === "refused" || state === "offline")
    enqueue({ to, kind: "text", text: "Yes, Sunday at 11 works." });
  if (state === "sending") {
    const file = await photo();
    if (file)
      enqueue(
        { to, kind: "image", text: "", upload: true, filename: file.name },
        file,
      );
  }
}

function AllStates() {
  return (
    <main>
      <h1>Chats, every state</h1>
      <ul>
        {Object.entries(STATES).map(([name, words]) => (
          <li key={name}>
            <a data-sx-feature="review_chat_state" href={`?state=${name}`}>
              {words}
            </a>
          </li>
        ))}
      </ul>
    </main>
  );
}

export function ChatsPreview() {
  useState(install);
  const [all] = useState(() => asked("state") === "all");
  useEffect(() => {
    const state = stateNow();
    const opens =
      state && !ON_THE_LIST.includes(state)
        ? openedHash(state)
        : asked("open") === "1"
          ? `#chat=whatsapp:${lead(0)}`
          : null;
    if (opens) {
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${window.location.search}${opens}`,
      );
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    }
    if (!state) return;
    const later = window.setTimeout(() => void act(state), 900);
    return () => window.clearTimeout(later);
  }, []);
  if (all) return <AllStates />;
  return (
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        authenticated: true,
        context: { personId: OWNER, sessionId: SESSION, tenantId: TENANT },
        workspaces: [
          {
            tenant_id: TENANT,
            kind: "organisation",
            name: "Fictional Homes",
            role: "owner",
            sales_xray_enabled: true,
          },
        ],
        retry: () => {},
      }}
    >
      <ChatsRoute />
    </WorkspaceAccessContext.Provider>
  );
}
