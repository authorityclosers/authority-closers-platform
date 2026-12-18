"use client";

/**
 * Settings → Profile: your banner with the one way back on it, your photo and
 * name, one list, then the look and language (owner, 18 Dec 2026, pick 7 of
 * 12). Tap the name or a row to change it right there, with Save where the
 * pencil was. Email is the sign-in, so it has a lock; Google logins are added
 * in Sign-in & security. The user id changes once a month (docs/product/
 * roles-owner-profile-pulse.md, section 3).
 * ProfileCompletionCard is the nudge for Home, shown until the profile is complete.
 */
import {
  AtSign,
  BriefcaseBusiness,
  Camera,
  Check,
  ChevronLeft,
  Lock,
  Mail,
  Pencil,
  Phone,
  Plus,
  UserRound,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type HTMLAttributes,
  type ReactNode,
} from "react";

import {
  AccountProfileRequestError,
  normalizeProfilePhoneInput,
  readAccountProfile,
  updateAccountProfile,
  validE164Phone,
  type AccountProfileRecord,
} from "../account-profile-client";
import { displayName } from "../display-name";
import { SourceMark } from "../leads/source-mark";
import { notify } from "../notice-center";
import { Address } from "../ui/address";
import { SlideText } from "../report-library/call-parts";
import { openSettings } from "../settings-open";
import { PhotoPicker } from "../shell/photo-picker";
import { BannerPicker, ProfileBanner } from "../shell/profile-banner";
import {
  bannerOf,
  type ProfileBannerChoice,
} from "../shell/profile-banner-client";
import {
  invalidateShellProfile,
  PROFILE_UPDATED_EVENT,
  useShellProfile,
} from "../shell/profile-store";
import { Avatar, Button, Meter, Panel } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import {
  DETAIL_MAX,
  missingWords,
  normalizeHandle,
  profileDetails,
  ProfileDetailsError,
  saveProfileDetails,
  type ProfileCompletion,
} from "./profile-details-client";
import { ProfileLook } from "./profile-look";
import styles from "./profile-details.module.css";

type Key = "name" | "handle" | "title" | "team" | "phone";

/** Each row you can change, how its field behaves, and its telemetry names. */
const FIELDS: Record<
  Key,
  { label: string; Icon: LucideIcon; max: number; example: string } & Pick<
    HTMLAttributes<HTMLInputElement>,
    "inputMode" | "autoCapitalize"
  > & { autoComplete: string; edit: string; typed: string }
> = {
  name: {
    label: "Name",
    Icon: UserRound,
    max: 120,
    example: "Your full name",
    edit: "settings_profile_details_edit_name",
    typed: "settings_profile_details_full_name",
    autoComplete: "name",
  },
  handle: {
    label: "User id",
    Icon: AtSign,
    max: 31,
    example: "priya.s",
    edit: "settings_profile_details_edit_user_id",
    typed: "settings_profile_details_for_example_priya_s",
    autoComplete: "off",
    autoCapitalize: "none",
  },
  title: {
    label: "Job title",
    Icon: BriefcaseBusiness,
    max: DETAIL_MAX,
    example: "Sales manager",
    edit: "settings_profile_details_edit_title",
    typed: "settings_profile_details_title",
    autoComplete: "organization-title",
  },
  team: {
    label: "Team",
    Icon: UsersRound,
    max: DETAIL_MAX,
    example: "Inside sales",
    edit: "settings_profile_details_edit_team",
    typed: "settings_profile_details_team",
    autoComplete: "off",
  },
  phone: {
    label: "Phone",
    Icon: Phone,
    max: 24,
    example: "98765 43210",
    edit: "settings_profile_details_edit_phone",
    typed: "settings_profile_details_phone",
    autoComplete: "tel",
    inputMode: "tel",
  },
};
/** The list under the name; the name itself stands under the photo. */
const ORDER: readonly Key[] = ["handle", "title", "team", "phone"];

const HANDLE_RULE =
  "Use 3 to 30 letters, digits, dots, dashes or underscores, starting with a letter or digit.";

