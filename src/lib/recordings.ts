import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Voice note audio on the recordings volume. File names are only ever `<note id>.<ext>` built on the server (SR-002);
 * a stored name is checked against that shape again before any path is built from it.
 */
export const recordingsDir = () => process.env.RECORDINGS_DIR ?? "/app/data/recordings";

const FILE_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webm|m4a|ogg|mp3|wav)$/;
const TEMP_NAME = /^\.[0-9a-f-]{36}\.tmp$/;

function pathOf(name: string) {
  if (!FILE_NAME.test(name)) throw new Error("invalid recording name");
  return join(recordingsDir(), name);
}

/** Writes the whole file under a temporary name first, so a crash never leaves a half file under the real one. */
export async function saveAudio(name: string, bytes: Uint8Array) {
  const target = pathOf(name);
  await mkdir(recordingsDir(), { recursive: true });
  const temp = join(recordingsDir(), `.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, bytes, { flag: "wx" });
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** The open file and its size, or null when it is gone. */
export async function openAudio(name: string) {
  try {
    const handle = await open(pathOf(name), "r");
    return { handle, size: (await handle.stat()).size };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export const readAudio = (name: string) => readFile(pathOf(name));

export async function deleteAudio(name: string) {
  await rm(pathOf(name), { force: true });
}

/** Files (and leftover temporary files) older than `before` whose note id is not in `keep`; for the daily cleanup. */
export async function strayRecordings(keep: (ids: string[]) => Promise<Set<string>>, before: Date) {
  let names: string[];
  try {
    names = await readdir(recordingsDir());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  const old: string[] = [];
  for (const name of names) {
    // Newer files may belong to an upload whose note row is being written right now.
    if ((FILE_NAME.test(name) || TEMP_NAME.test(name)) && (await stat(join(recordingsDir(), name))).mtime < before) old.push(name);
  }
  const kept = await keep(old.filter((n) => FILE_NAME.test(n)).map((n) => n.slice(0, 36)));
  const stray = old.filter((n) => !kept.has(n.slice(0, 36)));
  for (const name of stray) await rm(join(recordingsDir(), name), { force: true });
  return stray.length;
}
