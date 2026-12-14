"use client";

import {
  ArrowRight,
  Check,
  FileAudio2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  AccountProfileRequestError,
  normalizeProfilePhoneInput,
  readAccountProfile,
  readAccountProfileEligibility,
  updateAccountProfile,
  validE164Phone,
  type AccountProfileRecord,
} from "./account-profile-client";
import styles from "./account-profile.module.css";
import { PROFILE_UPDATED_EVENT } from "./profile-menu";
import { invalidateShellProfile } from "./shell/profile-store";
import { Picker } from "./ui/picker";

export type SelectedFileMetadata = Readonly<{
  name: string;
  size: number;
  type?: string;
}>;

export type AccountProfileProps = Readonly<{
  selectedFile: SelectedFileMetadata | null;
  onEligible: () => void;
  onSignIn?: () => void;
  previewState?: "profile.required" | "profile.unverified" | "profile.ready";
}>;

type Phase =
  | "loading"
  | "form"
  | "saving"
  | "checking"
  | "blocked"
  | "ready"
  | "signed_out"
  | "error";
type CountryChoice = "" | "IN" | "US" | "CA" | "GB" | "AU" | "AE" | "OTHER";

const COUNTRY_CHOICES: ReadonlyArray<{
  value: Exclude<CountryChoice, "">;
  label: string;
  callingCode: string | null;
}> = [
  { value: "IN", label: "India (+91)", callingCode: "+91" },
  { value: "US", label: "United States (+1)", callingCode: "+1" },
  { value: "CA", label: "Canada (+1)", callingCode: "+1" },
  { value: "GB", label: "United Kingdom (+44)", callingCode: "+44" },
  { value: "AU", label: "Australia (+61)", callingCode: "+61" },
  { value: "AE", label: "United Arab Emirates (+971)", callingCode: "+971" },
  { value: "OTHER", label: "Another country or region", callingCode: null },
];

const PREVIEW_PROFILE: AccountProfileRecord = {
  name: "Preview account",
  email: "preview@example.invalid",
  phone_number_e164: "+12025550123",
  phone_verified: false,
  profile_complete: true,
  revision: 0,
};

function previewProfile(
  state: NonNullable<AccountProfileProps["previewState"]>,
): AccountProfileRecord {
  if (state === "profile.required")
    return {
      ...PREVIEW_PROFILE,
      name: null,
      phone_number_e164: null,
      profile_complete: false,
    };
  if (state === "profile.ready")
    return { ...PREVIEW_PROFILE, phone_verified: true };
  return PREVIEW_PROFILE;
}

function previewPhase(
  state: NonNullable<AccountProfileProps["previewState"]>,
): Phase {
  if (state === "profile.required") return "form";
  if (state === "profile.ready") return "ready";
  return "blocked";
}

function phoneError(phone: string, country: CountryChoice): string {
  if (!country) return "Choose your country or region.";
  if (!validE164Phone(phone))
    return "Enter the full international number: + followed by 7–15 digits.";
  const callingCode = COUNTRY_CHOICES.find(
    (choice) => choice.value === country,
  )?.callingCode;
  if (callingCode && !phone.startsWith(callingCode))
    return `The selected country or region uses ${callingCode}. Check the number or change your selection.`;
  return "";
}

/** A stored number's country, for a number that is not asked again. */
function knownCountry(phone: string | null): CountryChoice {
  return phone?.startsWith("+91") ? "IN" : "OTHER";
}

function knownName(profile: AccountProfileRecord) {
  return Boolean(profile.name?.trim());
}

function knownPhone(profile: AccountProfileRecord) {
  return Boolean(
    profile.phone_number_e164 && validE164Phone(profile.phone_number_e164),
  );
}

/** A detail the profile already holds: shown, not asked again. */
function KnownValue({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: () => void;
}) {
  return (
    <div className={styles.field}>
      <span>{label}</span>
      <div className={`${styles.readonly} ${styles.known}`}>
        <span>{value}</span>
        <button
          data-sx-feature="account_profile_change"
          type="button"
          className={styles.change}
          onClick={onChange}
        >
          Change
        </button>
      </div>
    </div>
  );
}

