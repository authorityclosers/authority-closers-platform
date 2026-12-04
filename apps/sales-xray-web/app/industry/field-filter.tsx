"use client";
import { useState } from "react";
import { Button } from "../ui/kit";
import type { ListMore } from "../leads/leads-client";
import { useCatalog, localDateTime, dateTimeValue } from "./pack-client";
import styles from "./pack-fields.module.css";
export function FieldFilter({
  current,
  onChange,
}: {
  current: ListMore;
  onChange: (next: Partial<ListMore>) => void;
}) {
  const { catalog } = useCatalog();
  const [operation, setOperation] = useState(current.field_op ?? "is_set");
  const [value, setValue] = useState(current.field_value ?? "");
  if (!catalog?.fields.length) return null;
  const definition = catalog.fields.find(
    (f) => f.definition.key === current.field,
  )?.definition;
  const operations = definition?.sensitive
    ? { is_set: "Has a value", is_empty: "No value" }
    : definition?.type === "multi_select" || definition?.type === "tags"
      ? { is_set: "Has a value", is_empty: "No value", contains: "Contains" }
      : ["number", "money_inr", "percent", "date", "datetime"].includes(
            definition?.type ?? "",
          )
        ? {
            is_set: "Has a value",
            is_empty: "No value",
            eq: "Equals",
            gte: "At least",
            lte: "At most",
          }
        : {
            is_set: "Has a value",
            is_empty: "No value",
            eq: "Equals",
            ...(definition?.type === "text" ? { contains: "Contains" } : {}),
          };
  const apply = () =>
    onChange({
      field: current.field,
      field_op: operation,
      field_value: ["is_set", "is_empty"].includes(operation) ? null : value,
    });
  return (
    <fieldset className={styles.group}>
      <legend>Lead field</legend>
      <label className={styles.field}>
        Field
        <select
          value={current.field ?? ""}
          onChange={(e) => {
            setOperation("is_set");
            setValue("");
            onChange({
              field: e.target.value || null,
              field_op: e.target.value ? "is_set" : null,
              field_value: null,
            });
          }}
        >
          <option value="">Any lead</option>
          {catalog.fields.map(({ definition: f }) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
      {definition ? (
        <>
          <label className={styles.field}>
            Match
            <select
              value={operation}
              onChange={(e) => setOperation(e.target.value)}
            >
              {Object.entries(operations).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {!["is_set", "is_empty"].includes(operation) ? (
            <label className={styles.field}>
              Value
              {definition.options.length ? (
                <select
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                >
                  <option value="">Choose a value</option>
                  {definition.options.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              ) : definition.type === "yes_no" ? (
                <select
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                >
                  <option value="">Choose a value</option>
                  <option value="true">Yes</option>
                  <option value="false">No</option>
                </select>
              ) : (
                <input
                  maxLength={2000}
                  type={
                    definition.type === "date"
                      ? "date"
                      : definition.type === "datetime"
                        ? "datetime-local"
                        : "text"
                  }
                  value={
                    definition.type === "datetime"
                      ? localDateTime(value)
                      : value
                  }
                  onChange={(e) =>
                    setValue(
                      definition.type === "datetime"
                        ? (dateTimeValue(e.target.value) ?? "")
                        : e.target.value,
                    )
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      apply();
                    }
                  }}
                />
              )}
            </label>
          ) : null}
          <Button
            disabled={
              !["is_set", "is_empty"].includes(operation) && !value.trim()
            }
            onClick={apply}
          >
            Apply field filter
          </Button>
        </>
      ) : null}
    </fieldset>
  );
}
