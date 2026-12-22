/**
 * An XMLHttpRequest for tests, answered by the test's own `fetch`, so a file
 * sent through it is recorded and answered where every other request is.
 * `tell` says how much of the file has gone, as a browser would.
 */
export class StandInXhr {
  static last: StandInXhr | null = null;

  readonly upload = new EventTarget();
  readonly headers: Record<string, string> = {};
  method = "";
  url = "";
  status = 0;
  statusText = "";
  responseText = "";
  responseURL = "";
  withCredentials = false;
  private answered = new Headers();
  private readonly events = new EventTarget();
  private readonly stopped = new AbortController();

  constructor() {
    StandInXhr.last = this;
  }

  addEventListener(...args: Parameters<EventTarget["addEventListener"]>) {
    this.events.addEventListener(...args);
  }

  removeEventListener(...args: Parameters<EventTarget["removeEventListener"]>) {
    this.events.removeEventListener(...args);
  }

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }

  getAllResponseHeaders() {
    return [...this.answered]
      .map(([name, value]) => `${name}: ${value}\r\n`)
      .join("");
  }

  get aborted() {
    return this.stopped.signal.aborted;
  }

  abort() {
    if (this.aborted) return;
    this.stopped.abort();
    this.events.dispatchEvent(new Event("abort"));
  }

  tell(loaded: number, total: number) {
    this.upload.dispatchEvent(
      Object.assign(new Event("progress"), {
        lengthComputable: total > 0,
        loaded,
        total,
      }),
    );
  }

  send(body: XMLHttpRequestBodyInit | null) {
    void Promise.resolve()
      .then(() =>
        globalThis.fetch(this.url, {
          method: this.method,
          headers: this.headers,
          body,
          signal: this.stopped.signal,
          // As the browser sends it: this site's own cookies, and a redirect
          // followed (whoever asked checks where the answer came from).
          credentials: this.withCredentials ? "include" : "same-origin",
          redirect: "follow",
        }),
      )
      .then(
        async (response) => {
          const text = await response.text();
          if (this.aborted) return;
          this.status = response.status;
          this.statusText = response.statusText;
          this.responseText = text;
          this.responseURL ||= new URL(this.url, window.location.href).href;
          this.answered = response.headers;
          this.events.dispatchEvent(new Event("load"));
        },
        () => {
          if (!this.aborted) this.events.dispatchEvent(new Event("error"));
        },
      );
  }
}
