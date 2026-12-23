import { describe, expect, it } from "vitest";
import { MAX_LOGO_BYTES, sniffImage } from "@/lib/logo/image";

const png = (w: number, h: number) => {
  const b = Buffer.alloc(40);
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(b);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};
const svg = (inside = "", ns = ' xmlns="http://www.w3.org/2000/svg"') => Buffer.from(`<?xml version="1.0"?>\n<!-- x --><svg${ns} viewBox="0 0 1 1">${inside}</svg>`);
const webp = (kind: string, write: (b: Buffer) => void) => {
  const b = Buffer.alloc(40);
  b.write("RIFF", 0);
  b.write("WEBP", 8);
  b.write(kind, 12);
  write(b);
  return b;
};

/** Two pictures, the second said to be 256 px. */
const icon = (second: Buffer) => {
  const b = Buffer.alloc(38 + 40);
  Buffer.from([0, 0, 1, 0, 2, 0, 16, 16]).copy(b);
  b.writeUInt32LE(38, 18);
  b.writeUInt32LE(16, 38 + 4);
  b.writeUInt32LE(b.length, 34);
  return Buffer.concat([b, second]);
};

describe("sniffImage", () => {
  it("knows each type and its shorter side by the bytes", () => {
    const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from([64, 0, 32, 0]), Buffer.alloc(10)]);
    const ico = icon(png(256, 256));
    // SOI, an APP0 segment of 16 bytes, then the frame header: 100 high, 300 wide.
    const jpeg = Buffer.concat([Buffer.from("ffd8ffe00010", "hex"), Buffer.alloc(14), Buffer.from("ffc00011080064012c03", "hex"), Buffer.alloc(8)]);
    expect(sniffImage(png(180, 120))).toEqual({ type: "image/png", side: 120 });
    expect(sniffImage(gif)).toEqual({ type: "image/gif", side: 32 });
    expect(sniffImage(ico)).toEqual({ type: "image/x-icon", side: 256 });
    expect(sniffImage(jpeg)).toEqual({ type: "image/jpeg", side: 100 });
    expect(sniffImage(webp("VP8X", (b) => (b.writeUIntLE(199, 24, 3), b.writeUIntLE(99, 27, 3))))).toEqual({ type: "image/webp", side: 100 });
    expect(sniffImage(webp("VP8L", (b) => b.writeUInt32LE(199 | (99 << 14), 21)))).toEqual({ type: "image/webp", side: 100 });
    expect(sniffImage(webp("VP8 ", (b) => (b.writeUInt16LE(200, 26), b.writeUInt16LE(100, 28))))).toEqual({ type: "image/webp", side: 100 });
    expect(sniffImage(svg())?.type).toBe("image/svg+xml");
  });

  it("refuses what is no image, too large, or cut short", () => {
    for (const bytes of [Buffer.alloc(0), Buffer.from("<!doctype html><html><svg xmlns='http://www.w3.org/2000/svg'></svg></html>"), Buffer.from("%PDF-1.7 and more text"), png(0, 10), png(5000, 100), png(10, 10).subarray(0, 18), icon(png(30_000, 30_000)), Buffer.concat([Buffer.from([0, 0, 1, 0, 21, 0]), Buffer.alloc(400)]), Buffer.from("ffd8ffe0", "hex"), Buffer.concat([png(10, 10), Buffer.alloc(MAX_LOGO_BYTES)])]) expect(sniffImage(bytes)).toBeNull();
  });

  it("takes an SVG of plain shapes, colours, classes and one cut-out", () => {
    expect(sniffImage(svg('<!-- Generator: Adobe Illustrator 27 --><title>Acme (Polska)</title><style>.a,.b{fill:#0a7}\n#c{fill:url(#d)}</style><defs><linearGradient id="d"><stop offset="1"/></linearGradient><clipPath id="e"><path d="M0 0h1v1z"/></clipPath></defs><g clip-path="url(#e)"><path class="a" transform="translate(1 1)" d="M0 0"/><circle id="c" r="1"/></g>'))?.type).toBe("image/svg+xml");
    expect(sniffImage(Buffer.from('\uFEFF<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<svg xmlns="http://www.w3.org/2000/svg"/>'))).not.toBeNull();
  });

  it("refuses an SVG that could do more, whatever it is called", () => {
    const names = ["use", "s:use", "ś:use", "USE", "pattern", "mask", "filter", "marker", "image", "feImage", "animate", "set", "script", "foreignObject", "text", "a", "svg:g"];
    const styles = ["x~*{x:y}", ".a .b{x:y}", "*{x:y}", "@import url(#a);", "@keyframes a{to{x:y}}", ".a{background:url(data:image/svg+xml;base64,AA)}", ".a{fill:red}.b", ".a{.b{fill:red}}", ".a{stroke-dasharray:1}", '.a{background:image-set("a.svg" 1x)}', ".a{background:-webkit-image-set(1)}", '.a{d:path("M0 0")}', ".a{fill:var(--a)}", ".a{\\66ilter:x}"];
    for (const bad of [
      ...names.map((name) => svg(`<${name} href="#a"/>`)),
      ...styles.map((css) => svg(`<style>${css}</style>`)),
      ...["<clipPath/><clipPath/>", `<clipPath/>${"<g/>".repeat(99)}`, '<path stroke-dasharray=".0001"/>', '<path style="filter:blur(9px)"/>', `<path style="d:path('M0 0')"/>`, '<path fill="url(https://evil.pl/a)"/>', "<style><![CDATA[*{x:y}]]></style>", "&#60;use/>", "<g/>".repeat(500), `<path d="${"M0 0".repeat(12_500)}"/>`].map((inside) => svg(inside)),
      svg("", ""),
      Buffer.from('<!DOCTYPE svg [<!ENTITY a "b">]><svg xmlns="http://www.w3.org/2000/svg"/>'),
      Buffer.from('<!DOCTYPE svg SYSTEM "<!--"><svg xmlns="http://www.w3.org/2000/svg"><use href="#a"/><!--x--> "><svg xmlns="http://www.w3.org/2000/svg"></svg></svg>'),
      Buffer.from('<?xml version="1.0"?><?xml-stylesheet href="a"?><svg xmlns="http://www.w3.org/2000/svg"/>'),
    ])
      expect(sniffImage(bad), bad.toString().slice(20, 160)).toBeNull();
  });
});
