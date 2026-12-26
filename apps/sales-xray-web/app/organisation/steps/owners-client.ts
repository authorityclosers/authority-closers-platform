/**
 * Several owners in one company, what stays when somebody leaves, and who has
 * left. An older server has none of these addresses: a read then answers null
 * and the screens keep to what that server can do.
 */
import { displayNameOf } from "../../display-name";
import { OrgApiError, notLive, organisationRequest } from "../organisation-api";

export type Owner = {
  personId: string;
  /** Null: no name is known; show "An owner". */
  name: string | null;
  you: boolean;
  since: string | null;
  /** Asked for the account to be deleted: no longer counts as an owner. */
  closing: boolean;
};
export type Owners = {
  owners: Owner[];
  canAdd: boolean;
  canStepDown: boolean;
  whyNot: "not_owner" | "only_owner" | null;
};

const ID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const obj = (value: unknown) =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const words = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : null;
const day = (value: unknown) =>
  typeof value === "string" && Number.isFinite(Date.parse(value))
    ? value
    : null;
const whole = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : 0;

export function parseOwners(value: unknown): Owners {
  const data = obj(value);
  if (
    !Array.isArray(data.owners) ||
    typeof data.can_add !== "boolean" ||
    typeof data.can_step_down !== "boolean"
  )
    throw new Error("Invalid owners response.");
  const owners = data.owners.map((raw) => {
    const item = obj(raw);
    if (typeof item.person_id !== "string" || !ID.test(item.person_id))
      throw new Error("Invalid owner response.");
    return {
      personId: item.person_id,
      name: displayNameOf(words(item.name)),
      you: item.you === true,
      since: day(item.since),
      closing: item.closing === true,
    };
  });
  return {
    owners,
    canAdd: data.can_add,
    canStepDown: data.can_step_down,
    whyNot:
      data.why_not === "not_owner" || data.why_not === "only_owner"
        ? data.why_not
        : null,
  };
}

/** Null: this server knows one owner only, and passes that on. */
export async function readOwners(signal?: AbortSignal): Promise<Owners | null> {
  try {
    return parseOwners(await organisationRequest("/owners", { signal }));
  } catch (error) {
    if (notLive(error)) return null;
    throw error;
  }
}

const RETRIES = 2;
const wait = (ms: number) =>
  new Promise<void>((done) => {
    setTimeout(done, ms);
  });

/** Sent again by itself while the person is busy elsewhere, with the same
 *  key, so nothing is ever done twice. */
async function patient(path: string, body: unknown, key: string) {
  for (let turn = 0; ; turn += 1) {
    try {
      return obj(
        await organisationRequest(
          path,
          { method: "POST", body: JSON.stringify(body) },
          key,
        ),
      );
    } catch (error) {
      const busy =
        error instanceof OrgApiError &&
        error.status === 409 &&
        error.code === "resource_conflict";
      if (!busy || turn >= RETRIES) throw error;
      await wait(700 * (turn + 1));
    }
  }
}

/** Makes somebody another owner; the caller stays one. Answers how many there
 *  are now. The typed name is checked by the server too. */
export async function addOwner(
  personId: string,
  confirmName: string,
  key: string,
): Promise<number> {
  const data = await patient(
    "/owners",
    { person_id: personId, confirm_name: confirmName },
    key,
  );
  return Math.max(2, whole(data.owner_count));
}

/** The caller stops being an owner and runs the company with those who stay. */
export async function stepDown(
  confirmName: string,
  key: string,
): Promise<void> {
  await patient("/owners/step-down", { confirm_name: confirmName }, key);
}

export type Leaving = {
  openLeads: number;
  /** Late ones and those of the next seven days. */
  expectCall: number;
  apps: number;
};

/** What stays in somebody's name when they leave; null on an older server. */
export async function readLeaving(
  personId: string,
  signal?: AbortSignal,
): Promise<Leaving | null> {
  try {
    const data = obj(
      await organisationRequest(
        `/members/${encodeURIComponent(personId)}/leaving`,
        { signal },
      ),
    );
    return {
      openLeads: whole(data.open_leads),
      expectCall: whole(data.expect_call_this_week),
      apps: whole(data.api_keys) + whole(data.connected_apps),
    };
  } catch (error) {
    if (notLive(error)) return null;
    throw error;
  }
}

export type LeftPerson = {
  personId: string;
  name: string | null;
  email: string | null;
  role: string;
  leftAt: string | null;
  leads: number;
  calls: number;
};

/** Who has left, newest first; null on an older server. */
export async function readLeft(
  signal?: AbortSignal,
): Promise<LeftPerson[] | null> {
  try {
    const { people } = obj(
      await organisationRequest("/members/left", { signal }),
    );
    if (!Array.isArray(people)) throw new Error("Invalid left response.");
    return people.flatMap((raw) => {
      const item = obj(raw);
      if (typeof item.person_id !== "string" || !ID.test(item.person_id))
        return [];
      return [
        {
          personId: item.person_id,
          name: displayNameOf(words(item.name)),
          email: words(item.email),
          role: words(item.role) ?? "member",
          leftAt: day(item.left_at),
          leads: whole(item.leads),
          calls: whole(item.calls),
        },
      ];
    });
  } catch (error) {
    if (notLive(error)) return null;
    throw error;
  }
}
