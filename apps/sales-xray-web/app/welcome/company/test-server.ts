/**
 * Tests and pictures only: /v1/lead-desk/company-profile in memory, with the
 * server's own list of trades and the same rules for what comes next
 * (company_profile/profile.py). Made-up companies, nothing leaves the machine.
 */
import { readFileSync } from "node:fs";

type Words = Record<string, unknown>;
type Stage = { key: string; label: string; milestone: string };
type Branch = {
  id: string;
  label: string;
  sale?: Words;
  stage_words?: Record<string, string>;
  stages_off?: string[];
};
type Trade = {
  id: string;
  tile: string;
  name: string;
  icon: string;
  scene: string;
  search: string[];
  hear: string[];
  stages: Stage[];
  good_call: string;
  sale: Words;
  branches: Branch[];
};

const KIND: Record<string, string> = {
  lead: "new",
  unreachable: "not_connected",
  contacted: "follow_up",
  won: "won",
  lost: "lost",
  other: "follow_up",
};
const MEANS: Record<string, string> = {
  lead: "A new enquiry",
  contacted: "You spoke to them",
  appointment_booked: "A meeting or visit is booked",
  appointment_done: "The meeting or visit happened",
  won: "They bought",
};
const SIDE = ["not_connected", "won", "lost"];

export type Answer = { status: number; body: unknown };

export class CompanyServer {
  answers: Record<string, Words> = {};
  choice: "open" | "used" | "kept" = "open";
  version = 1;
  skips = 0;
  readonly list: { version: number; first: string[]; trades: Trade[] };

  readonly company: string;
  /** A company here already: its own stages, or leads in them. */
  readonly own: "none" | "stages" | "leads";

  constructor(
    file: string,
    company = "Neelmoti Homes",
    own: "none" | "stages" | "leads" = "none",
  ) {
    this.list = JSON.parse(readFileSync(file, "utf8"));
    this.company = company;
    this.own = own;
  }

  get trade() {
    const id = (this.answers.sells?.value as Words | undefined)?.trade;
    return this.list.trades.find((each) => each.id === id);
  }
  get branch() {
    const id = (this.answers.closest?.value as Words | undefined)?.branch;
    return this.trade?.branches.find((each) => each.id === id);
  }
  get sale(): Words {
    const other = this.list.trades.find((each) => each.id === "other")!;
    const asked = (this.trade ?? other).sale;
    return { ...asked, ...this.branch?.sale };
  }
  get steps() {
    return [
      "sells",
      ...(this.trade?.branches.length ? ["closest"] : []),
      "usual_sale",
      ...(this.trade ? ["path"] : []),
    ];
  }
  get next() {
    return (
      this.steps.find((step) =>
        step === "path" ? this.choice === "open" : !this.answers[step],
      ) ?? "ready"
    );
  }

  private stages() {
    const trade = this.trade!;
    const words = this.branch?.stage_words ?? {};
    const off = this.branch?.stages_off ?? [];
    return trade.stages
      .filter((stage) => !off.includes(stage.key))
      .map((stage) => ({
        ...stage,
        label: words[stage.key] ?? stage.label,
        kind: KIND[stage.milestone] ?? "interested",
      }));
  }

  private path() {
    if (!this.trade) return null;
    const change = (this.answers.path?.value ?? {}) as {
      labels?: Record<string, string>;
      removed?: string[];
    };
    const usual = this.stages();
    const removed = change.removed ?? [];
    const stages = usual.filter((stage) => !removed.includes(stage.key));
    const wanted = (this.answers.good_call?.value as Words | undefined)?.key;
    const good =
      stages.find((stage) => stage.key === wanted)?.key ??
      stages.find((stage) => stage.key === this.trade!.good_call)?.key ??
      null;
    const open = stages.filter((stage) => !SIDE.includes(stage.kind));
    const view = (stage: (typeof stages)[number], mine = false) => ({
      key: stage.key,
      label: change.labels?.[stage.key] ?? stage.label,
      usual: stage.label,
      kind: stage.kind,
      meaning: MEANS[stage.milestone] ?? "In talks",
      good_call: stage.key === good,
      can_be_good_call: !["lost", "not_connected"].includes(stage.kind),
      can_remove: !mine && open.length > 1 && !SIDE.includes(stage.kind),
    });
    const own = [
      { key: "fresh", label: "Fresh", milestone: "lead" },
      { key: "called", label: "Called once", milestone: "contacted" },
      { key: "met", label: "Met at office", milestone: "appointment_done" },
      { key: "won", label: "Deal closed", milestone: "won" },
    ].map((stage) => ({
      ...stage,
      kind: KIND[stage.milestone] ?? "interested",
    }));
    return {
      state: this.choice,
      choices:
        this.own === "none"
          ? ["use"]
          : this.own === "leads"
            ? ["keep"]
            : ["keep", "use"],
      why:
        this.own === "none"
          ? null
          : this.own === "leads"
            ? "has_leads"
            : "own_stages",
      version: this.version,
      good_call: good,
      stages: stages.map((stage) => view(stage)),
      removed: usual
        .filter((stage) => removed.includes(stage.key))
        .map(({ key, label }) => ({ key, label })),
      mine:
        this.own === "none"
          ? null
          : own.map((stage) => ({
              ...view(stage, true),
              label: stage.label,
              good_call: stage.key === "met",
            })),
    };
  }

