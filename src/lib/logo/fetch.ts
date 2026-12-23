import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { brotliDecompressSync, constants, gunzipSync } from "node:zlib";
import { client } from "@/lib/connect/peer";
import { ownDomain } from "@/lib/domains";
import { type LogoType, MAX_LOGO_BYTES, sniffImage } from "@/lib/logo/image";
import { logoLinks } from "@/lib/logo/page";

// 018: reads a company's own website for its logo. The site is a stranger's: public addresses only, checked again at every
// redirect, everything bounded (SR-002, SR-003).
const MAX_PAGE_BYTES = 512_000;
const MAX_REDIRECTS = 4;
const MAX_ADDRESS = 2_048;
const TIMEOUT_MS = 20_000;
const REQUEST_MS = 8_000;
const MARK_SIDE = 48;
const ICON_SIDE = 32;

type Answer = { url: URL; bytes: Buffer };

/** One GET. `cut`: more than `max` is cut off there; otherwise it is no answer. Null for anything but a 200. */
async function get(start: URL, max: number, cut: boolean, whole: AbortSignal): Promise<Answer | null> {
  const signal = AbortSignal.any([whole, AbortSignal.timeout(REQUEST_MS)]);
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    signal.throwIfAborted();
    const test = client.testHosts?.includes(url.hostname);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || (url.port && !test) || url.href.length > MAX_ADDRESS) return null;
    const host = url.hostname.replace(/^\[|\]$/g, "");
    // The socket goes to the address that passed the check, so a second DNS answer cannot move it.
    const address = test ? null : await Promise.race([client.resolvePublicHost(host), new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      (url.protocol === "https:" ? httpsRequest : httpRequest)(
        url,
        {
          headers: { "User-Agent": "Mozilla/5.0 (compatible; Hydrophone)", Accept: "text/html,image/*;q=0.9,*/*;q=0.5", "Accept-Encoding": "identity" },
          signal,
          agent: false,
          ...(address && { lookup: (_name, options, done) => (options.all ? done(null, [{ address, family: isIP(address) }]) : done(null, address, isIP(address))) }),
          ...(!isIP(host) && { servername: host }),
        },
        resolve,
      )
        .on("error", reject)
        .on("close", () => reject(new Error("closed")))
        .end();
    });
    const status = response.statusCode ?? 0;
    if (status >= 300 && status < 400 && response.headers.location) {
      response.destroy();
      const next = URL.parse(response.headers.location, url);
      if (!next) return null;
      url = next;
      continue;
    }
    if (status !== 200) {
      response.destroy();
      return null;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response as AsyncIterable<Buffer>) {
      chunks.push(chunk);
      size += chunk.length;
      if (size <= max) continue;
      response.destroy();
      if (!cut) return null;
      break;
    }
    return { url, bytes: unpack(Buffer.concat(chunks).subarray(0, max), response.headers["content-encoding"], max) };
  }
  return null;
}

/** Some servers compress unasked. What was cut off unpacks up to there; more than twice `max` is no answer. */
function unpack(bytes: Buffer, encoding: string | undefined, max: number) {
  const maxOutputLength = 2 * max;
  if (encoding === "gzip") return gunzipSync(bytes, { maxOutputLength, finishFlush: constants.Z_SYNC_FLUSH });
  if (encoding === "br") return brotliDecompressSync(bytes, { maxOutputLength, finishFlush: constants.BROTLI_OPERATION_FLUSH });
  return bytes;
}

/** The logo of a website, its square mark first (FR-008). Null: none, no answer, or a page on a shared site. */
export async function readLogo(website: string): Promise<{ type: LogoType; bytes: Buffer } | null> {
  const start = URL.parse(website);
  const own = (url: URL) => ownDomain(url.href) !== null || client.testHosts?.includes(url.hostname);
  if (!start || !own(start)) return null;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  // A name that is not there, a refused address, a broken certificate or answer: the same as no logo.
  const read = (url: URL, max: number, cut = false) => get(url, max, cut, signal).catch(() => null);
  const page = await read(start, MAX_PAGE_BYTES, true);
  // It may lead to a profile elsewhere.
  if (!page || !own(page.url)) return null;
  const { marks, logos, icons } = logoLinks(page.bytes.toString("utf8"), page.url);
  const image = async (url: URL) => {
    const answer = await read(url, MAX_LOGO_BYTES);
    const kind = answer && sniffImage(answer.bytes);
    return kind && { type: kind.type, side: kind.side, bytes: answer.bytes };
  };
  for (const url of marks.length ? marks : [new URL("/apple-touch-icon.png", page.url)]) {
    const mark = await image(url);
    if (mark && mark.side >= MARK_SIDE) return mark;
  }
  // The browser's icon: a mark when it holds a large one, otherwise better than nothing.
  const icon = await image(icons[0] ?? new URL("/favicon.ico", page.url));
  if (icon && icon.side >= MARK_SIDE) return icon;
  for (const url of logos) {
    const logo = await image(url);
    if (logo && logo.side >= ICON_SIDE / 2) return logo;
  }
  return icon && icon.side >= ICON_SIDE ? icon : null;
}
