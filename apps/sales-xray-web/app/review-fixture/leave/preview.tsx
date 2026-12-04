"use client";

/** Fictional local visual evidence. All /v1 requests are intercepted by the browser proof. */
import { useEffect, useState } from "react";
import { LeaveControl, MyLeave } from "../../leads/leave-control";
import { readAvailability, type Availability } from "../../leads/leave-client";
import { PageHeader, Panel } from "../../ui/kit";
import styles from "./preview.module.css";

export function LeavePreview() {
  const [people, setPeople] = useState<Availability[]>([]);
  useEffect(() => {
    document.documentElement.dataset.theme =
      new URLSearchParams(window.location.search).get("theme") === "dark"
        ? "dark"
        : "light";
    const control = new AbortController();
    void readAvailability(control.signal)
      .then((value) => setPeople(value.people))
      .catch(() => undefined);
    return () => control.abort();
  }, []);
  return (
    <main className={styles.page}>
      <PageHeader title="Leave and availability" />
      <MyLeave />
      <Panel title="Team members">
        {people.map((person) => (
          <div key={person.person_id} className={styles.person}>
            <strong>{person.name}</strong>
            <LeaveControl
              value={person}
              canEdit
              showLeads
              onChanged={(value) =>
                setPeople((previous) =>
                  previous.map((item) =>
                    item.person_id === value.person_id ? value : item,
                  ),
                )
              }
            />
          </div>
        ))}
      </Panel>
    </main>
  );
}
