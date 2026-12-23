import { expect, it } from "vitest";
import { logoLinks } from "@/lib/logo/page";

const base = new URL("https://acme.pl/pl/");
const links = (html: string) => Object.fromEntries(Object.entries(logoLinks(html, base)).map(([key, urls]) => [key, urls.map((u) => u.href)]));

it("puts drawings and big marks first, small icons last, and makes addresses absolute", () => {
  expect(
    links(`<head><link rel="icon" sizes="16x16 32x32" href="/16.png?a=1&amp;b=2"><link rel="shortcut icon" href="/favicon.ico?a=1&amp;b=2">
      <LINK REL='apple-touch-icon' HREF='touch.png'><link sizes="192x192" rel=icon href=//cdn.acme.pl/192.png>
      <link rel="icon" type="image/svg+xml" href="/mark.svg"><link rel="stylesheet" href="/logo.css"></head>`),
  ).toEqual({ marks: ["https://acme.pl/mark.svg", "https://cdn.acme.pl/192.png"], logos: [], icons: ["https://acme.pl/16.png?a=1&b=2"] });
});

it("reads the organisation's logo from JSON-LD, then the image that says it is the logo", () => {
  const ld = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
  const img = `<img src="/hero.jpg"><img class="partner-logo" src="/other.png"><img class="site-logo" src="data:image/gif;base64,R0" data-src="/header.png"><img src="/logo-2.png">`;
  for (const data of [{ "@type": "Organization", logo: "/ld.png" }, { "@graph": [{ "@type": "WebSite" }, { "@type": ["LocalBusiness", "Place"], logo: { "@type": "ImageObject", url: "/ld.png" } }] }, [null, { "@type": "Corporation", logo: [{ contentUrl: "/ld.png" }] }]])
    expect(links(ld(data) + img).logos).toEqual(["https://acme.pl/ld.png", "https://acme.pl/header.png"]);
  expect(links(`<header><img src="/hero.jpg"></header><img loading="lazy" class="logo" src="/late.png"><footer><img alt="Fund logo" src="/fund.png"></footer>`).logos).toEqual([]);
  expect(links(`${ld({ "@type": { toString: 1 } })}<script type="application/ld+json">${"[".repeat(100_000)}</script>`).logos).toEqual([]);
  expect(links(`<script type="application/ld+json">{broken</script>${ld({ "@type": "Product", logo: "/no.png" })}${ld(null)}${ld("x")}`).logos).toEqual([]);
});

it("leaves out addresses that are not of the web", () => {
  expect(links(`<link rel=apple-touch-icon href="data:image/png;base64,AA"><link rel=apple-touch-icon href="file:///etc/passwd"><link rel=apple-touch-icon href="http://[bad"><link rel=apple-touch-icon>`).marks).toEqual([]);
});

it("takes time in step with the page, whatever is in it", () => {
  const n = 512_000;
  const fill = (s: string) => s.repeat(Math.ceil(n / s.length)).slice(0, n);
  for (const page of [fill("<link "), fill("<link rel="), `<link ${fill(" ")}`, fill("<img src='"), fill('<script type="application/ld+json">'), fill("<link rel=icon href=a>"), fill('<img class="logo" src="a">'), fill(`<link ${" rel".repeat(900)}>`)]) {
    const start = performance.now();
    logoLinks(page, base);
    expect(performance.now() - start, page.slice(0, 40)).toBeLessThan(1_500);
  }
});