const valuesOf = (profile: AccountProfileRecord): Record<Key, string> => {
  const details = profileDetails(profile);
  return {
    name: profile.name?.trim() ?? "",
    handle: details.handle ?? "",
    title: details.title ?? "",
    team: details.team ?? "",
    phone: profile.phone_number_e164 ?? "",
  };
};

/** The shell, the menu and the Home card read the profile again. */
function announce() {
  invalidateShellProfile();
  window.dispatchEvent(new Event(PROFILE_UPDATED_EVENT));
}

function Progress({ completion }: { completion: ProfileCompletion }) {
  return (
    <div className={styles.progress}>
      <Meter
        value={completion.done}
        max={completion.total}
        label={`Profile ${completion.done} of ${completion.total} done`}
      />
      <small>
        Add {missingWords(completion.missing)}, so your team knows who did what.
      </small>
    </div>
  );
}

/** The value as it is sent, or why it can't be. */
function checked(key: Key, draft: string): { value: string; issue?: string } {
  const value = draft.trim();
  if (key === "name" && !value)
    return { value, issue: "Enter your full name." };
  if (key === "handle" && value) {
    const handle = normalizeHandle(value);
    return handle ? { value: handle } : { value, issue: HANDLE_RULE };
  }
  if (key === "phone") {
    const phone = normalizeProfilePhoneInput(
      value,
      value.startsWith("+") ? "OTHER" : "IN",
    );
    if (!validE164Phone(phone))
      return {
        value,
        issue: "Enter a 10-digit number, or start with + and the country code.",
      };
    return { value: phone };
  }
  return { value };
}

/** One value, saved on its own; the others go back as they are. */
async function saveValue(
  profile: AccountProfileRecord,
  key: Key,
  value: string,
) {
  const now = { ...valuesOf(profile), [key]: value };
  if (key === "name" || key === "phone")
    return updateAccountProfile({
      full_name: now.name,
      phone_number_e164: now.phone || null,
      expected_revision: profile.revision,
    });
  return saveProfileDetails({
    handle: now.handle || null,
    title: now.title,
    team: now.team,
    expected_revision: profileDetails(profile).revision,
  });
}

/** A row's icon and name; the same columns in every row. */
function RowHead({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <>
      <span className={styles.icon} aria-hidden="true">
        {icon}
      </span>
      <span className={styles.label}>{label}</span>
    </>
  );
}

