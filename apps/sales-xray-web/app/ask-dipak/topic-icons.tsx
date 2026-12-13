import {
  BookOpen,
  Brain,
  Ear,
  Gem,
  Handshake,
  HeartHandshake,
  ListFilter,
  Presentation,
  ScanSearch,
  ShieldCheck,
  TrendingUp,
  type LucideIcon,
} from "lucide-react";

/** One clean drawn mark per topic of Dipak's ten, by its meaning (owner, live
    bench, 12 Dec 2026: the old drawings were "third class"). */
export const TOPIC_ICONS: Readonly<Record<string, LucideIcon>> = {
  "01": Brain,
  "02": HeartHandshake,
  "03": Ear,
  "04": ScanSearch,
  "05": Gem,
  "06": ListFilter,
  "07": Presentation,
  "08": ShieldCheck,
  "09": Handshake,
  "10": TrendingUp,
};

export function TopicIcon({
  category,
  size = 22,
}: {
  category: string;
  size?: number;
}) {
  const Icon = TOPIC_ICONS[category] ?? BookOpen;
  return (
    <Icon
      size={size}
      strokeWidth={1.9}
      aria-hidden="true"
      data-topic-icon={category}
    />
  );
}
