import { execFileSync } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { type Browser, type BrowserContextOptions, test as base, expect, type Locator, type Page } from "@playwright/test";

export { expect };

export type Member = { email: string; name: string; password: string };

// Locally there is no proxy, so each browser context gets its own client address for the sign-in rate limiter.
const clientIp = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

export const test = base.extend({
  context: async ({ context }, provide) => {
    await context.setExtraHTTPHeaders({ "x-forwarded-for": clientIp() });
    await provide(context);
  },
});

export async function newUserPage(browser: Browser, options: BrowserContextOptions = {}): Promise<Page> {
  const context = await browser.newContext({ ...options, extraHTTPHeaders: { "x-forwarded-for": clientIp(), ...options.extraHTTPHeaders } });
  return context.newPage();
}

export const uniqueEmail = (label: string) => `${label}.${Date.now()}.${randomBytes(3).toString("hex")}@example.com`;
export const newPassword = () => `e2e-${randomBytes(15).toString("base64url")}`;

/** Seeds a member through the same CLI an operator uses (password on stdin). */
export function createMember(label: string, name = `${label[0].toUpperCase()}${label.slice(1)} ${randomBytes(2).toString("hex")}`): Member {
  const member = { email: uniqueEmail(label), name, password: newPassword() };
  execFileSync(
    "docker",
    ["compose", "exec", "-T", "web", "node", "cli.mjs", "create-member", "--email", member.email, "--name", member.name, "--password-stdin"],
    { input: `${member.password}\n`, stdio: ["pipe", "ignore", "inherit"] },
  );
  return member;
}

const passwords = new WeakMap<Page, string>();
/** Fills "Your Hydrophone password" in `form` with the password of the member signed in on `page`. */
export const fillOwnPassword = (page: Page, form: Locator) => form.getByLabel(/^(Your Hydrophone password|Twoje hasło do Hydrophone)$/).fill(passwords.get(page)!);