export function ProfileDetailsPanel() {
  const [profile, setProfile] = useState<AccountProfileRecord | null>(null);
  const [editing, setEditing] = useState<Key | null>(null);
  const [draft, setDraft] = useState("");
  const [issue, setIssue] = useState("");
  const [saving, setSaving] = useState(false);
  const [photo, setPhoto] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const closePhoto = useCallback(() => setPhoto(false), []);
  const [picking, setPicking] = useState(false);
  // A banner just tapped shows at once, while it is being saved.
  const [tapped, setTapped] = useState<ProfileBannerChoice | null>(null);
  const shell = useShellProfile(true);
  const banner = tapped ?? bannerOf(shell);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const control = new AbortController();
    readAccountProfile(control.signal).then(setProfile, () => {
      if (control.signal.aborted) return;
      notify({
        id: "profile-details",
        tone: "error",
        title: "Your profile did not load",
        message: "Open this page again in a moment.",
      });
    });
    return () => control.abort();
  }, []);
  useEffect(() => {
    if (!editing) return;
    field.current?.focus();
    field.current?.select();
  }, [editing]);

  const values = profile ? valuesOf(profile) : null;
  const details = profile ? profileDetails(profile) : null;
  const name = profile
    ? displayName(profile.name?.trim() ?? "") || profile.email
    : "";

  const open = (key: Key) => {
    if (saving || !values) return;
    setDraft(values[key]);
    setIssue("");
    setEditing(key);
  };
  const close = () => {
    setEditing(null);
    setIssue("");
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!profile || !values || !editing || saving) return;
    const key = editing;
    const next = checked(key, draft);
    if (next.issue) return setIssue(next.issue);
    if (next.value === values[key]) return close();
    if (key === "phone" && !values.name)
      return setIssue("Add your name first, then your phone.");
    setSaving(true);
    setIssue("");
    try {
      await saveValue(profile, key, next.value);
      setProfile(await readAccountProfile());
      announce();
      close();
    } catch (error) {
      const status =
        error instanceof ProfileDetailsError ||
        error instanceof AccountProfileRequestError
          ? error.status
          : 0;
      const words = error instanceof ProfileDetailsError ? error.message : "";
      // The answer can be lost after the save went through: what the server
      // has now decides.
      const latest =
        status === 401 ? null : await readAccountProfile().catch(() => null);
      if (latest && valuesOf(latest)[key] === next.value) {
        setProfile(latest);
        announce();
        close();
      } else if (status === 409) {
        const changed =
          latest &&
          (latest.revision !== profile.revision ||
            profileDetails(latest).revision !==
              profileDetails(profile).revision);
        if (latest) setProfile(latest);
        setIssue(
          changed
            ? "Your profile changed elsewhere. Save again."
            : words ||
                (key === "handle"
                  ? "That user id is taken. Try another."
                  : "Not saved. Try again."),
        );
      } else
        setIssue(
          status === 401
            ? "Your session ended. Sign in again to save."
            : status === 422
              ? words || "Check this and save again."
              : "Not saved. Try again in a moment.",
        );
    } finally {
      setSaving(false);
    }
  };

  /** The field in place of the value, Save where the pencil was. */
  const editor = (key: Key, head: ReactNode, className: string) => {
    const {
      label,
      max,
      example,
      typed,
      autoComplete,
      inputMode,
      autoCapitalize,
    } = FIELDS[key];
    return (
      <form
        className={className}
        onSubmit={(event) => void save(event)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || saving) return;
          event.preventDefault();
          event.stopPropagation();
          close();
        }}
        noValidate
      >
        {head}
        <input
          data-sx-feature={typed}
          ref={field}
          name={key}
          aria-label={label}
          aria-invalid={issue ? true : undefined}
          value={draft}
          maxLength={max}
          placeholder={example}
          spellCheck={false}
          autoComplete={autoComplete}
          inputMode={inputMode}
          autoCapitalize={autoCapitalize}
          onChange={(event) => {
            setDraft(event.target.value);
            setIssue("");
          }}
        />
        <button
          data-sx-feature="settings_profile_details_save"
          data-sx-kind="submit"
          type="submit"
          className={styles.save}
          aria-label={`Save ${label.toLowerCase()}`}
          aria-busy={saving || undefined}
          disabled={saving}
        >
          <Check size={18} strokeWidth={2.6} aria-hidden="true" />
        </button>
        {issue ? (
          <span className={styles.issue} role="alert">
            {issue}
          </span>
        ) : null}
      </form>
    );
  };

  const row = (key: Key) => {
    const { label, Icon, edit } = FIELDS[key];
    const head = (
      <RowHead icon={<Icon size={22} strokeWidth={1.8} />} label={label} />
    );
    if (editing === key)
      return (
        <li key={key} data-editing="">
          {editor(key, head, styles.row)}
        </li>
      );
    const value = values?.[key];
    return (
      <li key={key}>
        <button
          data-sx-feature={edit}
          type="button"
          className={styles.row}
          disabled={!profile}
          onClick={() => open(key)}
        >
          {head}
          {profile ? (
            <span className={styles.value} data-empty={value ? undefined : ""}>
              <SlideText>{value || "Add"}</SlideText>
              {key === "phone" && value && !profile.phone_verified ? (
                <small>Not verified yet</small>
              ) : null}
            </span>
          ) : (
            <span className={styles.ghost} />
          )}
          <Pencil
            className={styles.mark}
            size={17}
            strokeWidth={1.9}
            aria-hidden="true"
          />
        </button>
      </li>
    );
  };

  return (
    <section
      className={styles.page}
      data-profile-page=""
      aria-label="Your profile"
      aria-busy={profile ? undefined : true}
    >
      <div className={styles.top}>
        <span className={styles.banner}>
          <ProfileBanner choice={banner} />
        </span>
        <Link
          data-sx-feature="settings_profile_details_back"
          href="/settings"
          className={styles.onBanner}
          data-settings-back=""
          aria-label="Back to Settings"
        >
          <ChevronLeft size={22} strokeWidth={2.2} aria-hidden="true" />
        </Link>
        <button
          data-sx-feature="settings_profile_details_change_banner"
          type="button"
          className={styles.onBanner}
          aria-label="Change your banner"
          aria-haspopup="dialog"
          onClick={() => setPicking(true)}
        >
          <Pencil size={17} strokeWidth={2.1} aria-hidden="true" />
        </button>
        <div className={styles.face}>
          <button
            data-sx-feature="settings_profile_details_avatar"
            type="button"
            className={styles.avatarButton}
            aria-label={
              details?.avatarUrl ? "Change your photo" : "Add a photo"
            }
            aria-haspopup="dialog"
            disabled={!profile}
            onClick={() => setPhoto(true)}
          >
            <Avatar
              name={name || " "}
              photoUrl={preview ?? details?.avatarUrl ?? null}
              size={96}
            />
            <span className={styles.avatarBadge} aria-hidden="true">
              <Camera size={16} strokeWidth={2} />
            </span>
          </button>
          <PhotoPicker
            open={photo}
            onClose={closePhoto}
            profile={profile}
            onPreview={setPreview}
            onSaved={() =>
              void readAccountProfile().then(
                (latest) => {
                  setProfile(latest);
                  setPreview(null);
                },
                () => {},
              )
            }
            className={styles.photo}
          />
        </div>
        {editing === "name" ? (
          editor("name", null, styles.nameEditor)
        ) : (
          <button
            data-sx-feature={FIELDS.name.edit}
            type="button"
            className={styles.name}
            aria-label={`Name: ${name}. Change`}
            disabled={!profile}
            onClick={() => open("name")}
          >
            {profile ? (
              <span>
                <SlideText>{name}</SlideText>
              </span>
            ) : (
              <span className={styles.ghost} />
            )}
            <Pencil size={15} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className={styles.card}>
        <ul className={styles.rows} aria-label="Your details">
          {ORDER.map(row)}
          <li>
            <span className={styles.row} data-address="">
              <RowHead
                icon={<Mail size={22} strokeWidth={1.8} />}
                label="Email"
              />
              {profile ? (
                <span className={styles.value}>
                  <Address value={profile.email} />
                </span>
              ) : (
                <span className={styles.ghost} />
              )}
              <Lock
                className={styles.mark}
                size={17}
                strokeWidth={1.9}
                aria-label="Can't be changed"
              />
            </span>
          </li>
          <li>
            <button
              data-sx-feature="settings_profile_details_google_logins"
              type="button"
              className={styles.row}
              onClick={() => openSettings("security")}
            >
              <RowHead icon={<SourceMark kind="google" />} label="Google" />
              <span className={styles.value}>Add account</span>
              <Plus
                className={styles.mark}
                size={19}
                strokeWidth={2}
                aria-hidden="true"
              />
            </button>
          </li>
        </ul>
      </div>
      <ProfileLook />
      <Sheet
        data-sx-feature="settings_profile_details_banner_sheet"
        open={picking}
        onClose={() => setPicking(false)}
        title="Your banner"
        hideTitle
        closeButton={false}
      >
        <BannerPicker
          choice={banner}
          onChoose={setTapped}
          onSaved={announce}
          onBack={() => setPicking(false)}
        />
      </Sheet>
    </section>
  );
}

/** For Home: how much of the profile is done, until all of it is. */
export function ProfileCompletionCard() {
  const profile = useShellProfile(true);
  const completion = profile ? profileDetails(profile).completion : null;
  if (!completion || completion.done >= completion.total) return null;
  return (
    <Panel
      title="Your profile"
      sub={`${completion.done} of ${completion.total}`}
      tools={
        <Button
          data-sx-feature="settings_profile_details_finish_profile"
          variant="secondary"
          onClick={() => openSettings("profile")}
        >
          Finish profile
        </Button>
      }
    >
      <Progress completion={completion} />
    </Panel>
  );
}
