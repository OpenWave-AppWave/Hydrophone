import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { client } from "@/lib/connect/peer";
import { readLogo } from "@/lib/logo/fetch";

vi.hoisted(() => {
  process.env.OCEAN_TEST_HOSTS = "localhost";
  process.env.BETTER_AUTH_URL = "http://localhost:3003";
});

const png = (side: number) => {
  const b = Buffer.alloc(64);
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(b);
  b.writeUInt32BE(side, 16);
  b.writeUInt32BE(side, 20);
  return b;
};
let pages: Record<string, RequestListener | string | Buffer>;
let asked: string[];
let site: string;
const server = createServer((req, res) => {
  asked.push(req.url!);
  const page = pages[req.url!];
  if (typeof page === "function") return page(req, res);
  res.writeHead(page ? 200 : 404).end(page);
});
beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, "localhost", done));
  site = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterAll(() => (server.closeAllConnections(), server.close()));
beforeEach(() => {
  pages = {};
  asked = [];
  vi.restoreAllMocks();
});
const side = async (path = "/") => (await readLogo(site + path))?.bytes.readUInt32BE(16);

it("takes the square mark; a mark too small gives way to the header's logo, and that to an icon", async () => {
  pages = { "/": `<link rel="apple-touch-icon" href="/touch.png"><img class="logo" src="/logo.png">`, "/touch.png": png(180), "/logo.png": png(60), "/favicon.ico": png(32) };
  expect(await side()).toBe(180);
  expect(asked).toEqual(["/", "/touch.png"]);
  pages["/touch.png"] = png(20);
  expect(await side()).toBe(60);
  pages["/logo.png"] = "<html>not here</html>";
  expect(await side()).toBe(32);
  // A large browser icon is a square mark too.
  Object.assign(pages, { "/logo.png": png(60), "/favicon.ico": png(64) });
  expect(await side()).toBe(64);
  delete pages["/logo.png"];
  delete pages["/favicon.ico"];
  expect(await side()).toBeUndefined();
});

it("asks for the usual mark when the page names none, from where the redirects ended", async () => {
  pages = { "/": (_, res) => res.writeHead(302, { location: "/pl/" }).end(), "/pl/": "<html>", "/apple-touch-icon.png": png(120) };
  expect(await side()).toBe(120);
});

it("every address on the way is checked: a redirect or an image inside the network is not asked for", async () => {
  const resolve = vi.spyOn(client, "resolvePublicHost").mockRejectedValue(Object.assign(new Error(), { code: "address_not_allowed" }));
  pages = { "/": (_, res) => res.writeHead(302, { location: "http://intranet.example/" }).end(), "/img": `<link rel="apple-touch-icon" href="http://metadata.example/latest"><link rel="apple-touch-icon" href="http://127.0.0.1:5432/">`, "/loop": (_, res) => res.writeHead(302, { location: "/loop" }).end(), "/file": (_, res) => res.writeHead(302, { location: "file:///etc/passwd" }).end() };
  expect(await side()).toBeUndefined();
  expect(resolve.mock.calls).toEqual([["intranet.example"]]);
  expect(await side("/img")).toBeUndefined();
  expect(resolve.mock.calls.slice(1)).toEqual([["metadata.example"]]);
  asked = [];
  expect(await side("/loop")).toBeUndefined();
  expect(asked).toHaveLength(5);
  expect(await side("/file")).toBeUndefined();
});

it("reads the start of an endless page, and no endless or exploding image", async () => {
  const endless = (start: string): RequestListener => (_, res) => {
    res.writeHead(200).write(start);
    const more = () => {
      while (res.write(Buffer.alloc(65_536, 32)));
      res.once("drain", more);
    };
    more();
  };
  pages = { "/": endless(`<link rel="apple-touch-icon" href="/touch.png">`), "/touch.png": png(180) };
  expect(await side()).toBe(180);
  pages["/touch.png"] = endless("\x89PNG");
  expect(await side()).toBeUndefined();
  pages["/touch.png"] = (_, res) => res.writeHead(200, { "content-encoding": "gzip" }).end(gzipSync(Buffer.alloc(50_000_000)));
  expect(await side()).toBeUndefined();
  pages["/touch.png"] = (_, res) => res.writeHead(200, { "content-encoding": "gzip" }).end(gzipSync(png(100)));
  expect(await side()).toBe(100);
});

it("a page on a shared site, an address or a bare name is not asked for", async () => {
  const resolve = vi.spyOn(client, "resolvePublicHost").mockRejectedValue(new Error());
  for (const website of ["https://www.facebook.com/acme", "https://pl.linkedin.com/company/acme", "http://10.0.0.1/", "http://intranet/", "nonsense"]) expect(await readLogo(website)).toBeNull();
  expect(resolve).not.toHaveBeenCalled();
  // Nor is one the company's site leads to, once there.
  pages = { "/": (_, res) => res.writeHead(302, { location: "/long" + "x".repeat(3_000) }).end() };
  expect(await side()).toBeUndefined();
  expect(asked).toEqual(["/"]);
  expect(await readLogo("https://acme.pl")).toBeNull();
  expect(resolve).toHaveBeenCalledOnce();
});

it("a server that never answers holds it for eight seconds at most", async () => {
  pages = { "/": () => undefined };
  const start = Date.now();
  expect(await side()).toBeUndefined();
  expect(Date.now() - start).toBeLessThan(10_000);
}, 15_000);
