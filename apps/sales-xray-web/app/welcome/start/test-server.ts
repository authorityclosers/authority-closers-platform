/**
 * Tests and pictures only: a new company's way (/v1/lead-desk/company-start),
 * its test leads (/v1/lead-desk/tests) and this person's companies
 * (/v1/me/companies) in memory, with the server's own shapes and rules. The
 * pages it "reads" are written here: made-up companies, nothing leaves the
 * machine.
 */
type Words = Record<string, unknown>;
export type Answer = { status: number; body: unknown };

const ORDER = [
  "name",
  "about",
  "offers",
  "address",
  "phone",
  "email",
  "hours",
  "links",
];
type Kept = { value: string; from: "website" | "you"; kept: boolean };

/** What the made-up website says on its first page, and on its contact page. */
export const PAGE: Record<string, string> = {
  name: "Neelmoti Homes",
  about: "Ready flats and row houses in Baner and Wakad, sold by the builder.",
  offers: "2 BHK flats, Row houses, Resale",
  phone: "+91 98765 00001",
};
export const CONTACT: Record<string, string> = {
  address: "4 Baner Road, Pune 411045",
  email: "hello@neelmoti.example",
  hours: "Mon to Sat, 10 am to 7 pm",
};
const QUESTIONS = [
  { id: "q023", text: "Who buys from you most often, and why?" },
  { id: "q047", text: "What do people ask before they pay?" },
  { id: "q004", text: "What do you do that others in your trade do not?" },
];

const DAY = 864e5;

export class StartServer {
  step: string | null;
  host: string | null = null;
  reached: boolean | null = null;
  guessed = false;
  more = false;
  on = false;
  facts: Record<string, Kept> = {};
  settled = new Set<string>();
  answered = 0;
  readonly site: "there" | "guessed" | "none" | "down";

  constructor(
    step: "found" | "brain" | "leads" | "done" | null = "found",
    /** What looking gives: a page, a page we only guessed, or none. */
    site: "there" | "guessed" | "none" | "down" = "there",
  ) {
    this.site = site;
    this.step = step;
    if (step && step !== "found") {
      this.read("neelmoti.example", { ...PAGE, ...CONTACT });
      this.on = true;
    }
  }

  private read(host: string, said: Record<string, string>) {
    for (const [id, value] of Object.entries(said))
      this.facts[id] ??= { value, from: "website", kept: true };
    this.host = host;
    this.reached = true;
  }

  view() {
    const open = QUESTIONS.filter(({ id }) => !this.settled.has(id));
    return {
      step: this.step,
      host: this.host,
      reached: this.reached,
      guessed: this.guessed,
      more: this.more,
      facts: ORDER.filter((id) => this.facts[id]).map((id) => ({
        id,
        value: this.facts[id].value,
        source: this.facts[id].from,
        kept: this.facts[id].kept,
      })),
      questions:
        this.on && ["brain", "leads"].includes(this.step ?? "") ? open : [],
      knows: this.on
        ? Object.values(this.facts).filter((fact) => fact.kept).length +
          this.answered
        : 0,
      brain_on: this.on,
    };
  }

  handle(method: string, path: string, body: Words = {}): Answer {
    const no = (detail: string, status = 422) => ({ status, body: { detail } });
    if (method === "POST" && path === "/find") {
      if (this.site === "down") return no("Try again in a moment.", 503);
      const asked = typeof body.address === "string" ? body.address : null;
      const host = asked?.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      if (this.site === "none") {
        this.host = host ?? null;
        this.reached = false;
      } else {
        this.guessed = this.site === "guessed" && !asked;
        this.read(host ?? "neelmoti.example", PAGE);
        this.more = true;
      }
    } else if (method === "POST" && path === "/find/more") {
      if (this.host) this.read(this.host, CONTACT);
      this.more = false;
    } else if (method === "POST" && path === "/ours") this.guessed = false;
    else if (method === "POST" && path === "/not-ours") {
      for (const [id, fact] of Object.entries(this.facts))
        if (fact.from === "website") delete this.facts[id];
      Object.assign(this, { host: null, reached: false, guessed: false });
    } else if (method === "PUT" && path.startsWith("/facts/")) {
      const id = path.slice("/facts/".length);
      if (!ORDER.includes(id)) return no("This is not asked here.");
      const { value, kept } = body as { value?: string; kept?: boolean };
      if (value === "") delete this.facts[id];
      else if (value !== undefined)
        this.facts[id] = { value: value.trim(), from: "you", kept: true };
      if (kept !== undefined && this.facts[id]) this.facts[id].kept = kept;
    } else if (method === "POST" && path === "/keep") {
      this.on = true;
      this.step = "brain";
    } else if (method === "POST" && path === "/step")
      this.step = String(body.step);
    else if (method !== "GET" || path !== "") return no("Not found", 404);
    return { status: 200, body: this.view() };
  }

  /** The brain's own routes for the questions asked here. */
  brain(method: string, path: string): Answer | null {
    const [, kind, id] = /^\/(answers|skips)\/(q\d+)$/.exec(path) ?? [];
    if (method !== "PUT" || !id) return null;
    this.settled.add(id);
    if (kind === "answers") this.answered += 1;
    return { status: 200, body: {} };
  }
}

