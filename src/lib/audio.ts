/**
 * The audio formats Hydrophone accepts (SR-002): the type the browser declares must be on this list and match the
 * file's first bytes. `ext` names the stored file and is the format name OpenRouter expects.
 */
export const AUDIO_TYPES = {
  "audio/webm": { ext: "webm", magic: (b: Uint8Array) => at(b, 0, [0x1a, 0x45, 0xdf, 0xa3]) },
  "audio/mp4": { ext: "m4a", magic: (b: Uint8Array) => at(b, 4, [0x66, 0x74, 0x79, 0x70]) },
  "audio/ogg": { ext: "ogg", magic: (b: Uint8Array) => at(b, 0, [0x4f, 0x67, 0x67, 0x53]) },
  // An ID3 tag, or straight into an MPEG audio frame (11 sync bits).
  "audio/mpeg": { ext: "mp3", magic: (b: Uint8Array) => at(b, 0, [0x49, 0x44, 0x33]) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) },
  "audio/wav": { ext: "wav", magic: (b: Uint8Array) => at(b, 0, [0x52, 0x49, 0x46, 0x46]) && at(b, 8, [0x57, 0x41, 0x56, 0x45]) },
} as const;
export type AudioMime = keyof typeof AUDIO_TYPES;

const at = (bytes: Uint8Array, offset: number, expected: number[]) => expected.every((value, i) => bytes[offset + i] === value);

/** The allowed type for a declared MIME type (parameters such as `;codecs=opus` ignored) whose bytes match it, or null. */
export function sniffAudio(bytes: Uint8Array, declared: string) {
  const mime = declared.split(";")[0].trim().toLowerCase();
  if (!Object.hasOwn(AUDIO_TYPES, mime)) return null;
  const type = AUDIO_TYPES[mime as AudioMime];
  return type.magic(bytes) ? { mime: mime as AudioMime, ext: type.ext } : null;
}

// 10 minutes at 160 kbit/s (above what the recorder asks for, room for Safari's AAC): bounds upload and transcription cost.
export const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
export const MAX_AUDIO_MS = 10 * 60 * 1000;
// 012 (owner decision): a recording of a whole conversation up to 100 MB and 2 hours (in-app at 64 kbit/s: about
// 58 MB); 500 MB of recordings per member per Warsaw day; uploads stop while the volume has less than twice the cap.
export const MAX_RECORDING_BYTES = 100 * 1024 * 1024;
export const MAX_RECORDING_MS = 2 * 60 * 60 * 1000;
export const DAILY_RECORDING_BYTES = 500 * 1024 * 1024;
export const MIN_FREE_BYTES = 2 * MAX_RECORDING_BYTES;
