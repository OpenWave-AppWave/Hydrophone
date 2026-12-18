import { removePushAction, syncPushAction } from "@/app/(app)/account/actions";

/** Browser side of Web Push (010): what this device supports, and its subscription. Client code only. */
export type PushSupport = "ok" | "ios-install" | "blocked" | "unsupported";

export function pushSupport(): PushSupport {
  if (!("PushManager" in window && "Notification" in window && "serviceWorker" in navigator)) {
    // iOS and iPadOS (which claims to be a Mac) have push only in the app added to the Home Screen.
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
    return ios && !matchMedia("(display-mode: standalone)").matches ? "ios-install" : "unsupported";
  }
  return Notification.permission === "denied" ? "blocked" : "ok";
}

const keyBytes = (publicKey: string) => Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** This browser's subscription, or null; never waits for a worker that is not registered (development). */
export async function current() {
  if (!("serviceWorker" in navigator && "PushManager" in window)) return null;
  return (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()) ?? null;
}

export function sameKey(subscription: PushSubscription, publicKey: string) {
  const key = subscription.options.applicationServerKey;
  const expected = keyBytes(publicKey);
  return !!key && key.byteLength === expected.length && new Uint8Array(key).every((byte, i) => byte === expected[i]);
}

/** Asks for permission (call from a tap) and subscribes with the server's key; null when not allowed. */
export async function subscribe(publicKey: string) {
  if ((await Notification.requestPermission()) !== "granted") return null;
  const { pushManager } = await navigator.serviceWorker.ready;
  const old = await pushManager.getSubscription();
  // A subscription under a replaced key cannot be reused: the browser refuses a second key for the same worker.
  if (old && !sameKey(old, publicKey)) await old.unsubscribe();
  return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
}

/**
 * Once per signed-in app load (FR-013): re-subscribes under a replaced key, re-attaches this browser to the session, or
 * removes it when it is another member's or the permission is gone. Resolves to whether this device is on, so the
 * Account tickbox shows the state after the sync. Shared by PushSync and the tickbox, whichever mounts first.
 */
let sync: Promise<boolean> | null = null;
export function syncPush(publicKey: string) {
  sync ??= (async () => {
    if (!["ok", "blocked"].includes(pushSupport())) return false;
    let subscription = await current();
    if (!subscription) return false;
    if (Notification.permission !== "granted") {
      await removePushAction(subscription.endpoint);
      await subscription.unsubscribe();
      return false;
    }
    // A replaced server key: subscribe again (a new endpoint) and let the server move the old row to it.
    let previous: string | undefined;
    if (!sameKey(subscription, publicKey)) {
      previous = subscription.endpoint;
      await subscription.unsubscribe();
      subscription = await (await navigator.serviceWorker.ready).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    }
    const result = await syncPushAction({ subscription: subscription.toJSON(), previous });
    if (result.ok && result.state === "on") return true;
    if (result.ok) await subscription.unsubscribe();
    return false;
  })().catch(() => false);
  return sync;
}

/** Called when the signed-in shell unmounts (sign-out), so the next sign-in on this page syncs again. */
export function resetPushSync() {
  sync = null;
}
