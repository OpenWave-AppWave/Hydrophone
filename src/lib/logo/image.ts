export const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/x-icon", "image/svg+xml"] as const;
export type LogoType = (typeof LOGO_TYPES)[number];
export const MAX_LOGO_BYTES = 500_000;
const MAX_SIDE = 4096;

function sizeOf(b: Buffer): [LogoType, number, number] | null {
  if (b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) return ["image/png", b.readUInt32BE(16), b.readUInt32BE(20)];
  if (/^GIF8[79]a/.test(b.toString("latin1", 0, 6))) return ["image/gif", b.readUInt16LE(6), b.readUInt16LE(8)];
  if (b.readUInt32LE(0) === 0x00010000) {
    // An icon holds several pictures; each says its own size again, and a stranger's may say another. 0 stands for 256.
    if (b.readUInt16LE(4) > 20) return null;
    const sides = Array.from({ length: b.readUInt16LE(4) }, (_, i) => {
      const at = b.readUInt32LE(18 + 16 * i);
      const png = b.readUInt32BE(at) === 0x89504e47;
      const own = png ? Math.max(b.readUInt32BE(at + 16), b.readUInt32BE(at + 20)) : b.readUInt32LE(at + 4);
      return own > 256 ? Infinity : Math.min(b[6 + 16 * i] || 256, b[7 + 16 * i] || 256);
    });
    return ["image/x-icon", Math.max(0, ...sides), Math.max(0, ...sides)];
  }
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") {
    const kind = b.toString("latin1", 12, 16);
    if (kind === "VP8X") return ["image/webp", 1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
    if (kind === "VP8L") return ["image/webp", 1 + (b.readUInt32LE(21) & 0x3fff), 1 + ((b.readUInt32LE(21) >>> 14) & 0x3fff)];
    if (kind === "VP8 ") return ["image/webp", b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    return null;
  }
  if (b.readUIntBE(0, 3) === 0xffd8ff) {
    // Segment by segment to the frame header, which holds the size.
    for (let at = 2; b[at] === 0xff; at += 2 + b.readUInt16BE(at + 2)) {
      const marker = b[at + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return ["image/jpeg", b.readUInt16BE(at + 7), b.readUInt16BE(at + 5)];
    }
  }
  return null;
}

// An SVG is a program for the browser: a short one can freeze every page that shows it. So only plain drawings, by what
// is allowed: shapes, colours, one cut-out and classes; nothing that repeats, moves, blurs or brings a picture of its own.
const MAX_SVG_BYTES = 50_000;
const MAX_SVG_TAGS = 500;
/** With a cut-out, which every shape may ask for again. */
const MAX_CLIPPED_TAGS = 100;
const SVG_TAG = /^\/?(?:svg|g|path|rect|circle|ellipse|line|polyline|polygon|defs|title|desc|linearGradient|radialGradient|stop|clipPath|style)(?=[\s/>])/;
const SVG_NEVER = /[@\\]|&#|<!\[|url\((?!["']?#)|data:|image|dash|filter|animat|transition/i;
// Whatever else CSS can call draws or fetches something.
const SVG_CALLS = new Set(["", "url", "rgb", "rgba", "hsl", "hsla", "matrix", "translate", "scale", "rotate", "skewX", "skewY"]);
const SVG_SELECTOR = /^\s*[.#\w-]+(?:\s*,\s*[.#\w-]+)*\s*$/;

export const looksLikeSvg = (b: Buffer) => /^\uFEFF?\s*<(\?xml|!--|!doctype svg|svg[\s>])/i.test(b.toString("utf8", 0, 200));

function isPlainSvg(b: Buffer) {
  if (b.length > MAX_SVG_BYTES || !looksLikeSvg(b)) return false;
  // A comment with a tag in it stays, and is refused as one: a browser may see no comment there.
  const text = b.toString("utf8").replace(/^\uFEFF?\s*(?:<\?xml [^<>]*\?>)?/, "").replace(/<!--[^<]*?-->/g, "").replace(/<!doctype svg[^<>[\]]*>/i, "");
  const tags = text.split("<").slice(1);
  if (!text.trimStart().startsWith("<svg") || !text.includes("http://www.w3.org/2000/svg") || SVG_NEVER.test(text)) return false;
  if (![...text.matchAll(/([\w-]*)\(/g)].every(([, name]) => SVG_CALLS.has(name))) return false;
  const clips = tags.filter((tag) => tag.startsWith("clipPath")).length;
  if (clips > 1 || tags.length > (clips ? MAX_CLIPPED_TAGS : MAX_SVG_TAGS) || !tags.every((tag) => SVG_TAG.test(tag))) return false;
  return tags.filter((tag) => tag.startsWith("style")).every((tag) => tag.slice(tag.indexOf(">") + 1).split("}").every((rule, i, all) => (i === all.length - 1 ? !rule.trim() : SVG_SELECTOR.test(rule.split("{")[0]) && rule.split("{").length === 2)));
}

/** 018 (SR-004): what the bytes are, whatever the sender calls them, and the shorter side. Null: not an image we show. */
export function sniffImage(bytes: Buffer): { type: LogoType; side: number } | null {
  if (bytes.length > MAX_LOGO_BYTES) return null;
  try {
    const found = sizeOf(bytes);
    if (found) {
      const [type, width, height] = found;
      return Math.min(width, height) >= 1 && Math.max(width, height) <= MAX_SIDE ? { type, side: Math.min(width, height) } : null;
    }
  } catch {
    // Cut short: read past its end.
    return null;
  }
  return isPlainSvg(bytes) ? { type: "image/svg+xml", side: MAX_SIDE } : null;
}
