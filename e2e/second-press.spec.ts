import { createMember, expect, pressTwice, signIn, sql, tag, test, toast, uniqueEmail } from "./fixtures";

// SteadyList (src/components/steady-list.tsx): the second click of a double click must not reach the row that has just
// moved up. The recorder's part is in voice-notes.spec.ts, the proposals' in proposals.spec.ts.
test("a second press never completes the next task nor deletes the next note, and later presses work", async ({ page }) => {
  test.setTimeout(60_000);
  const t = tag();
  const member = createMember("secondpress");
  const memberId = `(select id from "user" where email = '${member.email}')`;
  const person = sql(`insert into person (first_name, last_name) values ('Dwa', 'Kliknięcia ${t}') returning id;`).trim();
  for (const i of [1, 2, 3]) {
    sql(`insert into note (person_id, body, author_id) values ('${person}', 'Notatka ${i} ${t}', ${memberId});`);
    sql(`insert into task (title, person_id, assignee_id, created_by_id, due_date) values ('Zadanie ${i} ${t}', '${person}', ${memberId}, ${memberId}, current_date);`);
  }
  const done = () => sql(`select count(*) from task where person_id = '${person}' and done_at is not null;`).trim();
  const notes = () => sql(`select count(*) from note where person_id = '${person}' and kind = 'note';`).trim();
  await signIn(page, member);

  for (const [path, expected] of [["/tasks", "1"], ["/", "2"]]) {
    await page.goto(path);
    await pressTwice(page, page.getByRole("checkbox", { name: new RegExp(`Zadanie \\d ${t}`) }).first());
    expect(done()).toBe(expected);
  }

  // Another task ticked right after, at the edge of its 44 px label on a phone, is meant.
  for (const i of [4, 5, 6]) sql(`insert into task (title, person_id, assignee_id, created_by_id, due_date) values ('Zadanie ${i} ${t}', '${person}', ${memberId}, ${memberId}, current_date);`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const boxes = page.getByRole("checkbox", { name: new RegExp(`Zadanie \\d ${t}`) });
  await expect(boxes).toHaveCount(4);
  const [gone, meant] = [boxes.first(), boxes.last().locator("xpath=..")];
  const pressed = (await gone.elementHandle())!;
  await gone.click();
  await pressed.waitForElementState("hidden");
  await meant.click({ position: { x: 4, y: 4 } });
  await expect.poll(done).toBe("4");
  // A form closed in a row (its Cancel pressed twice) moves the rows as well: here it lies right over a box. First the
  // time after the last row that left runs out, or that one would hold the click back.
  await expect(boxes).toHaveCount(2);
  await page.waitForTimeout(1_000);
  const under = (await boxes.first().boundingBox())!;
  await boxes.first().evaluate((input, { x, y, width, height }) => {
    const form = document.createElement("form");
    form.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:${width}px;height:${height}px`;
    form.onclick = () => form.remove();
    form.id = "over";
    input.closest("li")!.append(form);
  }, under);
  await page.mouse.click(under.x + under.width / 2, under.y + under.height / 2);
  await expect(page.locator("#over")).toHaveCount(0);
  // A click without a place, as hidden boxes of the select lists send, does not make it forget where the last one was.
  await boxes.last().evaluate((input) => input.closest("li")!.dispatchEvent(new Event("click", { bubbles: true })));
  await page.mouse.click(under.x + under.width / 2, under.y + under.height / 2);
  await page.waitForTimeout(1_000);
  expect(done()).toBe("4");
  // A label passes its click on to its box on the same spot, which here looks like a second one: also without a real press.
  const [going, box] = [(await boxes.first().elementHandle())!, boxes.last()];
  await boxes.first().click();
  await going.waitForElementState("hidden");
  await box.evaluate((input: HTMLInputElement) => {
    const label = input.closest("label")!;
    const { x, y } = label.getBoundingClientRect();
    const click = () => new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX: x + 4, clientY: y + 4 });
    label.addEventListener("click", (event) => event.target === label && event.preventDefault(), { once: true });
    label.dispatchEvent(click());
    input.dispatchEvent(click());
  });
  await expect.poll(done).toBe("6");
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.goto(`/people/${person}`);
  const bins = page.getByRole("region", { name: "Timeline" }).getByRole("button", { name: /^Delete note/ });
  await expect(bins).toHaveCount(3);
  await pressTwice(page, bins.first());
  expect(notes()).toBe("2");
  // The guard passes by itself: the next deliberate press on the same spot works.
  await bins.first().click();
  await expect(bins).toHaveCount(1);
  await expect.poll(notes).toBe("1");

  // A worn mouse button: the first click is meant and its row leaves at once, the second comes 5 ms later.
  for (const i of [4, 5]) sql(`insert into note (person_id, body, author_id) values ('${person}', 'Notatka ${i} ${t}', ${memberId});`);
  await page.reload();
  await expect(bins).toHaveCount(3);
  await bins.first().evaluate(async (bin) => {
    bin.scrollIntoView({ block: "center" });
    const at = bin.getBoundingClientRect();
    const [clientX, clientY] = [at.x + at.width / 2, at.y + at.height / 2];
    const click = () => document.elementFromPoint(clientX, clientY)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX, clientY }));
    click();
    await new Promise((done) => setTimeout(done, 5));
    click();
  });
  await page.waitForTimeout(1_000);
  expect(notes()).toBe("2");
});

test("revoking an invite asks first and a double click does not answer the question", async ({ page }) => {
  const owner = createMember("revokeasks");
  const emails = ["a", "b"].map((n) => uniqueEmail(`revoke${n}`));
  for (const email of emails) sql(`insert into invite (email, token_hash, created_by_id, expires_at) values ('${email}', '${email}', (select id from "user" where email = '${owner.email}'), now() + interval '1 day');`);
  const open = () => sql(`select count(*) from invite where email in ('${emails.join("', '")}') and revoked_at is null;`).trim();
  await signIn(page, owner);
  await page.goto("/team");
  const revoke = page.getByRole("button", { name: `Revoke invite for ${emails[0]}` });
  const question = page.getByRole("alertdialog", { name: `Revoke the invite for ${emails[0]}?` });
  await revoke.dblclick({ delay: 50 });
  await expect(question).toContainText("cannot be undone");
  expect(open()).toBe("2");
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(question).toHaveCount(0);

  // From the keyboard the focus starts on Cancel.
  await revoke.press("Enter");
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke invite" }).click();
  await expect(toast(page, "Invite revoked")).toBeVisible();
  await expect(revoke).toHaveCount(0);
  expect(open()).toBe("1");
});
