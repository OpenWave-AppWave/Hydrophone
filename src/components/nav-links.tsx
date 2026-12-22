import { AudioLines, Building2, ClipboardCheck, Handshake, House, ListChecks, Plug, SlidersHorizontal, UserRound, Users } from "lucide-react";

/** The navigation by work stage; settings sit at the bottom. */
export const NAV_GROUPS = [
  { key: null, items: [{ href: "/", key: "home", icon: House }] },
  {
    key: "crm",
    items: [
      { href: "/tasks", key: "tasks", icon: ListChecks },
      { href: "/deals", key: "deals", icon: Handshake },
      { href: "/people", key: "people", icon: UserRound },
      { href: "/companies", key: "companies", icon: Building2 },
      { href: "/voice", key: "voice", icon: AudioLines },
      { href: "/confirm", key: "confirm", icon: ClipboardCheck },
    ],
  },
  {
    key: "settings",
    items: [
      { href: "/settings", key: "settings", icon: SlidersHorizontal },
      { href: "/integrations", key: "integrations", icon: Plug },
      { href: "/team", key: "team", icon: Users },
    ],
  },
] as const;

/** The member's open tasks due today or earlier, for the Tasks count (attention when any is overdue). */
export type TaskCounts = { due: number; overdue: number };