export type Company = {
  id: string;
  name: string;
  role: string;
  test: boolean;
};

export class CompaniesServer {
  closed: (Company & { closed_at: string; until: string; via: string })[] = [];
  leads: {
    id: string;
    name: string;
    stage: string;
    created_at: string;
    /** How it came in, when nobody made it up here: it may be a real person. */
    from?: string;
  }[] = [];
  cleared: typeof this.leads = [];
  fresh = true;
  renews = false;
  others: string[] = [];
  /** Companies with anything real in them, or marked a test only later. */
  real: string[] = [];
  counts = { people: 6, leads: 383, recordings: 214, connections: 3 };

  companies: Company[];
  /** The company that is open. */
  here: string;

  constructor(companies: Company[], here: string) {
    this.companies = companies;
    this.here = here;
  }

  /** Only one made as a test, with nothing real in it, goes without its name. */
  private sweeps = ({ id, role, test }: Company) =>
    test && role === "owner" && !this.real.includes(id);

  private view() {
    return {
      companies: this.companies.map((each) => ({
        ...each,
        clears: this.sweeps(each),
        people:
          each.id === this.here && each.test
            ? this.leads.filter(({ from }) => from).length
            : 0,
      })),
      closed: this.closed.map(({ id, name, test, closed_at, until, via }) => ({
        id,
        name,
        test,
        closed_at,
        until,
        by: "Asha Rao",
        via,
      })),
    };
  }

  private away(id: string, via: string) {
    const at = this.companies.findIndex((each) => each.id === id);
    const [gone] = this.companies.splice(at, 1);
    const until = new Date(Date.now() + 30 * DAY).toISOString();
    this.closed.unshift({
      ...gone,
      via,
      closed_at: new Date().toISOString(),
      until,
    });
    return until;
  }

  /** /v1/me/companies… */
  handle(method: string, path: string, body: Words = {}): Answer {
    const no = (code: string, message: string, status = 403) => ({
      status,
      body: { detail: { code, message } },
    });
    if (path === "" && method === "GET")
      return { status: 200, body: this.view() };
    if (path === "/clear-tests") {
      for (const each of [...this.companies])
        if (this.sweeps(each)) this.away(each.id, "tests");
      return { status: 200, body: this.view() };
    }
    const [, id, act] =
      /^\/([^/]+)\/(closing|close|return|test)$/.exec(path) ?? [];
    const open = this.companies.find((each) => each.id === id);
    if (act === "return") {
      const at = this.closed.findIndex((each) => each.id === id);
      const [{ name, role, test }] = this.closed.splice(at, 1);
      this.companies.push({ id, name, role, test });
      return { status: 200, body: this.view() };
    }
    if (!open || open.role !== "owner")
      return no("owner_only", "Only an owner can do this.");
    if (act === "test") {
      open.test = body.test === true;
      if (open.test) this.real.push(open.id);
      if (body.people_real) this.leads = this.leads.filter(({ from }) => !from);
      return { status: 200, body: this.view() };
    }
    if (act === "closing")
      return {
        status: 200,
        body: {
          id,
          name: open.name,
          test: open.test,
          ...this.counts,
          paid_seats: this.renews ? 5 : 0,
          plan_renews: this.renews,
          other_owners: this.others,
          days_back: 30,
          fresh_sign_in: this.fresh,
          fresh_minutes: 10,
        },
      };
    if (!this.fresh)
      return no("fresh_sign_in", "For your safety, sign in again.");
    if (String(body.confirm).trim().toLowerCase() !== open.name.toLowerCase())
      return no("confirm", "Type the organisation's name.", 422);
    const until = this.away(id, "delete");
    return { status: 200, body: { until, ...this.view() } };
  }

  /** /v1/lead-desk/tests… */
  tests(method: string, path: string, body: Words = {}): Answer {
    if (path === "/leads" && method === "POST")
      for (const name of ["Ravi Sample", "Meena Sample", "Farhan Sample"])
        this.leads.push({
          id: `00000000-0000-4000-8000-0000000007${this.leads.length + 10}`,
          name,
          stage: "New",
          created_at: new Date().toISOString(),
        });
    const others = () => this.leads.filter(({ from }) => from);
    if (path === "/clear") {
      if (body.others !== undefined && body.others !== others().length)
        return { status: 409, body: { detail: "The list changed." } };
      const stays = body.others === undefined ? others() : [];
      this.cleared.push(...this.leads.filter((each) => !stays.includes(each)));
      this.leads = stays;
    }
    if (path === "/back") {
      this.leads.push(...this.cleared);
      this.cleared = [];
    }
    if (path.startsWith("/leads/"))
      return { status: 200, body: { test: body.test === true } };
    return {
      status: 200,
      body: {
        company_is_test:
          this.companies.find((each) => each.id === this.here)?.test ?? false,
        total: this.leads.length,
        others: others().length,
        kinds: [...new Set(others().map(({ from }) => from!))].map((label) => ({
          source: label,
          label,
          count: others().filter(({ from }) => from === label).length,
        })),
        leads: this.leads.slice(0, 50),
        cleared: this.cleared.length,
      },
    };
  }
}
