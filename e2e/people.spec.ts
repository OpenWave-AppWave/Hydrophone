import { createMember, expect, newUserPage, signIn, sql, tag, test, toast } from "./fixtures";

test("add a person, find them by part of the name, open and edit them", async ({ page }) => {
  await signIn(page, createMember("people"));
  const t = tag();
  await page.goto("/people");
  await page.getByRole("link", { name: "Add person" }).first().click();
  await page.getByLabel("First name").fill("Łukasz");
  await page.getByLabel("Last name").fill(`Nowak${t}`);
  await page.getByLabel("Email").fill(`lukasz.${t}@firma.pl`);
  await page.getByRole("button", { name: "Add person" }).click();
  await expect(toast(page, `Łukasz Nowak${t} added`)).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: `Łukasz Nowak${t}` })).toBeVisible();

  await page.getByRole("link", { name: "People", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search people" }).fill(`łukasz nowak${t}`);
  await expect(page).toHaveURL(new RegExp(`q=%C5%82ukasz\\+nowak${t}`));
  await expect(page.getByText("1 person", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: `Łukasz Nowak${t}` }).click();

  await page.getByRole("link", { name: "Edit person" }).click();
  // The record page has its own "Add Phone" (016): fill only once the form is open.
  await expect(page).toHaveURL(/\/edit$/);
  await page.getByLabel("Phone").fill("+48 600 100 200");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(toast(page, "Changes saved")).toBeVisible();
  await expect(page.getByRole("link", { name: "+48 600 100 200" })).toBeVisible();
  await page.goto(`/people?q=nowak${t}`);
  await expect(page.getByRole("row", { name: new RegExp(`Nowak${t}`) })).toContainText("+48 600 100 200");
});

test("a first name is enough; an email taken in another case is refused with a link to its owner", async ({ page }) => {
  await signIn(page, createMember("peopledup"));
  const t = tag();
  await page.goto("/people/new");
  await page.getByRole("button", { name: "Add person" }).click();
  await expect(page.getByText("Fill in this field.")).toBeVisible();

  await page.getByLabel("First name").fill(`Ania${t}`);
  await page.getByLabel("Email").fill(`a.${t}@firma.pl`);
  await page.getByRole("button", { name: "Add person" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Ania${t}` })).toBeVisible();
  const ownerUrl = page.url();

  await page.goto("/people/new");
  await page.getByLabel("First name").fill(`Basia${t}`);
  await page.getByLabel("Email").fill(` A.${t}@Firma.pl `);
  await page.getByRole("button", { name: "Add person" }).click();
  await expect(page.getByText(`This email already belongs to Ania${t}.`)).toBeVisible();
  await expect(page).toHaveURL(/\/people\/new$/);
  await page.getByRole("link", { name: `Open Ania${t}` }).click();
  await expect(page).toHaveURL(ownerUrl);
  await page.goto(`/people?q=basia${t}`);
  await expect(page.getByRole("heading", { name: "No people match this search" })).toBeVisible();
});

test("search is live, in the URL, and pages by 50", async ({ page }) => {
  const t = tag();
  sql(`insert into person (first_name, last_name) select 'Seed', 'Nowak${t}-' || i from generate_series(1, 120) i;`);
  await signIn(page, createMember("peoplepage"));
  await page.goto("/people");
  await expect(page.getByRole("button", { name: /search|apply/i })).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Search people" }).fill(`nowak${t}-`);
  await expect(page).toHaveURL(new RegExp(`\\?q=nowak${t}-$`));
  await expect(page.getByText("120 people")).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(50);
  await page.getByRole("link", { name: "Next page" }).click();
  await expect(page.getByText("Page 2 of 3")).toBeVisible();
  await page.getByRole("link", { name: "Next page" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(20);
  await expect(page).toHaveURL(new RegExp(`q=nowak${t}-&page=3`));
  // Wildcards match literally.
  await page.goto(`/people?q=${encodeURIComponent(`nowak${t}%`)}`);
  await expect(page.getByRole("heading", { name: "No people match this search" })).toBeVisible();
});

test("notes: empty is refused, newest first with author, delete with Undo, any member may delete", async ({ page, browser }) => {
  const author = createMember("noteauthor");
  await signIn(page, author);
  const t = tag();
  await page.goto("/people/new");
  await page.getByLabel("First name").fill(`Notowany${t}`);
  await page.getByRole("button", { name: "Add person" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Notowany${t}` })).toBeVisible();
  const personUrl = page.url();

  const timeline = page.getByRole("region", { name: "Timeline" });
  await timeline.getByRole("button", { name: "Add note" }).click();
  await expect(timeline.getByText("A note needs text.")).toBeVisible();
  await expect(timeline.getByRole("heading", { name: "No notes yet" })).toBeVisible();

  await page.getByLabel("New note").fill("Called, wants an offer by Friday");
  await timeline.getByRole("button", { name: "Add note" }).click();
  await expect(toast(page, "Note added")).toBeVisible();
  await page.getByLabel("New note").fill("Sent the offer");
  await timeline.getByRole("button", { name: "Add note" }).click();
  const notes = timeline.getByRole("listitem");
  await expect(notes).toHaveCount(2);
  await expect(notes.first()).toContainText("Sent the offer");
  await expect(notes.first()).toContainText(author.name);

  await notes.first().getByRole("button", { name: /^Delete note by/ }).click();
  await expect(notes).toHaveCount(1);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(toast(page, "Note restored")).toBeVisible();
  await expect(notes).toHaveCount(2);
  await expect(notes.first()).toContainText("Sent the offer");

  const other = await newUserPage(browser);
  await signIn(other, createMember("noteother"));
  await other.goto(personUrl);
  const otherNotes = other.getByRole("region", { name: "Timeline" }).getByRole("listitem");
  await expect(otherNotes.first()).toContainText(author.name);
  await otherNotes.first().getByRole("button", { name: /^Delete note by/ }).click();
  await expect(otherNotes).toHaveCount(1);
  // The note leaves the list at once; the toast comes when the server has deleted it. Reloading earlier races it.
  await expect(toast(other, "Note deleted")).toBeVisible();
  await other.reload();
  await expect(otherNotes).toHaveCount(1);
});

test("deleting a person asks first, names them, and removes their notes", async ({ page }) => {
  await signIn(page, createMember("peopledel"));
  const t = tag();
  await page.goto("/people/new");
  await page.getByLabel("First name").fill(`Usuwany${t}`);
  await page.getByRole("button", { name: "Add person" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Usuwany${t}` })).toBeVisible();
  const personUrl = page.url();
  await page.getByLabel("New note").fill("To be deleted");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByText("To be deleted")).toBeVisible();

  await page.getByRole("button", { name: "Delete person" }).click();
  const dialog = page.getByRole("alertdialog", { name: `Delete Usuwany${t}?` });
  await dialog.getByRole("button", { name: "Delete person" }).click();
  await expect(toast(page, `Usuwany${t} deleted`)).toBeVisible();
  await expect(page).toHaveURL(/\/people$/);
  expect(sql(`select count(*) from note where body = 'To be deleted' and person_id = '${personUrl.split("/").pop()}';`).trim()).toBe("0");
  // The page streams behind a skeleton, so the status is already 200: the not-found page is what shows.
  for (const url of [personUrl, "/people/not-a-uuid"]) {
    await page.goto(url);
    await expect(page.getByText("This page could not be found.")).toBeVisible();
  }
});
