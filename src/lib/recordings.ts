import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, openAsBlob } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

/**
 * Voice note audio on the recordings volume. File names are only ever `<note id>.<ext>` built on the server (SR-002);
 * a stored name is checked against that shape again before any path is built from it. `<note id>.part`: a recording a
 * connected app sent, still being fetched (017); it stays until its note says it is there or gone.
 */
export const recordingsDir = () => process.env.RECORDINGS_DIR ?? "/app/data/recordings";

const FILE_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webm|m4a|ogg|mp3|wav|mp4|avi|flac|amr|aiff|wma|wmv|mpg|aac|part)$/;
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

export class TooLarge extends Error {}

/**
 * 012: a request body streamed to a temporary file with a hard byte cap (a recording up to 100 MB never sits in
 * memory). Returns the temporary name, the first 16 bytes (for `sniffAudio`) and the size; over `max` the file is
 * removed and TooLarge thrown. The caller adopts the file (`adoptAudio`) or removes it (`dropTemp`).
 */
export async function receiveAudio(body: ReadableStream<Uint8Array>, max: number) {
  await mkdir(recordingsDir(), { recursive: true });
  const temp = `.${randomUUID()}.tmp`;
  const path = join(recordingsDir(), temp);
  let size = 0;
  const head: number[] = [];
  const count = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > max) return done(new TooLarge());
      for (let i = 0; head.length < 16 && i < chunk.length; i++) head.push(chunk[i]);
      done(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(body as NodeReadableStream<Uint8Array>), count, createWriteStream(path, { flags: "wx" }));
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
  return { temp, head: new Uint8Array(head), size };
}

const tempPath = (temp: string) => {
  if (!TEMP_NAME.test(temp)) throw new Error("invalid temporary name");
  return join(recordingsDir(), temp);
};

/** Gives a received temporary file its final name `<note id>.<ext>`. */
export async function adoptAudio(temp: string, name: string) {
  await rename(tempPath(temp), pathOf(name));
}
export async function dropTemp(temp: string) {
  await rm(tempPath(temp), { force: true });
}

/** Free bytes on the recordings volume for an unprivileged writer (FR-010: uploads stop below a floor). */
export async function freeBytes() {
  await mkdir(recordingsDir(), { recursive: true });
  const s = await statfs(recordingsDir());
  return s.bavail * s.bsize;
}

/** A stored file's size, 0 when it is gone. */
export async function audioSize(name: string) {
  try {
    return (await stat(pathOf(name))).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

/** The stored file as a Blob read from disk when sent (a 100 MB recording is never read into memory at once). */
export const audioBlob = (name: string, type: string) => openAsBlob(pathOf(name), { type });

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

/** 017: what is there of a recording being fetched, cut to `size` bytes, to add to. */
export async function openPart(id: string, size: number) {
  await mkdir(recordingsDir(), { recursive: true });
  const handle = await open(pathOf(`${id}.part`), "a");
  await handle.truncate(size);
  return handle;
}
/** SHA-256 and the first 16 bytes of the fetched file. */
export async function partDigest(id: string) {
  const hash = createHash("sha256");
  let head = Buffer.alloc(0);
  for await (const chunk of createReadStream(pathOf(`${id}.part`))) {
    if (head.length < 16) head = Buffer.concat([head, (chunk as Buffer).subarray(0, 16)]).subarray(0, 16);
    hash.update(chunk as Buffer);
  }
  return { sha256: hash.digest("hex"), head: new Uint8Array(head) };
}
export const adoptPart = (id: string, ext: string) => rename(pathOf(`${id}.part`), pathOf(`${id}.${ext}`));

export async function deleteAudio(name: string) {
  await rm(pathOf(name), { force: true });
}

/** Leftovers of a crash are a few: more recordings than this without a note is a wrong database. */
const MAX_STRAYS = 20;

/**
 * Files (and leftover temporary files) older than `before` whose note id is not in `keep`; for the daily cleanup. The
 * recordings have no copy: on an empty, older or not yet restored database they look like leftovers, so then they stay,
 * and the log says so every night until somebody looks into it.
 */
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
  let stray = old.filter((n) => !kept.has(n.slice(0, 36)));
  const lost = stray.filter((n) => FILE_NAME.test(n)).length;
  if (lost > MAX_STRAYS) {
    console.error(`recordings-cleanup: ${lost} recordings without a note: none deleted, check the database`);
    stray = stray.filter((n) => TEMP_NAME.test(n));
  }
  for (const name of stray) await rm(join(recordingsDir(), name), { force: true });
  return stray.length;
}