  view() {
    const said = (question: string, keys: string[]) => {
      const answer = this.answers[question];
      if (!answer) return null;
      const value = (answer.value ?? {}) as Words;
      return {
        state: answer.state,
        ...Object.fromEntries(keys.map((key) => [key, value[key] ?? null])),
      };
    };
    const { trade, branch } = this;
    return {
      version: this.list.version,
      company: this.company,
      next: this.next,
      steps: this.steps,
      answers: {
        sells: said("sells", ["trade", "words"]),
        closest: said("closest", ["branch"]),
        usual_sale: said("usual_sale", ["low", "high", "count"]),
      },
      trade: trade
        ? {
            id: trade.id,
            tile: trade.tile,
            name: trade.name,
            icon: trade.icon,
            scene: trade.scene,
            branch: branch ? { id: branch.id, label: branch.label } : null,
          }
        : null,
      sale: { home_uses: null, from_answer: false, ...this.sale },
      after_call: null,
      path: this.path(),
    };
  }

  /** One request; `path` is what follows /company-profile. */
  handle(method: string, path: string, body: Words = {}): Answer {
    const ok = (answer: unknown) => ({ status: 200, body: answer });
    const no = (detail: string, status = 422) => ({
      status,
      body: { detail },
    });
    if (path === "/trades")
      return ok({
        ...this.list,
        trades: this.list.trades.map((trade) => ({
          id: trade.id,
          tile: trade.tile,
          name: trade.name,
          icon: trade.icon,
          scene: trade.scene,
          search: [...trade.search, ...trade.hear],
          branches: trade.branches.map(({ id, label }) => ({ id, label })),
        })),
      });
    if (path === "" && method === "GET") return ok(this.view());
    if (path === "/card" && method === "GET")
      return ok(
        this.skips || this.choice !== "open"
          ? { show: false, kind: null, ask: null, next: null }
          : this.trade
            ? { show: true, kind: "go_on", ask: this.sale.ask, next: this.next }
            : {
                show: true,
                kind: "start",
                ask: "What do you sell?",
                next: "sells",
              },
      );
    if (path === "/card/later") {
      this.skips += 1;
      return ok({ show: false, kind: null, ask: null, next: null });
    }
    const { stages } = body;
    if (
      stages &&
      JSON.stringify(stages) !==
        JSON.stringify(this.path()?.stages.map((stage) => stage.label))
    )
      return no("This was changed on another phone. Look again.", 409);
    if (path === "/use" || path === "/keep") {
      if (!this.trade) return no("Choose what you sell first.");
      if (path === "/use" && body.expected_version !== this.version)
        return no("Your lead stages changed. Look at them again.", 409);
      this.choice = path === "/use" ? "used" : "kept";
      return ok(this.view());
    }
    if (path === "/heard")
      return ok({
        proposals: [
          {
            question: "sells",
            label: "Property",
            from: "flats",
            body: { trade: "property" },
          },
          {
            question: "usual_sale",
            label: "₹65 to 85 lakh",
            from: "65 to 85 lakh",
            body: { low: 6_500_000, high: 8_500_000, count: "once" },
          },
        ],
        unsure: [],
      });
    const question = path.split("/")[2];
    const value = Object.fromEntries(
      Object.entries(body).filter(
        ([key]) => !["later", "source", "asked", "stages"].includes(key),
      ),
    );
    const { later, asked } = body;
    if (
      (asked && asked !== this.sale.ask) ||
      (question === "closest" && value.trade && value.trade !== this.trade?.id)
    )
      return no("This was changed on another phone. Look again.", 409);
    if (question === "closest") delete value.trade;
    if (later) {
      this.answers[question] ??= { state: "later" };
      return ok(this.view());
    }
    if (question === "sells" && value.trade !== this.trade?.id)
      this.answers = {};
    if (
      question === "usual_sale" &&
      Number(value.high ?? value.low) < Number(value.low)
    )
      return no("The second amount is the higher one.");
    this.answers[question] = { state: "typed", value };
    if (question === "sells" || question === "closest") this.choice = "open";
    return ok(this.view());
  }
}
