import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StandInXhr } from "../tests/stand-in-xhr";
import { acquisition, AcquisitionError } from "./acquisition-client";
import { HOLD_ROUTE } from "./release-hold";
import { sendWithProgress } from "./upload-transport";

const path = "/submissions/11111111-1111-4111-8111-111111111111/source";
const address = `/v1/conversation/acquisition${path}`;
const file = new File(["local audio bytes"], "call.wav", { type: "audio/wav" });
const request = (signal?: AbortSignal): RequestInit => ({
  method: "PUT",
  signal,
  headers: {
    "Content-Type": "application/octet-stream",
    "X-Upload-Consent": "accepted",
  },
  body: file,
});
const json = (body: unknown, status = 200, headers?: HeadersInit) =>
  new Response(JSON.stringify(body), { status, headers });
const fetch = vi.fn<typeof globalThis.fetch>();

beforeEach(() => {
  StandInXhr.last = null;
  fetch.mockReset();
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("XMLHttpRequest", StandInXhr);
});
afterEach(() => vi.unstubAllGlobals());

describe("a file on its way", () => {
  it("goes to the same address with the same method, headers and body as fetch sends", async () => {
    fetch.mockResolvedValue(json({ saved: true }, 202));
    await expect(acquisition(path, request(), vi.fn())).resolves.toEqual({
      saved: true,
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]?.[0]).toBe(address);
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      method: "PUT",
      headers: {
        accept: "application/json",
        "Content-Type": "application/octet-stream",
        "X-Upload-Consent": "accepted",
        // What fetch adds for cache: "no-store".
        "Cache-Control": "no-cache",
        Pragma: "no-cache",
      },
      body: file,
    });
  });

  it("says how much has gone as the bytes leave", async () => {
    let answer!: (response: Response) => void;
    fetch.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const sent: (number | null)[] = [];
    const going = acquisition(path, request(), (part) => sent.push(part));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const xhr = StandInXhr.last!;
    xhr.tell(0, 200);
    xhr.tell(50, 200);
    // A browser that can't tell the whole says nothing rather than a guess.
    xhr.tell(60, 0);
    xhr.tell(200, 200);
    expect(sent).toEqual([0, 0.25, 1]);
    answer(json({ saved: true }));
    await going;
    expect(sent).toEqual([0, 0.25, 1]);
  });

  it("keeps the server's reason and reference for a file it refuses", async () => {
    fetch.mockResolvedValue(
      json({ detail: "This file has no sound track." }, 422, {
        "x-request-id": "req-safe-123",
      }),
    );
    const refused = await acquisition(path, request(), vi.fn()).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(AcquisitionError);
    expect(refused).toMatchObject({
      status: 422,
      reason: "source_silent",
      requestId: "req-safe-123",
    });
  });

  it("fails as fetch does when the connection is lost", async () => {
    fetch.mockRejectedValue(new TypeError("network"));
    const lost = await acquisition(path, request(), vi.fn()).catch(
      (error: unknown) => error,
    );
    expect(lost).toBeInstanceOf(TypeError);
    expect(lost).toMatchObject({ message: "Failed to fetch" });
  });

  it("stops the bytes when the person cancels, and never starts once cancelled", async () => {
    fetch.mockReturnValue(new Promise(() => {}));
    const cancel = new AbortController();
    const going = acquisition(path, request(cancel.signal), vi.fn());
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    cancel.abort();
    await expect(going).rejects.toMatchObject({ name: "AbortError" });
    expect(StandInXhr.last?.aborted).toBe(true);

    StandInXhr.last = null;
    await expect(
      acquisition(path, request(cancel.signal), vi.fn()),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(StandInXhr.last).toBeNull();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("refuses an answer that came from another address, as redirect: error does", async () => {
    fetch.mockImplementation(async () => {
      StandInXhr.last!.responseURL = "https://elsewhere.invalid/login";
      return json({ saved: true });
    });
    await expect(acquisition(path, request(), vi.fn())).rejects.toBeInstanceOf(
      TypeError,
    );
  });

  it("reads an answer without a body", async () => {
    fetch.mockResolvedValue(new Response(null, { status: 204 }));
    const answer = await sendWithProgress(address, request(), vi.fn());
    expect(answer.status).toBe(204);
    await expect(answer.text()).resolves.toBe("");
  });

  it("lets the app's own fetch wait out a release and send the file again", async () => {
    const hold = () =>
      new Response("Updating", {
        status: 503,
        headers: { "x-authority-closers-route": HOLD_ROUTE },
      });
    fetch.mockResolvedValueOnce(hold()).mockResolvedValueOnce(json({ ok: 1 }));
    const sent = vi.fn();
    await expect(acquisition(path, request(), sent)).resolves.toEqual({
      ok: 1,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    // The second time it is fetch itself, with everything the first one had.
    expect(fetch.mock.calls[1]?.[1]).toMatchObject({
      method: "PUT",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      body: file,
    });
    // How much has gone is not known again.
    expect(sent.mock.calls.at(-1)).toEqual([null]);
  });

  it("uses fetch where the browser can't say how much has gone", async () => {
    vi.stubGlobal("XMLHttpRequest", undefined);
    fetch.mockResolvedValue(json({ ok: 1 }));
    const sent = vi.fn();
    await expect(acquisition(path, request(), sent)).resolves.toEqual({
      ok: 1,
    });
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      method: "PUT",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      body: file,
    });
    expect(sent).not.toHaveBeenCalled();
  });

  it("leaves every other request to fetch", async () => {
    fetch.mockResolvedValue(json({ ok: 1 }));
    await acquisition(path.replace("/source", "/plan"), { method: "POST" });
    expect(StandInXhr.last).toBeNull();
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      credentials: "same-origin",
      redirect: "error",
    });
  });
});
