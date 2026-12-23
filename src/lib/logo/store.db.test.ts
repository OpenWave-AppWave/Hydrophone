import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import { company, companyLogo } from "@/db/schema";
import { createCompany, deleteCompany, getCompany, updateCompany } from "@/lib/companies";
import { db } from "@/lib/db";
import { forgetLogo, logoFile, refreshLogos, setLogo } from "@/lib/logo/store";
import { createMember } from "@/lib/team";

const drawing = (id: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><!-- ${id} --></svg>`);
const found = (id: string) => ({ type: "image/svg+xml" as const, bytes: drawing(id) });
let asked: string[];
let answer: (website: string) => ReturnType<typeof found> | null;
const run = () => refreshLogos(async (website) => (asked.push(website), answer(website)));
const shown = async (id: string) => (await logoFile(id))?.image.toString();
const save = (id: string, website: string | null) => updateCompany(id, { name: "Firma", website, phone: null, city: null });
const later = (id: string) => db.update(companyLogo).set({ updatedAt: sql`now() - interval '25 hours'` }).where(eq(companyLogo.companyId, id));

async function newCompany(website: string | null) {
  const tag = randomBytes(6).toString("hex");
  const made = await createMember(`logo.${tag}@db-test.example`, "Logo", `db-test-${tag}${tag}`);
  if (!made.ok) throw new Error(made.error);
  return createCompany(made.userId, { name: "Firma", website, phone: null, city: null });
}
beforeEach(async () => {
  // Other tests' companies have websites too.
  await db.update(company).set({ website: null });
  asked = [];
  answer = (website) => found(website);
});

it("reads the logo of every company with a website once, and again only when the website changes", async () => {
  const [id, without] = [await newCompany("https://a.pl"), await newCompany(null)];
  const before = (await getCompany(id))!;
  expect(before).toMatchObject({ logo: null, logoDue: true });
  expect(await getCompany(without)).toMatchObject({ logo: null, logoDue: false });
  expect(await run()).toEqual({ read: 1, found: 1 });
  expect(await shown(id)).toBe(drawing("https://a.pl").toString());
  // Not a change of the company (FR-013).
  expect(await getCompany(id)).toMatchObject({ logo: expect.stringMatching(/^[0-9a-f]{16}$/), logoDue: false, updatedAt: before.updatedAt });
  expect(await run()).toEqual({ read: 0, found: 0 });
  await save(id, "https://b.pl");
  // The old site's logo is not the company's any more.
  expect(await getCompany(id)).toMatchObject({ logo: null, logoDue: true });
  await run();
  expect(asked).toEqual(["https://a.pl", "https://b.pl"]);
  await save(id, null);
  expect(await getCompany(id)).toMatchObject({ logo: null, logoDue: false });
  expect(await shown(id)).toBeUndefined();
});

it("a site without a logo is asked three times, a day apart, and a new site afresh", async () => {
  const id = await newCompany("https://a.pl");
  answer = () => null;
  for (let i = 0; i < 5; i++) {
    await run();
    await run();
    await later(id);
  }
  expect(asked).toHaveLength(3);
  await save(id, "https://b.pl");
  await run();
  await later(id);
  answer = found;
  await run();
  expect(asked).toHaveLength(5);
  expect(await shown(id)).toBeDefined();
});

it("a member's logo or removal stays, whatever the website does, until they ask for the website's", async () => {
  const id = await newCompany("https://a.pl");
  expect(await setLogo(id, drawing("mine"))).toEqual({ ok: true });
  await save(id, "https://b.pl");
  await run();
  expect(await shown(id)).toBe(drawing("mine").toString());
  await setLogo(id, null);
  await save(id, "https://c.pl");
  await run();
  expect([await shown(id), asked]).toEqual([undefined, []]);
  await forgetLogo(id);
  await run();
  expect(await shown(id)).toBe(drawing("https://c.pl").toString());
});

it("what happens while a site is read counts: a member's upload, another website, a deleted company", async () => {
  const [mine, moved, gone] = [await newCompany("https://a.pl"), await newCompany("https://b.pl"), await newCompany("https://c.pl")];
  await refreshLogos(async (website) => {
    if (website === "https://a.pl") await setLogo(mine, drawing("mine"));
    if (website === "https://b.pl") await save(moved, "https://new.pl");
    if (website === "https://c.pl") await deleteCompany(gone);
    return found("late");
  });
  expect(await shown(mine)).toBe(drawing("mine").toString());
  expect(await getCompany(moved)).toMatchObject({ logo: null, logoDue: true });
  expect(await db.$count(companyLogo, eq(companyLogo.companyId, gone))).toBe(0);
});

it("keeps images only, and only for a company there is", async () => {
  const id = await newCompany(null);
  expect(await setLogo(id, Buffer.from("<html>"))).toEqual({ ok: false, error: "logo_unsupported" });
  expect(await setLogo(id, Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><use href="#a"/></svg>`))).toEqual({ ok: false, error: "logo_svg" });
  expect(await setLogo(id, Buffer.alloc(500_001))).toEqual({ ok: false, error: "logo_too_large" });
  expect(await setLogo("00000000-0000-4000-8000-000000000000", drawing("x"))).toEqual({ ok: false, error: "not_found" });
});

it("a reading that fails counts as one, and new companies come before the ones tried", async () => {
  const old = await Promise.all(Array.from({ length: 10 }, (_, i) => newCompany(`https://old${i}.pl`)));
  expect(await refreshLogos(() => Promise.reject(new Error("odd page")))).toEqual({ read: 10, found: 0 });
  await Promise.all(old.map(later));
  await newCompany("https://new.pl");
  await run();
  expect(asked).toHaveLength(10);
  expect(asked).toContain("https://new.pl");
});

it("a slow site does not hold up the others", async () => {
  const slow = await newCompany("https://slow.pl");
  const ids = await Promise.all(Array.from({ length: 9 }, (_, i) => newCompany(`https://s${i}.pl`)));
  let release = () => {};
  const waiting = refreshLogos(async (website) => (website === "https://slow.pl" && (await new Promise<void>((done) => (release = done))), found(website)));
  await expect.poll(async () => (await Promise.all(ids.map(shown))).filter(Boolean).length).toBe(9);
  release();
  expect(await waiting).toEqual({ read: 10, found: 10 });
  expect(await shown(slow)).toBeDefined();
});
