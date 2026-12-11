import {
  ChevronDown,
  ChevronRight,
  Search,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Picker } from "../ui/picker";
import { Sheet } from "../ui/sheet";
import Link from "next/link";
import {
  amount,
  compactDate,
  dateText,
  recent,
  stepHref,
  type Form,
  type Page,
} from "./data";
import type { RoutingPerson } from "../leads/routing-client";
import { FormActions } from "./form-actions";
import { PageBadge } from "./sources";
import styles from "./wizard.module.css";

const groupNames = {
  suggested: "Selected for you",
  other: "Other active forms",
  old: "Old or paused",
} as const;
const groupOrder = ["suggested", "other", "old"] as const;
type Sort = "newest" | "last" | "leads" | "name" | "suggested";

export function matchingForms(
  forms: Form[],
  query: string,
  status: string,
  made: number,
  sort: Sort,
  now = Date.now(),
) {
  const search = query.trim().toLowerCase();
  const after = now - made * 86400000;
  const when = (value: string | null) => (value ? Date.parse(value) : 0);
  return forms
    .filter(
      (form) =>
        (!search ||
          form.name.toLowerCase().includes(search) ||
          form.id.includes(search)) &&
        (status === "all" ||
          (status === "old" ? form.group === "old" : form.status === status)) &&
        (!made || when(form.created_time) >= after),
    )
    .sort((a, b) => {
      if (
        sort === "suggested" &&
        a.group === "suggested" &&
        b.group === "suggested"
      ) {
        const difference = (a.rank ?? Infinity) - (b.rank ?? Infinity);
        if (difference) return difference;
      }
      if (sort === "name") return a.name.localeCompare(b.name);
      if (sort === "last") return when(b.last_lead_at) - when(a.last_lead_at);
      if (sort === "leads") return b.leads_30 - a.leads_30;
      return (
        when(b.created_time) - when(a.created_time) ||
        a.name.localeCompare(b.name)
      );
    });
}

function FormRow({
  form,
  checked,
  toggle,
  actions,
  owner,
}: {
  form: Form;
  checked: boolean;
  toggle: () => void;
  actions: ReactNode;
  owner?: ReactNode;
}) {
  const id = useId();
  const date = dateText(form.created_time, true);
  return (
    <div className={styles.formRow} data-muted={form.group === "old"}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={toggle}
        disabled={form.status !== "ACTIVE"}
        aria-label={`Select ${form.name}`}
      />
      <label className={styles.formName} htmlFor={id}>
        <b>{form.name}</b>
        <small>
          ID …{form.id.slice(-4)}
          {form.status !== "ACTIVE" && ` · ${form.status.toLowerCase()}`}
        </small>
      </label>
      <span className={styles.reason}>
        <span className={styles.reasonText} title={form.reason ?? undefined}>
          {form.reason ?? "Available to select"}
        </span>
        {form.reason && (
          <details className={styles.why}>
            <summary title={form.explanation ?? form.reason}>
              Why?
              <ChevronDown size={12} />
            </summary>
            <span>
              {form.possible_copy_of
                ? `Made ${date ?? "on an unknown date"} · Same name and questions as ${form.possible_copy_of}. Check this form first.`
                : (form.explanation ?? form.reason)}
              {typeof form.confidence === "number" && (
                <small>{Math.round(form.confidence * 100)}% confidence</small>
              )}
            </span>
          </details>
        )}
      </span>
      <span className={styles.made} title={date ?? undefined}>
        <small>Made</small>
        {compactDate(form.created_time) ?? "Date unavailable"}
      </span>
      <span
        className={styles.lastLead}
        title={dateText(form.last_lead_at, true) ?? undefined}
      >
        <small>Last lead</small>
        {form.last_lead_at && <i />}
        {recent(form.last_lead_at)}
      </span>
      <span className={styles.volume}>
        <b>{form.leads_7}</b> this week, <b>{form.leads_30}</b> this month
      </span>
      {owner}
      {actions}
    </div>
  );
}

