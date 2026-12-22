"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect } from "react";
import { AccountMenu } from "@/components/account-menu";
import { AppShell, type NavGroup } from "@/components/app-shell";
import { NAV_GROUPS, type TaskCounts } from "@/components/nav-links";
import { SIDEBAR_COLLAPSED, SIDEBAR_COOKIE } from "@/components/sidebar-cookie";
import { useSignOut } from "@/components/sign-out-dialog";
import { ThemeToggle } from "@/components/theme-toggle";
import { GLYPHS, LogoMark, Wordmark } from "@/components/wave-mark";
import { authClient } from "@/lib/auth-client";

// Server Components cannot rewrite cookies; one request per page load lets better-auth renew the 7-day session cookie.
let renewed = false;

/** Hydrophone's nav, account menu and theme inside the design system's AppShell. */
export function AppFrameShell({ collapsed, user, tasks, waiting, children }: { collapsed: boolean; user: { name: string; email: string }; tasks: TaskCounts; /** Proposals of AI clients nobody answered yet. */ waiting: number; children: ReactNode }) {
  const t = useTranslations("nav");
  const router = useRouter();
  const [signOut, signOutDialog] = useSignOut(() => {
    router.replace("/sign-in");
    router.refresh();
  });
  useEffect(() => {
    if (renewed) return;
    renewed = true;
    void authClient.getSession();
  }, []);

  const group = (g: (typeof NAV_GROUPS)[number]): NavGroup => ({
    label: g.key ? t(`groups.${g.key}`) : undefined,
    items: g.items.map(({ href, key, icon }) => ({
      href,
      label: t(key),
      icon,
      exact: href === "/",
      ...(key === "tasks" && tasks.due > 0
        ? {
            count: tasks.due,
            countLabel: tasks.overdue ? t("tasksOverdue", { count: tasks.due, overdue: tasks.overdue }) : t("tasksDue", { count: tasks.due }),
            countTone: tasks.overdue ? ("attention" as const) : undefined,
          }
        : {}),
      ...(key === "confirm" && waiting > 0 && { count: waiting, countLabel: t("waiting", { count: waiting }) }),
    })),
  });
  const account = (variant: "bar" | "block", rail = false) => (
    <AccountMenu name={user.name} email={user.email} onSignOut={signOut} variant={variant} collapsed={rail} />
  );

  return (
    <>
      {signOutDialog}
      <AppShell
        brand={<Wordmark name="hydrophone" glyph={GLYPHS.hydrophone} />}
        brandCompact={<LogoMark glyph={GLYPHS.hydrophone} />}
        nav={NAV_GROUPS.filter((g) => g.key !== "settings").map(group)}
        navFooter={NAV_GROUPS.filter((g) => g.key === "settings").map(group)}
        sidebarFooter={
          <div className="flex items-center gap-1">
            {account("block")}
            <ThemeToggle side="top" align="start" />
          </div>
        }
        sidebarFooterCompact={
          <div className="grid justify-items-center gap-1">
            {account("block", true)}
            <ThemeToggle side="right" align="end" />
          </div>
        }
        topBarEnd={
          <div className="flex items-center gap-1">
            <ThemeToggle />
            {account("bar")}
          </div>
        }
        collapsible
        defaultCollapsed={collapsed}
        onCollapsedChange={(next) => {
          document.cookie = `${SIDEBAR_COOKIE}=${next ? SIDEBAR_COLLAPSED : "expanded"}; path=/; max-age=31536000; samesite=lax`;
        }}
      >
        {children}
      </AppShell>
    </>
  );
}
