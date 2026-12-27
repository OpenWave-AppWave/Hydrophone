import { choose, createMember, expect, newUserPage, pipelineId, signIn, sql, stageId, tag, test, toast, type Member, openSaved } from "./fixtures";
import { compose, decodedBody, inbox } from "./mail";

// "Today" is a calendar day in Europe/Warsaw, as in the app.
const warsawDay = (offset = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date(Date.now() + offset * 86_400_000));
const memberId = (member: Member) => `(select id from "user" where email = '${member.email}')`;
const seedTask = (member: Member, title: string, due: string | null, extra = "") =>
  sql(`insert into task (title, due_date, assignee_id${extra ? ", deal_id" : ""}) values ('${title}', ${due ? `'${due}'` : "null"}, ${memberId(member)}${extra ? `, '${extra}'` : ""}) returning id;`).trim();

test("a task from a deal page: listed there and under Today, ticked with Undo, then on the deal's timeline", async ({ page }) => {
  const member = createMember("tasks");
  await signIn(page, member);
  await expect(page.getByRole("heading", { name: "Nothing due today" })).toBeVisible();
  const t = tag();
  const lead = stageId("Lead");
  const dealId = sql(`insert into deal (title, pipeline_id, stage_id) values ('Acme ${t}', '${pipelineId()}', '${lead}') returning id;`).trim();
  sql(`insert into deal_stage_change (deal_id, to_stage_id) values ('${dealId}', '${lead}');`);

  await page.goto(`/deals/${dealId}`);
  const section = page.getByRole("region", { name: /^Tasks/ });
  const title = `Wyślij ofertę ${t}`;
  await section.getByLabel("Task").fill(title);
  await section.getByLabel("Due date").fill(warsawDay());
  await section.getByLabel("Time", { exact: true }).fill("09:30");
  await expect(section.getByLabel("Assigned to")).toHaveText(member.name);
  await section.getByRole("button", { name: "Add task" }).click();
  await expect(toast(page, "Task added")).toBeVisible();
  await expect(section.getByRole("link", { name: title })).toBeVisible();
  await expect(section.getByLabel("Task")).toHaveValue("");

  seedTask(member, `Late ${t}`, warsawDay(-1));
  seedTask(member, `Soon ${t}`, warsawDay(6));
  await page.goto("/");
  await expect(page.getByRole("region", { name: /^Overdue/ }).getByRole("listitem")).toHaveText([new RegExp(`Late ${t}.*Overdue`)]);
  const today = page.getByRole("region", { name: /^Today/ });
  await expect(today.getByRole("listitem")).toHaveText([new RegExp(`${title}.*Today 09:30.*Acme ${t}`)]);
  await expect(page.getByRole("region", { name: /^Next 7 days/ }).getByRole("link", { name: `Soon ${t}` })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Nothing due today" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: /^Tasks/ })).toHaveAccessibleName(/^Tasks\s+2 tasks due, 1 overdue$/);

  await today.getByRole("checkbox", { name: `Mark “${title}” as done` }).check();
  await expect(toast(page, `Done: ${title}`)).toBeVisible();
  await expect(page.getByRole("region", { name: /^Today/ })).toHaveCount(0);
  await page.getByRole("listitem").filter({ hasText: `Done: ${title}` }).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page, `Reopened: ${title}`)).toBeVisible();
  await expect(today.getByRole("link", { name: title })).toBeVisible();

  // The same box again: at once, on the same spot, it would be a second click (SteadyList).
  await page.waitForTimeout(700);
  await today.getByRole("checkbox", { name: `Mark “${title}” as done` }).check();
  await expect(page.getByRole("region", { name: /^Today/ })).toHaveCount(0);
  await page.goto(`/deals/${dealId}`);
  await expect(page.getByRole("region", { name: "Timeline" }).getByText(`Task done: ${title}`)).toBeVisible();
  await expect(page.getByRole("region", { name: /^Tasks/ }).getByText("No open tasks.")).toBeVisible();

  // Deleting the deal keeps open tasks (unlinked) and deletes done ones.
  const open = seedTask(member, `Still open ${t}`, null, dealId);
  await page.getByRole("button", { name: "Delete deal" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete deal" }).click();
  await expect(page).toHaveURL(/\/deals$/);
  expect(sql(`select coalesce(deal_id::text, 'none') from task where id = '${open}';`).trim()).toBe("none");
  expect(sql(`select count(*) from task where title = '${title}';`).trim()).toBe("0");
});

test("the Tasks page filters by assignee, status and due date in the URL (old links too); edit and delete", async ({ page }) => {
  const member = createMember("tasklist");
  const other = createMember("taskother");
  await signIn(page, member);
  const t = tag();
  seedTask(member, `Undated ${t}`, null);
  seedTask(member, `Past ${t}`, warsawDay(-3));
  // Earliest time of the day, so they lead page 1 among the other runs' tasks due today.
  // Two statements: one statement gives both rows the same created_at, and the order would fall to their random ids.
  sql(`insert into task (title, due_date, due_time, assignee_id) values ('Now ${t}', '${warsawDay()}', '00:00', ${memberId(member)});`);
  sql(`insert into task (title, due_date, due_time, assignee_id) values ('Theirs ${t}', '${warsawDay()}', '00:00', ${memberId(other)});`);
  const finished = seedTask(member, `Finished ${t}`, warsawDay(-1));
  sql(`update task set done_at = now() where id = '${finished}';`);

  await page.goto("/tasks");
  const list = page.getByRole("region", { name: /^\d+ tasks?$/ });
  const titles = () => list.getByRole("row").filter({ hasText: t }).getByRole("link").filter({ hasText: t });
  await expect(titles()).toHaveText([`Past ${t}`, `Now ${t}`, `Undated ${t}`]);
  await page.getByRole("button", { name: "Filters (2)" }).click();
  const dialog = page.getByRole("dialog", { name: "Filters" });
  await dialog.getByRole("button", { name: "Add condition" }).click();
  await choose(dialog.getByLabel("Field of condition 3"), "Due");
  await choose(dialog.getByLabel("Condition 3", { exact: true }), "is before");
  await choose(dialog.getByLabel("Kind of day for Value of condition 3"), "Today");
  await dialog.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/f=/);
  await expect(titles()).toHaveText([`Past ${t}`]);
  await page.getByRole("button", { name: "Filters (3)" }).click();
  await dialog.getByRole("group", { name: "Values of condition 2" }).getByLabel("Open").uncheck();
  await dialog.getByRole("group", { name: "Values of condition 2" }).getByLabel("Done").check();
  await dialog.getByRole("button", { name: "Remove condition 3" }).click();
  await dialog.getByRole("button", { name: "Apply filters" }).click();
  await expect(titles()).toHaveText([`Finished ${t}`]);
  // Old bookmarks become the same filters.
  await page.goto("/tasks?assignee=anyone&due=today");
  await expect(page).toHaveURL(/view=all&f=/);
  await expect(titles()).toHaveText([`Now ${t}`, `Theirs ${t}`]);

  // 016: the task page is a read view; its Edit link opens the form, which returns to it.
  await list.getByRole("link", { name: `Theirs ${t}` }).click();
  await page.getByRole("link", { name: "Edit task" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Edit task" })).toBeVisible();
  await page.getByLabel("Task", { exact: true }).fill(`Renamed ${t}`);
  await page.getByLabel("Time", { exact: true }).fill("14:00");
  await choose(page.getByLabel("Assigned to"), member.name);
  await page.getByRole("button", { name: "Save task" }).click();
  await expect(toast(page, "Task saved")).toBeVisible();
  await expect(page).toHaveURL(/\/tasks\/[\da-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(`Renamed ${t}`);

  await page.getByRole("button", { name: "Delete task" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete task" }).click();
  await expect(toast(page, `Renamed ${t} deleted`)).toBeVisible();
  await expect(page.getByRole("link", { name: `Renamed ${t}` })).toHaveCount(0);

  // Polish (set by the first sign-in from a Polish browser): overdue reads as such.
  const pole = createMember("taskpl");
  seedTask(pole, `Past ${t}`, warsawDay(-3));
  const polish = await newUserPage(page.context().browser()!, { locale: "pl-PL" });
  await signIn(polish, pole);
  await polish.goto("/tasks");
  await expect(polish.getByRole("row").filter({ hasText: `Past ${t}` })).toContainText("Zaległe");
  // Signing in again from an English browser keeps the language the member already has.
  const english = await newUserPage(page.context().browser()!, { locale: "en-US" });
  await signIn(english, pole);
  await english.goto("/tasks");
  await expect(english.getByRole("heading", { level: 1, name: "Zadania" })).toBeVisible();
});

// The CLI runs the worker's job at a pinned 07:30 Warsaw on a fixed past day, so real runs never claim these rows.
test("the morning email: one per member and day with only their tasks, none when turned off", async ({ page, browser }) => {
  const admin = createMember("remind-admin");
  await signIn(page, admin);
  await page.goto("/integrations");
  const smtp = page.getByRole("region", { name: "System mail (SMTP)" });
  await openSaved(smtp);
  await smtp.getByLabel("SMTP server").fill("greenmail");
  await smtp.getByLabel("Port").fill("3465");
  await smtp.getByLabel("Login").fill("jan");
  await smtp.getByLabel("Password", { exact: true }).fill("greenmail-pass-123");
  await smtp.getByLabel("Your Hydrophone password").fill(admin.password);
  await smtp.getByLabel("Sender address").fill("no-reply@hydrophone.test");
  await smtp.getByRole("button", { name: "Test and save" }).click();
  await expect(toast(page, "Signed in to the server and saved.")).toBeVisible();

  const t = tag();
  const anna = createMember("remind-anna");
  const bartek = createMember("remind-bartek");
  const quiet = createMember("remind-quiet");
  // A fixed day long past: other specs' tasks (dated around now) are not due yet then, and this test's earlier runs
  // were claimed for it already, so only these members get mail.
  const today = "2001-01-15";
  const at = `${today}T06:30:00Z`; // 07:30 in Warsaw (winter time)
  const twoDaysBefore = new Date(Date.parse(today) - 2 * 86_400_000).toISOString().slice(0, 10);
  seedTask(anna, `Anna call <b>${t}</b>`, today);
  seedTask(bartek, `Bartek late ${t}`, twoDaysBefore);
  const quietPage = await newUserPage(browser);
  await signIn(quietPage, quiet);
  await quietPage.goto("/account");
  await quietPage.getByRole("group", { name: "Morning summary (7:00)" }).getByLabel("Email").uncheck();
  await expect(toast(quietPage, "Saved.")).toBeVisible();
  // Only after opting out: a reminder run of a parallel test must not find a task for this member before that.
  seedTask(quiet, `Quiet ${t}`, today);

  const run = () => compose("exec", "-T", "web", "node", "cli.mjs", "send-task-reminders", "--now", at);
  expect(run()).toMatch(/task reminders: \d+ sent, 0 failed/);
  const mails = async (address: string) => (await inbox(address).catch(() => [])).filter((m) => /for today$/.test(m.subject));
  await expect.poll(async () => (await mails(anna.email)).length, { timeout: 30_000 }).toBe(1);
  await expect.poll(async () => (await mails(bartek.email)).length, { timeout: 30_000 }).toBe(1);
  const [annaMail] = await mails(anna.email);
  expect(annaMail.subject).toBe("1 task for today");
  const body = decodedBody(annaMail.source);
  expect(body).toContain(`Anna call <b>${t}</b> (today)`);
  expect(body).toContain(`Anna call &lt;b&gt;${t}&lt;/b&gt;`);
  expect(body).not.toContain("Bartek");
  expect(body).toMatch(/https?:\/\/[^\s"]+\/account/);

  expect(run()).toMatch(/task reminders: 0 sent, 0 failed/);
  await page.waitForTimeout(2_000);
  expect(await mails(anna.email)).toHaveLength(1);
  expect(await mails(quiet.email)).toHaveLength(0);
});
