// 018: where a page says its logo is. Tags are read without crossing `<` or `>`, so the time grows with the page alone (SR-006).
const TAG = /<(link|img|script)\b([^<>]{0,4000})>/gi;
const MAX_BLOCKS = 20;
/** Drawings without a size are as good as a big icon. */
const SVG_SIZE = 300;

function attribute(tag: string, name: string) {
  const found = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"']+))`, "i").exec(tag);
  return (found?.[1] ?? found?.[2] ?? found?.[3] ?? "").replace(/&amp;/g, "&").trim();
}

/** `logo` of the organisation in a JSON-LD block, wherever the block keeps it. */
function organisationLogo(json: string): string | undefined {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return;
  }
  const nodes = [data].flat().flatMap((n) => [n, ...[(n as { "@graph"?: unknown } | null)?.["@graph"] ?? []].flat()]) as ({ "@type"?: unknown; logo?: unknown } | null)[];
  for (const node of nodes) {
    const types = [node?.["@type"]].flat().filter((type) => typeof type === "string");
    if (!node || !types.some((type) => /Organization|Business|Corporation|Store/.test(type))) continue;
    const logo = [node.logo].flat()[0] as string | { url?: unknown; contentUrl?: unknown } | undefined;
    const url = typeof logo === "string" ? logo : (logo?.url ?? logo?.contentUrl);
    if (typeof url === "string") return url;
  }
}

/** Square marks (best first), then the logos a page shows, then icons too small to be sure of; absolute addresses. */
export function logoLinks(html: string, base: URL): { marks: URL[]; logos: URL[]; icons: URL[] } {
  const marks: { href: string; size: number }[] = [];
  const [stated, shown, icons]: string[][] = [[], [], []];
  let blocks = 0;
  // A logo further down, or loaded late, is mostly somebody else's: a partner, a fund.
  const header = html.search(/<\/header>/i);
  for (const { 1: name, 2: tag, index, 0: whole } of html.matchAll(TAG)) {
    if (name.toLowerCase() === "link") {
      const rel = attribute(tag, "rel").toLowerCase().split(/\s+/);
      const href = attribute(tag, "href");
      const size = Math.max(0, ...(attribute(tag, "sizes").match(/\d+/g) ?? []).map(Number));
      const svg = attribute(tag, "type").includes("svg") || /\.svg(\?|$)/i.test(href);
      if (rel.includes("apple-touch-icon") || rel.includes("apple-touch-icon-precomposed")) marks.push({ href, size: size || 180 });
      else if (rel.includes("icon") && (svg || size >= 48)) marks.push({ href, size: svg ? SVG_SIZE : size });
      else if (rel.includes("icon")) icons.push(href);
    } else if (name.toLowerCase() === "script") {
      if (!/ld\+json/i.test(attribute(tag, "type")) || ++blocks > MAX_BLOCKS) continue;
      const from = index + whole.length;
      const logo = organisationLogo(html.slice(from, html.indexOf("</", from)));
      if (logo) stated.push(logo);
    } else if ((header < 0 || index < header) && ["class", "id", "alt", "src"].some((a) => /logo/i.test(attribute(tag, a))) && !/partner|client|klient|loading=["']?lazy/i.test(tag)) {
      const src = [attribute(tag, "src"), attribute(tag, "data-src")].find((s) => s && !s.startsWith("data:"));
      if (src) shown.push(src);
    }
  }
  // Only as many as are asked for: a page may name thousands.
  const absolute = (hrefs: string[], most: number) => {
    const urls = new Map<string, URL>();
    for (const href of hrefs) {
      const url = href ? URL.parse(href, base) : null;
      if (url?.protocol === "https:" || url?.protocol === "http:") urls.set(url.href, url);
      if (urls.size === most) break;
    }
    return [...urls.values()];
  };
  return { marks: absolute(marks.sort((a, b) => b.size - a.size).map((m) => m.href), 2), logos: [...absolute(stated, 1), ...absolute(shown, 1)], icons: absolute(icons, 1) };
}