function Group({
  group,
  rows,
  selected,
  toggle,
  expanded,
  actions,
  owner,
  summary,
  columns,
}: {
  group: Form["group"];
  rows: Form[];
  selected: string[];
  toggle: (ids: string[]) => void;
  expanded: boolean;
  actions: (form: Form) => ReactNode;
  owner: (form: Form) => ReactNode;
  summary: string;
  columns?: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const selectable = rows
    .filter((row) => row.status === "ACTIVE")
    .map((row) => row.id);
  const checked =
    selectable.length > 0 && selectable.every((id) => selected.includes(id));
  const any = selectable.some((id) => selected.includes(id));
  const header = (
    <>
      <input
        type="checkbox"
        aria-label={`Select all ${groupNames[group].toLowerCase()}`}
        checked={checked}
        ref={(node) => {
          if (node) node.indeterminate = any && !checked;
        }}
        disabled={!selectable.length}
        onClick={(event) => event.stopPropagation()}
        onChange={() =>
          toggle(
            checked
              ? selectable
              : selectable.filter((id) => !selected.includes(id)),
          )
        }
      />
      <b>
        {group === "suggested" && <Sparkles size={15} aria-hidden="true" />}
        {groupNames[group]} · {rows.length}
      </b>
      {group === "suggested" && <span>{summary}</span>}
    </>
  );
  const limit = group === "suggested" ? 4 : group === "old" ? 2 : 1;
  const content = (
    <>
      {(all ? rows : rows.slice(0, limit)).map((form) => (
        <FormRow
          key={form.id}
          form={form}
          checked={selected.includes(form.id)}
          toggle={() => toggle([form.id])}
          actions={actions(form)}
          owner={owner(form)}
        />
      ))}
      {!all && rows.length > limit && (
        <button
          className={styles.showMore}
          type="button"
          onClick={() => setAll(true)}
        >
          Show {rows.length - limit} more <ChevronRight size={15} />
        </button>
      )}
    </>
  );
  if (group === "old")
    return (
      <details open={expanded || undefined} className={styles.formGroup}>
        <summary className={styles.groupHead}>
          {header}
          <ChevronDown size={16} className={styles.groupArrow} />
        </summary>
        {content}
      </details>
    );
  return (
    <div className={styles.formGroup}>
      <div className={styles.groupHead} data-group={group}>
        {header}
      </div>
      {columns}
      {content}
    </div>
  );
}

export function FormPicker({
  page,
  forms,
  selected,
  change,
  planLabel,
  people = [],
  byForm = {},
  assign,
}: {
  page: Page;
  forms: Form[];
  selected: string[];
  change: (ids: string[]) => void;
  planLabel?: string;
  people?: RoutingPerson[];
  byForm?: Record<string, string>;
  assign?: (forms: string[], id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [made, setMade] = useState(0);
  const [sort, setSort] = useState<Sort>("newest");
  const [filters, setFilters] = useState(false);
  const rows = matchingForms(forms, query, status, made, sort);
  const toggle = (ids: string[]) => {
    const next = new Set(selected);
    for (const id of ids) {
      if (next.has(id)) next.delete(id);
      else next.add(id);
    }
    change([...next]);
  };
  const suggested = forms.filter((form) => form.group === "suggested");
  const recentAds = suggested.filter((form) => form.ad_leads_30 > 0).length;
  const newForms = suggested.length - recentAds;
  const oldForms = forms.filter((form) => form.group === "old").length;
  const summary = [
    recentAds > 0 && `${amount(recentAds, "form")} with recent ad leads`,
    newForms > 0 && amount(newForms, "new form"),
    oldForms > 0 && `${amount(oldForms, "old or test form")} left out`,
  ]
    .filter(Boolean)
    .join(" · ");
  const owners = people.map((person) => ({
    key: person.person_id,
    label: person.name + (person.on_leave ? " · on leave" : ""),
  }));
  const filterControls = (inline: boolean) => (
    <>
      <Picker
        title="Status"
        label="Status"
        value={status === "all" ? null : status}
        all={{ label: "All" }}
        options={[
          { key: "ACTIVE", label: "Active" },
          { key: "old", label: "Old or paused" },
          { key: "DRAFT", label: "Draft" },
          { key: "ARCHIVED", label: "Archived" },
        ]}
        onChange={(value) => setStatus(value ?? "all")}
        mode={inline ? "inline" : "float"}
      />
      <Picker
        title="Made"
        label="Made"
        value={made ? String(made) : null}
        all={{ label: "Any time" }}
        options={[7, 30, 90].map((days) => ({
          key: String(days),
          label: `Last ${days} days`,
        }))}
        onChange={(value) => setMade(Number(value))}
        mode={inline ? "inline" : "float"}
      />
      <Picker
        title="Sort forms"
        label="Sort"
        value={sort}
        options={[
          { key: "newest", label: "Newest first" },
          ...(forms.some((form) => form.rank)
            ? [{ key: "suggested", label: "Suggested order" }]
            : []),
          { key: "last", label: "Last lead" },
          { key: "leads", label: "Most leads in 30 days" },
          { key: "name", label: "Name A–Z" },
        ]}
        onChange={(value) => setSort((value ?? "newest") as Sort)}
        mode={inline ? "inline" : "float"}
      />
    </>
  );
  const columns = (
    <div className={styles.tableHead}>
      <span>Form</span>
      <span>Why</span>
      <span>Made</span>
      <span>Last lead</span>
      <span>Leads</span>
      {assign && <span>Salesperson</span>}
    </div>
  );
  return (
    <>
      <PageBadge page={page}>
        {planLabel && (
          <>
            <span className={styles.contextPlan}>{planLabel}</span>
            <Link href={stepHref("plan")}>
              Change<span className={styles.srOnly}> leads plan</span>
            </Link>
          </>
        )}
      </PageBadge>
      <h1>Which forms should send leads?</h1>
      <div className={styles.filters}>
        <label className={styles.field}>
          <Search size={16} />
          <input
            type="search"
            aria-label="Search forms"
            placeholder={`Search ${amount(forms.length, "form")}`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <button
          type="button"
          className={styles.mobileFilters}
          aria-expanded={filters}
          onClick={() => setFilters(!filters)}
        >
          <SlidersHorizontal size={16} />
          Filters
        </button>
        <div className={styles.filterOptions}>{filterControls(false)}</div>
      </div>
      <Sheet
        open={filters}
        onClose={() => setFilters(false)}
        title="Filter forms"
      >
        <div className={styles.sheetFilters}>
          {filterControls(true)}
          <button
            type="button"
            className={styles.primary}
            onClick={() => setFilters(false)}
          >
            Show {amount(rows.length, "form")}
          </button>
        </div>
      </Sheet>
      {assign && selected.length > 0 && (
        <div className={styles.planPicker}>
          Give all {amount(selected.length, "selected form")} to
          <Picker
            title="Salesperson for selected forms"
            value={null}
            options={owners}
            disabled={!owners.length}
            placeholder="Pick a salesperson"
            onChange={(id) => {
              if (id) assign(selected, id);
            }}
            mode="float"
          />
        </div>
      )}
      {!forms.length ? (
        <p className={styles.notice}>
          This Page has no forms yet. Create a lead form in Meta and come back
          here.
        </p>
      ) : !rows.length ? (
        <p className={styles.notice}>
          No forms match.{" "}
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setStatus("all");
              setMade(0);
            }}
          >
            Clear filters
          </button>
        </p>
      ) : (
        <section
          className={styles.formTable}
          aria-label="Lead forms"
          data-assignment={!!assign}
        >
          {!rows.some((form) => form.group === "suggested") && columns}
          {groupOrder.map((group) => {
            const matching = rows.filter((form) => form.group === group);
            return (
              matching.length > 0 && (
                <Group
                  key={group}
                  group={group}
                  rows={matching}
                  selected={selected}
                  toggle={toggle}
                  expanded={!!query || status !== "all" || !!made}
                  actions={(form) => <FormActions page={page} form={form} />}
                  summary={summary}
                  columns={group === "suggested" ? columns : undefined}
                  owner={(form) =>
                    assign && (
                      <div className={styles.ownerPicker}>
                        {selected.includes(form.id) ? (
                          <Picker
                            title={`Salesperson for ${form.name}`}
                            ariaLabel={`Salesperson for ${form.name}`}
                            value={byForm[form.id] ?? null}
                            options={owners}
                            all={{ label: "Pick a salesperson" }}
                            disabled={!owners.length}
                            onChange={(id) => assign([form.id], id ?? "")}
                            mode="cell"
                          />
                        ) : (
                          <span>—</span>
                        )}
                      </div>
                    )
                  }
                />
              )
            );
          })}
        </section>
      )}
    </>
  );
}