/** Opens the form of something there is one of (a provider's key, the mail server): a saved one shows no field. */
export async function openSaved(card: Locator) {
  const change = card.getByRole("button", { name: /^(Change|Zmień): / });
  await expect(async () => {
    if (await change.isVisible()) await change.click({ timeout: 1_000 });
    await expect(card.locator('input[type="password"]').first()).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

/** Signs in and, unless a failure is expected, waits until the app has left the sign-in page. */
export async function signIn(page: Page, member: Pick<Member, "email" | "password">, { path = "/sign-in", expectSuccess = true } = {}) {
  await page.goto(path);
  // Language-independent selectors: the same helper serves Polish and English runs.
  await page.locator("#email").fill(member.email);
  await page.locator("#password").fill(member.password);
  passwords.set(page, member.password);
  await page.locator('form button[type="submit"]').click();
  if (expectSuccess) await expect(page).not.toHaveURL(/\/sign-in/);
}

/** The form's own message (Next.js also renders an empty role=alert route announcer). */
export const formAlert = (page: Page) => page.locator("form").getByRole("alert");

/** Signed in as `name`: the home page is open and the account menu names the member. */
export async function expectSignedIn(page: Page, name: string) {
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
  await expect(page.getByRole("button", { name: `Account menu: ${name}` })).toBeVisible();
}

export async function signOut(page: Page) {
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in/);
}

/** Runs SQL in the compose database, for seeding volumes the UI would take minutes to create. */
export function sql(query: string) {
  return execFileSync("docker", ["compose", "exec", "-T", "db", "psql", "-U", "hydrophone", "-d", "hydrophone", "-v", "ON_ERROR_STOP=1", "-qAt"], { input: query, encoding: "utf8" });
}

export const tag = () => randomBytes(3).toString("hex");

/** The fake providers' host address (compose.dev.yaml); a parallel stack on other ports sets FAKE_AI_URL. */
export const FAKE_AI = process.env.FAKE_AI_URL ?? "http://localhost:3006";

/** 008: an active pipeline's id by name, and the id of one of its active stages ("Sprzedaż" is the seeded one). */
export const pipelineId = (name = "Sprzedaż") => sql(`select id from pipeline where name = '${name}' and archived_at is null;`).trim();
export const stageId = (name: string, pipeline = "Sprzedaż") =>
  sql(`select s.id from pipeline_stage s join pipeline p on p.id = s.pipeline_id where p.name = '${pipeline}' and s.name = '${name}' and p.archived_at is null and s.archived_at is null;`).trim();

/**
 * A toast by its text: the visible item in the notifications region. Radix's `role="status"` copy is only an
 * announcement that lives about a second, so a slow page can miss it.
 */
export const toast = (page: Page, text: string | RegExp) =>
  page.getByRole("region", { name: /^(Notifications|Powiadomienia)/ }).getByRole("listitem").filter({ hasText: text });

/**
 * WCAG 2.1 AA violations of the page once its entrance animations have finished: axe measures contrast on what is
 * painted, and content fading in (`animate-enter` starts at 40% opacity) reads as low contrast. Endless decorative
 * loops (`animate-float`, `animate-live`) never finish and are not waited for.
 */
export async function wcagViolations(page: Page) {
  // Late or staggered entrances (deal cards) then finish at once instead of being measured mid-fade.
  await page.emulateMedia({ reducedMotion: "reduce" });
  // A live filter still loading dims its results to 60% (LiveFilterForm's data-pending): measure the settled view.
  await page.waitForFunction(() => !document.querySelector("[data-pending]"));
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
  );
  // A refresh right after a save swaps the document's title: for a moment there is none.
  await expect(page).toHaveTitle(/./);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  return violations;
}

/** A board card's move: its "Stage of …" menu, then the stage (008's select became a radio menu on the card). */
export async function moveTo(card: Locator, label: string, stage: string) {
  await card.getByRole("button", { name: label }).click();
  await card.page().getByRole("menuitemradio", { name: stage, exact: true }).click();
}

/** The height a finger can hit: DS controls keep a small look and reach 44 px through their ::after (owner #38.1). */
export const hitHeight = (control: Locator) =>
  control.evaluate((el) => Math.max(el.getBoundingClientRect().height, Number.parseFloat(getComputedStyle(el, "::after").height) || 0));

/**
 * Picks an option of a DS Select (the app has no native selects, DESIGN.md §10): opens the trigger and clicks the option
 * whose text or posted value (`data-value`) is `option`, like Playwright's `selectOption` did on a native select.
 */
export async function choose(trigger: Locator, option: string) {
  const page = trigger.page();
  const list = page.getByRole("listbox");
  const item = list.getByRole("option", { name: option, exact: true }).or(list.locator(`[role="option"][data-value="${option}"]`)).first();
  // Something that loads above an open list moves it out of view, where the page does not scroll: closed and opened again.
  await expect(async () => {
    if (!(await list.isVisible())) await trigger.click();
    await item.click({ timeout: 5_000 }).catch(async (error: unknown) => {
      await page.keyboard.press("Escape");
      throw error;
    });
  }).toPass({ timeout: 30_000 });
  // The list closes; an inline select may save at once and take its trigger with it.
  await expect(list).toBeHidden();
}

/**
 * Presses `target`, waits until it is gone and presses the same spot at once, whatever is there now: what an impatient
 * second click does. It has to do nothing.
 */
export async function pressTwice(page: Page, target: Locator) {
  // In the middle: at the bottom the voice dock lies over the page and would take the press.
  await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const box = (await target.boundingBox())!;
  const spot = [box.x + box.width / 2, box.y + box.height / 2] as const;
  const pressed = (await target.elementHandle())!;
  await page.mouse.click(...spot);
  await pressed.waitForElementState("hidden");
  await page.mouse.click(...spot);
  // And two more within a few milliseconds, as from a worn mouse button.
  await page.evaluate(([clientX, clientY]) => {
    for (let i = 0; i < 2; i++) document.elementFromPoint(clientX, clientY)?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX, clientY }));
  }, spot);
  // Longer than any guard holds, so that a press that did get through has shown its effect.
  await page.waitForTimeout(1_000);
}
