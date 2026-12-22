/**
 * Sends one file and says how much of it has gone, which fetch can't.
 *
 * XMLHttpRequest reports the bytes as they leave; the request itself is the
 * one fetch would send for the same `request`: same address, method, headers
 * and body, this site's own cookies, nothing kept in the browser's cache, a
 * redirect refused, and the same errors when the connection is lost or the
 * person cancels. The answer comes back as a Response, so whoever sent it
 * reads it exactly as before.
 */

/** 0-1: how much of the file has gone; null when it can't be told. */
export type OnSent = (fraction: number | null) => void;

/** What fetch adds for `cache: "no-store"`. */
const NOT_KEPT = [
  ["Cache-Control", "no-cache"],
  ["Pragma", "no-cache"],
] as const;
/** Answers that carry no body, by definition. */
const EMPTY = new Set([204, 205, 304]);

/** Can this browser say how much of a file has gone? */
export const canTellSent = () => typeof XMLHttpRequest === "function";

const headerList = (headers: HeadersInit | undefined): [string, string][] =>
  headers instanceof Headers || Array.isArray(headers)
    ? ([...headers] as [string, string][])
    : Object.entries(headers ?? {});

function answeredHeaders(raw: string): Headers {
  const headers = new Headers();
  for (const line of raw.split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at > 0) headers.append(line.slice(0, at), line.slice(at + 1).trim());
  }
  return headers;
}

export function sendWithProgress(
  url: string,
  request: RequestInit,
  onSent: OnSent,
): Promise<Response> {
  const { method = "GET", headers, body, signal, cache } = request;
  return new Promise<Response>((resolve, reject) => {
    const cancelled = () =>
      signal?.reason ??
      new DOMException("The request was cancelled.", "AbortError");
    if (signal?.aborted) return reject(cancelled());

    const xhr = new XMLHttpRequest();
    const stop = () => xhr.abort();
    const done = () => signal?.removeEventListener("abort", stop);
    // What fetch says when no answer came, or one it was told to refuse.
    const lost = () => {
      done();
      reject(new TypeError("Failed to fetch"));
    };

    xhr.open(method, url);
    const given = headerList(headers);
    for (const [name, value] of given) xhr.setRequestHeader(name, value);
    if (cache === "no-store")
      for (const [name, value] of NOT_KEPT)
        if (!given.some(([own]) => own.toLowerCase() === name.toLowerCase()))
          xhr.setRequestHeader(name, value);

    const tell = (event: ProgressEvent) => {
      if (event.lengthComputable && event.total > 0)
        onSent(Math.min(1, event.loaded / event.total));
    };
    xhr.upload.addEventListener("loadstart", tell);
    xhr.upload.addEventListener("progress", tell);
    xhr.upload.addEventListener("load", tell);

    xhr.addEventListener("load", () => {
      const asked = new URL(url, window.location.href);
      asked.hash = "";
      if (xhr.responseURL && xhr.responseURL !== asked.href) return lost();
      done();
      try {
        resolve(
          new Response(EMPTY.has(xhr.status) ? null : xhr.responseText, {
            status: xhr.status,
            statusText: xhr.statusText,
            headers: answeredHeaders(xhr.getAllResponseHeaders()),
          }),
        );
      } catch (error) {
        reject(error);
      }
    });
    xhr.addEventListener("error", lost);
    xhr.addEventListener("timeout", lost);
    xhr.addEventListener("abort", () => {
      done();
      reject(cancelled());
    });
    signal?.addEventListener("abort", stop, { once: true });
    xhr.send((body ?? null) as XMLHttpRequestBodyInit | null);
  });
}
