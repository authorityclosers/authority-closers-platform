"use client";

import { useState } from "react";

import styles from "./company-door.module.css";

const inbox = "admin@authorityclosers.com";
const message =
  "Please verify my identity and delete my Sales XRay account. My former company and login are: ";

export function DeletionHelp({ expanded = false }: { expanded?: boolean }) {
  const [open, setOpen] = useState(expanded);
  return (
    <div className={styles.deleteHelp}>
      {!expanded && (
        <button
          type="button"
          data-sx-feature="company_delete_help"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          Delete account
        </button>
      )}
      {open && (
        <div>
          <p>
            If you can sign in, open Settings, then Delete account. If it isn’t
            there, as on the website, open Sign-in &amp; security first.
          </p>
          <p>
            If you lost access or have no email on your account, write from an
            address you can use. Include your company and login. Never include a
            password. We’ll verify your identity before deletion.
          </p>
          <p>Your company keeps calls on its leads.</p>
          <a
            data-sx-feature="company_delete_request"
            href={`mailto:${inbox}?subject=Delete%20my%20account&body=${encodeURIComponent(message)}`}
          >
            Request deletion by email
          </a>
          <p>{inbox}</p>
        </div>
      )}
    </div>
  );
}
