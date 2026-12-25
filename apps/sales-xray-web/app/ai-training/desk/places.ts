/** The eight places of the desk: their names and their icons. */
import {
  Clock,
  Flag,
  IndianRupee,
  MapPin,
  MessageCircleQuestion,
  MessagesSquare,
  Paperclip,
  Store,
  type LucideIcon,
} from "lucide-react";

import type { PlaceId } from "../client";

export const PLACE_ICONS: Readonly<Record<PlaceId, LucideIcon>> = {
  sells: Store,
  price: IndianRupee,
  hours: Clock,
  place: MapPin,
  facts: MessageCircleQuestion,
  next: Flag,
  things: Paperclip,
  trial: MessagesSquare,
};

export const PLACE_NAMES: Readonly<Record<PlaceId, string>> = {
  sells: "What you do",
  price: "Price",
  hours: "Hours",
  place: "Place",
  facts: "Questions",
  next: "Next step",
  things: "Things to send",
  trial: "Try it",
};
