import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { enqueue, startOutbox, withdraw } from "../chats/outbox";
import { rememberDial } from "../leads/pending-answer";
import { busyWith, lastTap, watchCalm } from "./calm";

let stop: () => void;
const live = { readyState: "live" };
const ask = { account: null, uploading: false };
const add = (html: string) => {
  document.body.innerHTML = html;
  return document.body.firstElementChild as HTMLElement;
};
beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
  live.readyState = "live";
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [live] })) },
  });
  stop = watchCalm();
});
afterEach(() => stop());

it("is calm on a screen nobody touches", () => {
  add("<button>Call</button><input type='search' value='made up'>");
  expect(busyWith(ask)).toBeNull();
});

it("waits for typed words, wherever they are, and for a field in use", () => {
  const field = add("<input type='text'>") as HTMLInputElement;
  field.focus();
  expect(busyWith(ask)).toBe("typing");
  field.value = "Asha";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.blur();
  expect(busyWith(ask)).toBe("typing");
  field.value = "";
  expect(busyWith(ask)).toBeNull();
  // An unsent message brought back from before.
  add("<textarea></textarea>");
  (document.querySelector("textarea") as HTMLTextAreaElement).value = "Hello";
  expect(busyWith(ask)).toBe("typing");
});

it("waits for an open sheet, a file on its way and a call", () => {
  add("<dialog open></dialog>");
  expect(busyWith(ask)).toBe("sheet");
  add("");
  expect(busyWith({ ...ask, uploading: true })).toBe("sending");
  rememberDial("lead-1");
  expect(busyWith(ask)).toBe("call");
});

it("waits while the microphone is on", async () => {
  await navigator.mediaDevices.getUserMedia({ audio: true });
  expect(busyWith(ask)).toBe("recording");
  live.readyState = "ended";
  expect(busyWith(ask)).toBeNull();
});

it("waits for a photo or voice note that only this page has", () => {
  // In a chat: picked, pasted or recorded, and not sent yet.
  add('<div data-file-waits="">Voice note</div>');
  expect(busyWith(ask)).toBe("typing");
  // The chat shows its file itself, so its field alone holds nothing back.
  const field = add("<input type='file' data-shows-file>") as HTMLInputElement;
  Object.defineProperty(field, "files", { value: [new File(["x"], "a.jpg")] });
  field.dispatchEvent(new Event("change", { bubbles: true }));
  expect(busyWith(ask)).toBeNull();
  // Sent, and on its way.
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
  startOutbox("person-1");
  const id = enqueue(
    {
      to: { channel: "whatsapp", leadId: "lead-1" } as never,
      kind: "image",
      text: "",
      upload: true,
    },
    new File(["x"], "a.jpg", { type: "text/plain" }),
  );
  expect(busyWith(ask)).toBe("sending");
  withdraw(id);
  expect(busyWith(ask)).toBeNull();
  startOutbox(null);
  vi.unstubAllGlobals();
});

it("knows the last tap", () => {
  expect(lastTap()).toBe(-Infinity);
  add("<button>Call</button>").click();
  expect(Date.now() - lastTap()).toBeLessThan(1_000);
});

it("keeps a picked file and a choice not sent yet", () => {
  const file = add("<input type='file'>") as HTMLInputElement;
  Object.defineProperty(file, "files", { value: [new File(["x"], "a.mp3")] });
  file.dispatchEvent(new Event("change", { bubbles: true }));
  // The page keeps the file, also when its field is gone.
  add("");
  expect(busyWith(ask)).toBe("typing");
  window.history.replaceState(null, "", "/another-page");
  expect(busyWith(ask)).toBeNull();
  const form = add("<form><select><option>a</option></select></form>");
  const change = () =>
    form
      .querySelector("select")!
      .dispatchEvent(new Event("change", { bubbles: true }));
  change();
  expect(busyWith(ask)).toBe("typing");
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  expect(busyWith(ask)).toBeNull();
  window.history.replaceState(null, "", "/");
});
