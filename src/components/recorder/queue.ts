/**
 * Recordings waiting on this device (IndexedDB, raw API: four small operations do not need a library). A recording is
 * stored before its first upload and deleted once the server confirms it; the server de-duplicates by `clientId`, so
 * a retry after a lost answer never makes a second note. The only member data kept on the device (constitution V);
 * cleared on sign-out. Each recording carries its member: only that member's session uploads or plays it.
 */
export type VoiceParent = { type: "person" | "company" | "deal"; id: string };
export type Pending = {
  clientId: string;
  memberId: string;
  blob: Blob;
  durationMs: number;
  parent: VoiceParent | null;
  createdAt: number;
  // Set when the server refused the recording itself (too large, not audio): kept until the member discards it.
  error?: string;
  // 011: the live session whose transcript the server attaches; only an id, the text stays on the server.
  liveSessionId?: string;
  // 012: a recording of a whole conversation: the notice version the member confirmed; uploaded raw to /api/recordings.
  notice?: number;
};
/**
 * 012: a 10-second piece of a conversation still being recorded, kept so a crash or a dead battery loses seconds, not
 * the meeting (FR-010). Pieces of one recording share its `clientId`; `seq` orders them. Same database as the queue,
 * tagged with the member and cleared with it (SR-013).
 */
export type Piece = { clientId: string; seq: number; memberId: string; blob: Blob; parent: VoiceParent; notice: number; startedAt: number; at: number };

const DB_NAME = "hydrophone-voice";
const STORE = "pending";
const PIECES = "pieces";
export const QUEUE_EVENT = "hydrophone:voice-queue";

let opened: Promise<IDBDatabase> | undefined;
function database() {
  if (opened) return opened;
  const { promise, resolve, reject } = Promise.withResolvers<IDBDatabase>();
  const request = indexedDB.open(DB_NAME, 2);
  request.onupgradeneeded = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "clientId" });
    if (!db.objectStoreNames.contains(PIECES)) db.createObjectStore(PIECES, { keyPath: ["clientId", "seq"] });
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => {
    opened = undefined;
    reject(request.error);
  };
  opened = promise;
  return promise;
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>, store = STORE): Promise<T> {
  const tx = (await database()).transaction(store, mode);
  const request = work(tx.objectStore(store));
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  tx.oncomplete = () => resolve(request.result);
  tx.onerror = tx.onabort = () => reject(tx.error ?? request.error);
  return promise;
}

const changed = () => window.dispatchEvent(new Event(QUEUE_EVENT));

/** Every recording on this device, whoever made it. */
export const listPending = () => run<Pending[]>("readonly", (store) => store.getAll());

let persisted = false;

/** Throws (QuotaExceededError on a full device) when the recording could not be kept. */
export async function addPending(item: Pending) {
  if (!persisted) {
    persisted = true;
    // Asks the browser not to evict the queue under storage pressure (granted for installed apps).
    void navigator.storage?.persist?.().catch(() => false);
  }
  await run("readwrite", (store) => store.put(item));
  changed();
}

export async function removePending(clientId: string) {
  await run("readwrite", (store) => store.delete(clientId));
  changed();
}

export async function clearQueue() {
  if (!("indexedDB" in window)) return;
  await run("readwrite", (store) => store.clear());
  await run("readwrite", (store) => store.clear(), PIECES);
  changed();
}

/** Keeps one piece of a conversation being recorded (throws on a full device). */
export const addPiece = (piece: Piece) => run("readwrite", (store) => store.put(piece), PIECES);

/** Drops the pieces of one recording (it became a waiting recording, or was discarded). */
export const removePieces = (clientId: string) => run("readwrite", (store) => store.delete(IDBKeyRange.bound([clientId, 0], [clientId, Infinity])), PIECES);

/**
 * Recordings this member left unfinished (a crash, a closed tab, a dead battery): each becomes a waiting recording of
 * what it had, offered for upload like any other. A recording still running in another tab (a piece in the last 30 s)
 * is left alone.
 */
export async function recoverPieces(memberId: string, now = Date.now()) {
  const pieces = (await run<Piece[]>("readonly", (store) => store.getAll(), PIECES)).filter((p) => p.memberId === memberId);
  const groups = [...Map.groupBy(pieces, (p) => p.clientId)].filter(([, group]) => group.every((p) => now - p.at > 30_000));
  for (const [clientId, group] of groups) {
    group.sort((a, b) => a.seq - b.seq);
    const first = group[0];
    const blob = new Blob(group.map((p) => p.blob), { type: first.blob.type });
    await addPending({ clientId, memberId, blob, durationMs: group.at(-1)!.at - first.startedAt, parent: first.parent, createdAt: first.startedAt, notice: first.notice });
    await removePieces(clientId);
  }
  return groups.length;
}

