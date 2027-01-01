"use client";

import { Search } from "lucide-react";
import { useState } from "react";

import { useTestCompanies } from "../companies/my-companies";
import { roleLabel } from "../organisation/roles";
import { DoorAccount } from "./account";
import {
  Door,
  DoorBack,
  DoorBrand,
  doorNote,
  DoorPlace,
  DoorPlaces,
  DoorPlate,
  DoorQuiet,
  DoorSearch,
  DoorSplit,
  SHOP,
  type DoorPersonFacts,
  type PlaceState,
} from "./door";

/** A place a person may work in; the academy's list knows only its name. */
export type Place = Readonly<{
  tenant_id: string;
  name: string;
  kind?: "personal" | "organisation";
  role?: string | null;
  logo_url?: string | null;
}>;
export type PlaceLeads = Readonly<Record<string, number>> | null;

/** Companies: the one this session works in, then most leads, then by name. */
export function orderPlaces<T extends Place>(
  places: readonly T[],
  leads: PlaceLeads,
  selected: string | null = null,
): T[] {
  return places
    .filter((item) => item.kind !== "personal")
    .sort(
      (a, b) =>
        Number(b.tenant_id === selected) - Number(a.tenant_id === selected) ||
        (leads?.[b.tenant_id] ?? 0) - (leads?.[a.tenant_id] ?? 0) ||
        a.name.localeCompare(b.name),
    );
}

/** "Owner, 383 leads"; a company without leads says the role only. */
export function placeWords(place: Place, leads: PlaceLeads): string | null {
  const count = leads?.[place.tenant_id] ?? 0;
  return (
    [
      place.role ? roleLabel(place.role) : null,
      count
        ? `${count.toLocaleString("en-IN")} ${count === 1 ? "lead" : "leads"}`
        : null,
    ]
      .filter(Boolean)
      .join(", ") || null
  );
}

/** Where to work: one tap on a company opens it. */
export function WhereToWork({
  places,
  leads = null,
  selected = null,
  opening = null,
  failed = {},
  person,
  invite,
  fault = null,
  onBack,
  features,
  main = true,
  section = false,
  onPick,
}: {
  places: readonly Place[];
  leads?: PlaceLeads;
  selected?: string | null;
  /** The place that was tapped, while it opens. */
  opening?: string | null;
  /** What a place that didn't open says in its own row. */
  failed?: Readonly<Record<string, PlaceState>>;
  person: DoorPersonFacts | null;
  /** A team that waits for them, under the companies. */
  invite?: Readonly<{ company: string; onJoin: () => void }> | null;
  /** Why the team that waits could not be joined. */
  fault?: string | null;
  /** Back to the page this list was opened from. */
  onBack?: () => void;
  /** What the usage events call a tap here. */
  features: Readonly<{ pick: string; join?: string }>;
  main?: boolean;
  /** Inside another page (the academy): no logo and no account key. */
  section?: boolean;
  onPick: (tenantId: string) => void;
}) {
  const [asked, setAsked] = useState("");
  const tests = useTestCompanies(!section);
  const companies = orderPlaces(places, leads, selected);
  const own = places.find((item) => item.kind === "personal");
  const many = companies.length > 7;
  const word = asked.trim().toLowerCase();
  const shown = word
    ? companies.filter((item) => item.name.toLowerCase().includes(word))
    : companies;
  const ownState = own ? failed[own.tenant_id] : undefined;
  return (
    <Door
      screen="places"
      main={main}
      picture={{ ...SHOP, name: companies[0]?.name ?? SHOP.name }}
      left={
        section ? null : onBack ? (
          <DoorBack
            data-sx-feature="places_bar_back"
            disabled={opening !== null}
            onClick={onBack}
          />
        ) : (
          <DoorBrand />
        )
      }
      right={section ? null : <DoorAccount person={person} />}
      title="Where do you want to work?"
      wide={many}
      fault={
        ownState === "again"
          ? "No connection. Try again."
          : ownState === "refused"
            ? "Your own calls did not open."
            : fault
      }
    >
      {companies.length > 8 ? (
        <DoorSearch
          data-sx-feature="places_list_search"
          icon={<Search size={20} aria-hidden="true" />}
          aria-label="Search companies"
          placeholder="Search"
          value={asked}
          onChange={(event) => setAsked(event.target.value)}
        />
      ) : null}
      <DoorPlaces tight={many}>
        {shown.map((place) => (
          <DoorPlace
            key={place.tenant_id}
            data-sx-feature={features.pick}
            data-tenant-id={place.tenant_id}
            name={place.name}
            note={placeWords(place, leads)}
            test={tests.has(place.tenant_id)}
            logoUrl={place.logo_url}
            first={place === companies[0]}
            state={
              opening === place.tenant_id ? "opening" : failed[place.tenant_id]
            }
            disabled={opening !== null}
            onPick={() => onPick(place.tenant_id)}
          />
        ))}
      </DoorPlaces>
      {word && !shown.length ? (
        <p className={doorNote} role="status">
          No company with this name
        </p>
      ) : null}
      {invite && features.join ? (
        <DoorSplit>
          <DoorPlate
            data-sx-feature={features.join}
            busy={opening === "invite"}
            disabled={opening !== null}
            onClick={invite.onJoin}
          >
            Join {invite.company}
          </DoorPlate>
        </DoorSplit>
      ) : null}
      {own ? (
        <DoorQuiet
          data-sx-feature={features.pick}
          data-tenant-id={own.tenant_id}
          aria-busy={opening === own.tenant_id || undefined}
          disabled={opening !== null}
          onClick={() => onPick(own.tenant_id)}
        >
          {opening === own.tenant_id ? "Opening" : "Just my own calls"}
        </DoorQuiet>
      ) : null}
    </Door>
  );
}
