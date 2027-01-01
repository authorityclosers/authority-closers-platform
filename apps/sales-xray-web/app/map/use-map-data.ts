import { useCallback, useEffect, useMemo, useState } from "react";

import { readMarket, type MarketOn } from "../market/market-client";
import { heardMarket } from "../market/market-on";
import { heardPlaces } from "./map-door";
import {
  readMap,
  readPeople,
  type LeadMap,
  type PeopleKind,
  type Person,
} from "./map-client";

export type Read<T> =
  | Readonly<{ at: "reading" }>
  | Readonly<{ at: "failed" }>
  | Readonly<{ at: "here"; is: T }>;

/** Your leads, read again when the page is come back to after a while. */
export function useLeadMap(
  ready: boolean,
  who: string | null = null,
  given?: LeadMap,
) {
  const [map, setMap] = useState<Read<LeadMap>>(
    given ? { at: "here", is: given } : { at: "reading" },
  );
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!ready || given) return;
    const stop = new AbortController();
    readMap(AbortSignal.any([stop.signal, AbortSignal.timeout(20_000)]))
      .then((is) => {
        heardPlaces(who, is.places.length > 0);
        setMap({ at: "here", is });
      })
      .catch(() => {
        if (!stop.signal.aborted)
          // What stands stays; only a first read that failed says so.
          setMap((was) => (was.at === "here" ? was : { at: "failed" }));
      });
    return () => stop.abort();
  }, [ready, who, given, turn]);
  useEffect(() => {
    let left = 0;
    const seen = () => {
      if (document.hidden) left = Date.now();
      else if (left && Date.now() - left > 60_000) setTurn((n) => n + 1);
    };
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, []);
  const again = useCallback(() => {
    setMap({ at: "reading" });
    setTurn((n) => n + 1);
  }, []);
  return [map, again] as const;
}

/** Other companies, where Your market is on for this person; null: it is not. */
export function useOthers(
  ready: boolean,
  who: string | null,
  given?: MarketOn | null,
): MarketOn | null {
  const [market, setMarket] = useState<MarketOn | null>(given ?? null);
  useEffect(() => {
    if (!ready || given !== undefined) return;
    let gone = false;
    readMarket()
      .then((read) => {
        heardMarket(who, read);
        if (!gone) setMarket(read.enabled ? read : null);
      })
      .catch(() => {}); // the map stands without them
    return () => {
      gone = true;
    };
  }, [ready, who, given]);
  return market;
}

export type Crowd = Readonly<{
  total: number;
  people: readonly Person[];
  next: number | null;
}>;
/** Who is in one place, thirty at a time. */
export function usePeople(place: string, kind: PeopleKind) {
  const about = `${place}|${kind}`;
  const [state, setState] = useState<{
    about: string;
    read: Read<Crowd>;
    more: boolean;
  }>({ about, read: { at: "reading" }, more: false });
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const stop = new AbortController();
    readPeople(
      place,
      kind,
      0,
      AbortSignal.any([stop.signal, AbortSignal.timeout(20_000)]),
    )
      .then((found) =>
        setState({
          about,
          read: {
            at: "here",
            is: {
              total: found.total,
              people: found.people,
              next: found.next_offset,
            },
          },
          more: false,
        }),
      )
      .catch(() => {
        if (!stop.signal.aborted)
          setState({ about, read: { at: "failed" }, more: false });
      });
    return () => stop.abort();
  }, [about, place, kind, turn]);
  const read = useMemo<Read<Crowd>>(
    () => (state.about === about ? state.read : { at: "reading" }),
    [state, about],
  );
  const more = useCallback(() => {
    if (read.at !== "here" || read.is.next === null || state.more) return;
    const had = read.is;
    setState((was) => ({ ...was, more: true }));
    readPeople(place, kind, had.next ?? 0)
      .then((found) =>
        setState((was) => {
          if (was.about !== about) return was;
          const known = new Set(had.people.map((one) => one.lead_id));
          return {
            about,
            more: false,
            read: {
              at: "here",
              is: {
                total: found.total,
                people: [
                  ...had.people,
                  ...found.people.filter((one) => !known.has(one.lead_id)),
                ],
                next: found.next_offset,
              },
            },
          };
        }),
      )
      .catch(() => setState((was) => ({ ...was, more: false })));
  }, [read, state.more, place, kind, about]);
  const again = useCallback(() => {
    setState({ about, read: { at: "reading" }, more: false });
    setTurn((n) => n + 1);
  }, [about]);
  return { read, more, again, loading: state.more };
}
