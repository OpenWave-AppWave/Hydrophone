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
