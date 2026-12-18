"use client";

import { AudioLines, Building2, Handshake, House, ListChecks, Plug, SlidersHorizontal, UserRound, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactElement, type ReactNode, useId } from "react";
import { cn } from "cn";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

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

/** A tooltip to the right of an icon-only control in the collapsed rail. */
export function RailTip({ label, children }: { label: ReactNode; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

/** The member's open tasks due today or earlier, for the Tasks pill (coral when any is overdue, mint otherwise). */
export type TaskCounts = { due: number; overdue: number };

export function NavLinks({ collapsed = false, onNavigate, tasks }: { collapsed?: boolean; onNavigate?: () => void; tasks: TaskCounts }) {
  const t = useTranslations("nav");
  const pathname = usePathname();
  const id = useId();
  return (
    <div className="flex min-h-full flex-col gap-4">
      {NAV_GROUPS.map((group) => (
        <div key={group.key ?? "home"} className={cn("grid gap-1", group.key === "settings" && "mt-auto pt-2")}>
          {group.key &&
            (collapsed ? (
              <>
                <p id={`${id}-${group.key}`} className="sr-only">
                  {t(`groups.${group.key}`)}
                </p>
                <div aria-hidden="true" className="mx-2 mb-1 h-px bg-border" />
              </>
            ) : (
              <p id={`${id}-${group.key}`} className="px-3 pb-0.5 text-xs font-medium text-muted-foreground">
                {t(`groups.${group.key}`)}
              </p>
            ))}
          <ul aria-labelledby={group.key ? `${id}-${group.key}` : undefined} className="grid gap-1">
            {group.items.map(({ href, key, icon: Icon }) => {
              const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
              const count = key === "tasks" ? tasks.due : 0;
              const spoken = count > 0 ? (tasks.overdue ? t("tasksOverdue", { count, overdue: tasks.overdue }) : t("tasksDue", { count })) : null;
              const tone = tasks.overdue ? "bg-destructive text-destructive-foreground" : "bg-brand-ink text-background";
              const link = (
                <Link
                  href={href}
                  onClick={onNavigate}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "group/nav relative flex h-9 items-center gap-2 rounded-md text-sm font-medium whitespace-nowrap text-text-secondary transition-colors duration-[120ms] hover:bg-accent hover:text-foreground",
                    collapsed ? "w-10 justify-center" : "px-3",
                    active && "bg-accent text-foreground before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:animate-tide-in before:rounded-full before:bg-brand-ink",
                  )}
                >
                  <Icon className="size-4 shrink-0 transition-transform duration-[240ms] ease-glide group-hover/nav:translate-x-0.5" aria-hidden="true" />
                  <span className={cn(collapsed && "sr-only")}>{t(key)}</span>
                  {spoken &&
                    (collapsed ? (
                      <span className={cn("absolute top-1.5 right-1.5 size-2 animate-pop rounded-full", tone)}>
                        <span className="sr-only">{spoken}</span>
                      </span>
                    ) : (
                      <span className={cn("ml-auto animate-pop rounded-full px-1.5 text-xs font-semibold tabular-nums", tone)}>
                        <span aria-hidden="true">{count}</span>
                        <span className="sr-only">{spoken}</span>
                      </span>
                    ))}
                </Link>
              );
              return (
                <li key={href}>
                  {collapsed ? (
                    <RailTip
                      label={
                        <>
                          {t(key)}
                          {spoken && <span className="block font-normal text-text-secondary">{spoken}</span>}
                        </>
                      }
                    >
                      {link}
                    </RailTip>
                  ) : (
                    link
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}
