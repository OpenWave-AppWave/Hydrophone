import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { AppFrameShell } from "@/components/app-frame-shell";
import { PushSync } from "@/components/push-sync";
import { SIDEBAR_COLLAPSED, SIDEBAR_COOKIE } from "@/components/sidebar-cookie";
import { ToastProvider } from "@/components/toast";
import { VoiceDock } from "@/components/voice-dock";
import { assistantSetting } from "@/lib/assistant/settings";
import { waitingProposals } from "@/lib/connect/proposals";
import { withoutQueryValues } from "@/lib/db";
import { publicPushKey } from "@/lib/push/send";
import { dueCount } from "@/lib/tasks";
import { warsawToday } from "@/lib/warsaw";

/** Hydrophone's frame around every signed-in page: the design system's AppShell plus the voice dock and push sync. */
export async function AppFrame({ user, children }: { user: { id: string; name: string; email: string }; children: ReactNode }) {
  const [store, tasks, publicKey, assistant, waiting] = await Promise.all([
    cookies(),
    withoutQueryValues(dueCount(user.id, warsawToday(new Date()))),
    publicPushKey(),
    withoutQueryValues(assistantSetting()),
    withoutQueryValues(waitingProposals()),
  ]);
  return (
    <ToastProvider>
      <AppFrameShell collapsed={store.get(SIDEBAR_COOKIE)?.value === SIDEBAR_COLLAPSED} user={{ name: user.name, email: user.email }} tasks={tasks} waiting={waiting}>
        {children}
      </AppFrameShell>
      {/* Outside AppShell: its <main> is a size container, and the dock floats over the screen. */}
      <VoiceDock memberId={user.id} assistant={assistant.turnsPerDay > 0} />
      <PushSync publicKey={publicKey} />
    </ToastProvider>
  );
}