export function AccountProfile({
  selectedFile,
  onEligible,
  onSignIn,
  previewState,
}: AccountProfileProps) {
  // The parent may pass a local fixture, but a production build always ignores it.
  const activePreviewState =
    process.env.NODE_ENV === "production" ? undefined : previewState;
  const [phase, setPhase] = useState<Phase>(() =>
    activePreviewState ? previewPhase(activePreviewState) : "loading",
  );
  const [profile, setProfile] = useState<AccountProfileRecord | null>(() =>
    activePreviewState ? previewProfile(activePreviewState) : null,
  );
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [country, setCountry] = useState<CountryChoice>("IN");
  const [notice, setNotice] = useState("");
  const [nameIssue, setNameIssue] = useState("");
  const [phoneIssue, setPhoneIssue] = useState("");
  // Owner 18 Oct: never ask again for what the profile already holds. Known
  // values show read-only with Change; only missing ones are asked.
  const [askName, setAskName] = useState(true);
  const [askPhone, setAskPhone] = useState(true);
  const mounted = useRef(false);
  const requestId = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const saveInFlight = useRef(false);
  const eligibleNotified = useRef(false);
  const onEligibleRef = useRef(onEligible);
  const nameInput = useRef<HTMLInputElement>(null);
  const countrySelect = useRef<HTMLButtonElement>(null);
  const phoneInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    onEligibleRef.current = onEligible;
  }, [onEligible]);

  const notifyEligible = useCallback(() => {
    if (eligibleNotified.current) return;
    eligibleNotified.current = true;
    onEligibleRef.current();
  }, []);

  const load = useCallback(
    async (preserveDraft = false) => {
      if (activePreviewState) return;
      controller.current?.abort();
      const currentController = new AbortController();
      controller.current = currentController;
      const currentId = ++requestId.current;
      const active = () =>
        mounted.current &&
        requestId.current === currentId &&
        !currentController.signal.aborted;
      setPhase("loading");
      if (!preserveDraft) setNotice("");
      try {
        const currentProfile = await readAccountProfile(
          currentController.signal,
        );
        if (!active()) return;
        setProfile(currentProfile);
        if (!preserveDraft) {
          setName(currentProfile.name ?? "");
          setPhone(currentProfile.phone_number_e164 ?? "");
          // Keep the easy Indian default for new entries, but ask for an
          // explicit choice when an existing number uses another prefix.
          setCountry(
            knownPhone(currentProfile)
              ? knownCountry(currentProfile.phone_number_e164)
              : currentProfile.phone_number_e164 &&
                  !currentProfile.phone_number_e164.startsWith("+91")
                ? ""
                : "IN",
          );
          setNameIssue("");
          setPhoneIssue("");
          setAskName(!knownName(currentProfile));
          setAskPhone(!knownPhone(currentProfile));
        } else {
          setAskName(true);
          setAskPhone(true);
        }
        const eligibility = await readAccountProfileEligibility(
          currentController.signal,
        );
        if (!active()) return;
        if (eligibility === "eligible") {
          notifyEligible();
        } else if (eligibility === "unauthenticated") {
          setPhase("signed_out");
        } else if (preserveDraft || !currentProfile.profile_complete) {
          if (preserveDraft)
            setNotice(
              "Your profile changed in another session. Review your details and save again.",
            );
          setPhase("form");
        } else {
          setPhase("blocked");
        }
      } catch (error) {
        if (!active()) return;
        if (error instanceof AccountProfileRequestError && error.status === 401)
          setPhase("signed_out");
        else {
          setNotice(
            "We couldn’t load or check your AC profile. Your selected file has not been uploaded.",
          );
          setPhase("error");
        }
      }
    },
    [activePreviewState, notifyEligible],
  );

  useEffect(() => {
    let cancelled = false;
    mounted.current = true;
    queueMicrotask(() => {
      if (cancelled) return;
      if (activePreviewState) {
        controller.current?.abort();
        requestId.current += 1;
        const fixture = previewProfile(activePreviewState);
        setProfile(fixture);
        setName(fixture.name ?? "");
        setPhone(fixture.phone_number_e164 ?? "");
        setCountry(
          fixture.phone_number_e164 &&
            !fixture.phone_number_e164.startsWith("+91")
            ? ""
            : "IN",
        );
        setNotice("");
        setNameIssue("");
        setPhoneIssue("");
        setAskName(!knownName(fixture));
        setAskPhone(!knownPhone(fixture));
        setPhase(previewPhase(activePreviewState));
      } else void load();
    });
    return () => {
      cancelled = true;
      mounted.current = false;
      controller.current?.abort();
      requestId.current += 1;
    };
  }, [activePreviewState, load]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saveInFlight.current || !profile) return;
    const normalizedName = name.trim().normalize("NFC");
    const normalizedPhone = country
      ? normalizeProfilePhoneInput(phone, country)
      : "";
    const nextNameIssue = normalizedName ? "" : "Enter your name.";
    const nextPhoneIssue = phoneError(normalizedPhone, country);
    setNameIssue(nextNameIssue);
    setPhoneIssue(nextPhoneIssue);
    if (nextNameIssue) setAskName(true);
    if (nextPhoneIssue) setAskPhone(true);
    if (nextNameIssue || nextPhoneIssue) {
      // The fields may only just have opened; focus after they render.
      queueMicrotask(() => {
        if (nextNameIssue) nameInput.current?.focus();
        else if (!country) countrySelect.current?.focus();
        else phoneInput.current?.focus();
      });
      return;
    }

    if (activePreviewState) {
      setNotice("This local preview does not save an account or check access.");
      return;
    }

    saveInFlight.current = true;
    controller.current?.abort();
    const currentController = new AbortController();
    controller.current = currentController;
    const currentId = ++requestId.current;
    const active = () =>
      mounted.current &&
      requestId.current === currentId &&
      !currentController.signal.aborted;
    setPhase("saving");
    setNotice("");
    let saved = false;
    try {
      await updateAccountProfile(
        {
          full_name: normalizedName,
          phone_number_e164: normalizedPhone,
          expected_revision: profile.revision,
        },
        currentController.signal,
      );
      invalidateShellProfile();
      if (!active()) return;
      saved = true;
      window.dispatchEvent(new Event(PROFILE_UPDATED_EVENT));
      setPhase("checking");
      const currentProfile = await readAccountProfile(currentController.signal);
      if (!active()) return;
      setProfile(currentProfile);
      const eligibility = await readAccountProfileEligibility(
        currentController.signal,
      );
      if (!active()) return;
      if (eligibility === "eligible") notifyEligible();
      else if (eligibility === "unauthenticated") setPhase("signed_out");
      else {
        setNotice(
          "Your details were saved, but AC has not confirmed call review access yet. No audio was uploaded.",
        );
        setPhase("blocked");
      }
    } catch (error) {
      if (!active()) return;
      if (error instanceof AccountProfileRequestError && error.status === 401)
        setPhase("signed_out");
      else if (
        error instanceof AccountProfileRequestError &&
        error.status === 409
      )
        void load(true);
      else if (saved) {
        setNotice(
          "Your details were saved, but we couldn’t check access. Try again before continuing.",
        );
        setPhase("blocked");
      } else {
        setNotice(
          error instanceof AccountProfileRequestError && error.status === 422
            ? "Check your name and international mobile number, then try again."
            : "We couldn’t confirm whether your details were saved. Review them and try again.",
        );
        setPhase("form");
      }
    } finally {
      saveInFlight.current = false;
    }
  }

  const busy = phase === "saving" || phase === "checking";
  const retry = () => {
    if (activePreviewState) {
      setNotice(
        "This local preview is paused. Choose another state in Settings to continue reviewing.",
      );
      return;
    }
    void load();
  };

  return (
    <section className={styles.panel} aria-labelledby="account-profile-heading">
      <header className={styles.header}>
        <span className={styles.eyebrow}>YOUR AC ACCOUNT</span>
        <h2 id="account-profile-heading">
          A few details before we review your call.
        </h2>
        <p>
          Your name, account email and mobile number stay with your AC profile.
          We’ll continue only when your account is confirmed ready.
        </p>
      </header>

      {selectedFile ? (
        <div className={styles.file} aria-label="Selected audio file">
          <span className={styles.fileIcon}>
            <FileAudio2 size={20} aria-hidden="true" />
          </span>
          <span className={styles.fileText}>
            <strong>{selectedFile.name}</strong>
            <small>Selected for review · still in this browser</small>
          </span>
          <Check size={17} className={styles.fileCheck} aria-hidden="true" />
        </div>
      ) : null}

      {phase === "loading" || busy ? (
        <p className={styles.status} role="status">
          <span className={styles.spinner} aria-hidden="true" />
          {phase === "loading"
            ? "Checking your AC profile…"
            : phase === "saving"
              ? "Saving your details…"
              : "Confirming access…"}
        </p>
      ) : null}

      {phase === "form" && profile ? (
        <form
          className={styles.form}
          onSubmit={(event) => void submit(event)}
          noValidate
        >
          <div className={styles.fields}>
            {askName ? (
              <label className={styles.field}>
                <span>Full name</span>
                <input
                  data-sx-feature="account_profile_full_name"
                  ref={nameInput}
                  name="full_name"
                  autoComplete="name"
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                    setNameIssue("");
                  }}
                  aria-invalid={Boolean(nameIssue)}
                  aria-describedby={
                    nameIssue ? "account-profile-name-error" : undefined
                  }
                />
                {nameIssue ? (
                  <small
                    className={styles.fieldError}
                    id="account-profile-name-error"
                  >
                    {nameIssue}
                  </small>
                ) : null}
              </label>
            ) : (
              <KnownValue
                label="Full name"
                value={name}
                onChange={() => {
                  setAskName(true);
                  queueMicrotask(() => nameInput.current?.focus());
                }}
              />
            )}
            <div className={styles.field}>
              <span>Account email</span>
              <div className={styles.readonly}>{profile.email}</div>
              <small>Confirmed when you signed in to AC.</small>
            </div>
            {askPhone ? (
              <>
                <label className={styles.field}>
                  <span>Country or region</span>
                  <Picker
                    data-sx-feature="account_profile_country_or_region"
                    title="Country or region"
                    buttonRef={countrySelect}
                    name="phone_country"
                    value={country || null}
                    options={COUNTRY_CHOICES.map((choice) => ({
                      key: choice.value,
                      label: choice.label,
                    }))}
                    placeholder="Choose a country or region"
                    onChange={(key) => {
                      setCountry((key ?? "") as CountryChoice);
                      setPhoneIssue("");
                    }}
                    invalid={Boolean(phoneIssue) && !country}
                    describedBy="account-profile-phone-help"
                  />
                </label>
                <label className={styles.field}>
                  <span>Mobile number</span>
                  <input
                    data-sx-feature="account_profile_phone_number_e164"
                    ref={phoneInput}
                    name="phone_number_e164"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    value={phone}
                    onChange={(event) => {
                      setPhone(event.target.value);
                      setPhoneIssue("");
                    }}
                    aria-invalid={Boolean(phoneIssue)}
                    aria-describedby={
                      phoneIssue
                        ? "account-profile-phone-error account-profile-phone-help"
                        : "account-profile-phone-help"
                    }
                  />
                  <small id="account-profile-phone-help">
                    {country === "IN"
                      ? "Enter a 10-digit Indian mobile number or a full international number. This number is not verified yet."
                      : "Enter the full international number with + and its country code. This number is not verified yet."}
                  </small>
                  {phoneIssue ? (
                    <small
                      className={styles.fieldError}
                      id="account-profile-phone-error"
                    >
                      {phoneIssue}
                    </small>
                  ) : null}
                </label>
              </>
            ) : (
              <KnownValue
                label="Mobile number"
                value={phone}
                onChange={() => {
                  // Editing a non-Indian number asks for its country again.
                  if (!phone.startsWith("+91")) setCountry("");
                  setAskPhone(true);
                  queueMicrotask(() => phoneInput.current?.focus());
                }}
              />
            )}
          </div>
          {notice ? (
            <p className={styles.notice} role="alert">
              {notice}
            </p>
          ) : null}
          <button
            data-sx-feature="account_profile_save_details_and_check"
            data-sx-kind="submit"
            className={styles.primary}
            type="submit"
          >
            {selectedFile
              ? "Save and analyse my call"
              : "Save details and check access"}{" "}
            <ArrowRight size={18} aria-hidden="true" />
          </button>
          <p className={styles.assurance}>
            <ShieldCheck size={17} aria-hidden="true" /> Your audio stays in
            this browser until AC confirms access.
          </p>
        </form>
      ) : null}

      {phase === "blocked" ? (
        <div className={styles.recovery}>
          <p role="status">
            {notice ||
              "Your profile is saved, but AC has not confirmed call review access yet. No audio was uploaded."}
          </p>
          {profile?.phone_number_e164 && !profile.phone_verified ? (
            <small>Your mobile number is not verified yet.</small>
          ) : null}
          <div className={styles.actions}>
            <button
              data-sx-feature="account_profile_check_access_again"
              type="button"
              className={styles.primary}
              onClick={retry}
            >
              <RefreshCw size={17} aria-hidden="true" /> Check access again
            </button>
            <button
              data-sx-feature="account_profile_edit_details"
              type="button"
              className={styles.secondary}
              onClick={() => setPhase("form")}
            >
              Edit details
            </button>
          </div>
        </div>
      ) : null}

      {phase === "ready" ? (
        <div className={styles.recovery} role="status">
          <p>AC has confirmed this profile is ready for call review.</p>
          <small>No audio was uploaded in this local preview.</small>
        </div>
      ) : null}

      {phase === "signed_out" ? (
        <div className={styles.recovery}>
          <p role="alert">
            Your AC session has ended. Sign in again to continue with this
            selected file.
          </p>
          {onSignIn ? (
            <button
              data-sx-feature="account_profile_sign_in_again"
              type="button"
              className={styles.primary}
              onClick={onSignIn}
            >
              Sign in again <ArrowRight size={17} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}

      {phase === "error" ? (
        <div className={styles.recovery}>
          <p role="alert">{notice}</p>
          <button
            data-sx-feature="account_profile_try_again"
            type="button"
            className={styles.primary}
            onClick={retry}
          >
            <RefreshCw size={17} aria-hidden="true" /> Try again
          </button>
        </div>
      ) : null}
    </section>
  );
}