/** "uploaded", `{ error }` (refused: kept with its error), "signed_out" or "later" (offline, server busy: tried again later). */
export async function uploadNow(item: Pending) {
  if (item.notice !== undefined) return uploadRecording(item);
  const form = new FormData();
  form.set("clientId", item.clientId);
  form.set("durationMs", String(Math.round(item.durationMs)));
  form.set("recordedAt", String(item.createdAt));
  if (item.parent) {
    form.set("parentType", item.parent.type);
    form.set("parentId", item.parent.id);
  }
  if (item.liveSessionId) form.set("liveSessionId", item.liveSessionId);
  // The server names the file itself; only the type matters.
  form.set("file", item.blob, "recording");
  let response: Response;
  try {
    // 30 s plus 40 ms per kilobyte (25 kB/s, a weak mobile uplink): a stalled upload gives up instead of blocking the queue.
    response = await fetch("/api/voice-notes", { method: "POST", body: form, signal: AbortSignal.timeout(30_000 + item.blob.size / 25) });
  } catch {
    return "later";
  }
  return outcome(response);
}

async function outcome(response: Response) {
  if (response.ok) return "uploaded" as const;
  if (response.status === 401) return "signed_out" as const;
  // 429 (hourly limit, daily recording quota) and 507 (server disk nearly full) pass: tried again later.
  if (response.status === 400 || response.status === 404 || response.status === 413 || response.status === 415) {
    const { error } = (await response.json().catch(() => ({}))) as { error?: string };
    return { error: error ?? "invalid" };
  }
  return "later" as const;
}

/** 012: a conversation goes up as the raw body (up to 100 MB, streamed to disk by the server), fields in the query. */
async function uploadRecording(item: Pending) {
  if (!item.parent || item.parent.type === "company") return { error: "invalid" };
  const query = new URLSearchParams({
    clientId: item.clientId,
    parentType: item.parent.type,
    parentId: item.parent.id,
    durationMs: String(Math.round(item.durationMs)),
    recordedAt: String(item.createdAt),
    notice: String(item.notice),
  });
  let response: Response;
  try {
    response = await fetch(`/api/recordings?${query}`, { method: "POST", body: item.blob, headers: { "Content-Type": item.blob.type }, signal: AbortSignal.timeout(30_000 + item.blob.size / 25) });
  } catch {
    return "later";
  }
  return outcome(response);
}

let sending: string | undefined;
/** On its way from this tab right now: discarding it here no longer stops it. */
export const isSending = (clientId: string) => sending === clientId;

/** One pass over the member's recordings, oldest first; stops at the first that has to wait. */
async function pass(memberId: string) {
  let uploaded = 0;
  // Discarded, or cleared by a sign-out, while an earlier one was on its way: neither sent nor put back.
  const kept = async (item: Pending) => (await listPending()).some((p) => p.clientId === item.clientId);
  for (const item of (await listPending()).filter((p) => p.memberId === memberId && !p.error).sort((a, b) => a.createdAt - b.createdAt)) {
    if (!(await kept(item))) continue;
    sending = item.clientId;
    const result = await uploadNow(item).finally(() => (sending = undefined));
    if (result === "uploaded") {
      await removePending(item.clientId);
      uploaded += 1;
    } else if (result === "signed_out" || result === "later") break;
    else if (await kept(item)) await addPending({ ...item, error: result.error });
  }
  return uploaded;
}

let flushing: Promise<number> | undefined;
let again = false;

/**
 * Uploads the member's waiting recordings; resolves to the number uploaded. A call during a running flush makes it pass
 * once more, so a recording saved meanwhile is not left behind. One run per tab, and across tabs where Web Locks exist
 * (the server de-duplicates the rest).
 */
export function flush(memberId: string): Promise<number> {
  if (flushing) {
    again = true;
    return flushing;
  }
  flushing = (async () => {
    const work = async () => {
      let total = 0;
      do {
        again = false;
        total += await pass(memberId);
      } while (again);
      return total;
    };
    return navigator.locks ? navigator.locks.request("hydrophone-voice-flush", work) : work();
  })().finally(() => {
    flushing = undefined;
  });
  return flushing;
}

// While recordings wait: tried again after 30 s, 2 min, then every 10 min, and whenever the app is back online or shown.
const BACKOFF_MS = [30_000, 120_000, 600_000];
let member: string | undefined;
let onUploaded: () => void = () => {};
let timer: number | undefined;
let attempt = 0;

/** A flush now, then a later one if recordings still wait. */
export async function uploadPending() {
  clearTimeout(timer);
  const memberId = member;
  if (!memberId) return;
  if ((await flush(memberId).catch(() => 0)) > 0) onUploaded();
  const waiting = (await listPending().catch(() => [])).some((p) => p.memberId === memberId && !p.error);
  if (!waiting || member !== memberId) {
    attempt = 0;
    return;
  }
  timer = window.setTimeout(uploadPending, BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]);
  attempt += 1;
}

/** Starts uploading the signed-in member's recordings (on load, online, shown, with backoff); returns the stop. */
export function startUploads(memberId: string, uploaded: () => void) {
  member = memberId;
  onUploaded = uploaded;
  const retry = () => {
    if (document.visibilityState !== "visible") return;
    attempt = 0;
    void uploadPending();
  };
  window.addEventListener("online", retry);
  document.addEventListener("visibilitychange", retry);
  void uploadPending();
  return () => {
    window.removeEventListener("online", retry);
    document.removeEventListener("visibilitychange", retry);
    clearTimeout(timer);
    member = undefined;
  };
}
