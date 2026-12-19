import { getTranslations } from "next-intl/server";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { AccountMenu } from "@/components/account-menu";
import { MobileNav } from "@/components/mobile-nav";
import { PushSync } from "@/components/push-sync";
import { Sidebar } from "@/components/sidebar";
import { SIDEBAR_COLLAPSED, SIDEBAR_COOKIE } from "@/components/sidebar-cookie";
import { ThemeToggle } from "@/components/theme-toggle";
import { ToastProvider } from "@/components/toast";
import { VoiceDock } from "@/components/voice-dock";
import { Wordmark } from "@/components/wave-mark";
import { assistantSetting } from "@/lib/assistant/settings";
import { withoutQueryValues } from "@/lib/db";
import { publicPushKey } from "@/lib/push/send";
import { dueCount } from "@/lib/tasks";
import { warsawToday } from "@/lib/warsaw";

export async function AppShell({ user, children }: { user: { id: string; name: string; email: string }; children: ReactNode }) {
  const [t, store, tasks, publicKey, assistant] = await Promise.all([
    getTranslations(),
    cookies(),
    withoutQueryValues(dueCount(user.id, warsawToday(new Date()))),
    publicPushKey(),
    withoutQueryValues(assistantSetting()),
  ]);
  const account = { name: user.name, email: user.email };
  return (
    <ToastProvider>
      <div className="flex min-h-dvh">
        <a
          href="#main"
          className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
        >
          {t("common.skipToContent")}
        </a>
        <Sidebar collapsed={store.get(SIDEBAR_COOKIE)?.value === SIDEBAR_COLLAPSED} user={account} tasks={tasks} />
        <div className="flex min-w-0 flex-1 flex-col">
          {/* From lg the bar only carries the recorder (VoiceControls floats onto it); the sidebar has the rest. */}
          <header className="glass-float sticky top-0 z-30 flex h-14 items-center gap-2 border-x-0 border-t-0 px-4">
            <div className="flex flex-1 items-center gap-2 lg:hidden">
              <MobileNav user={account} tasks={tasks} />
              <Wordmark />
              <div className="flex-1" />
              <ThemeToggle />
              <AccountMenu name={user.name} email={user.email} />
            </div>
          </header>
          <VoiceDock memberId={user.id} assistant={assistant.turnsPerDay > 0} />
          <PushSync publicKey={publicKey} />
          <main id="main" className="mx-auto w-full max-w-6xl flex-1 p-4 @container/main max-lg:pb-24 md:p-6">
            {children}
          </main>
        </div>
      </div>
    </ToastProvider>
  );
}
