# Tasks: Task reminders as push notifications

**Input**: `specs/010-push-reminders/{spec,plan,research}.md`
**E2E**: `e2e/push-reminders.spec.ts`, against a fake push endpoint added to `e2e/fake-ai/server.mjs` (no new
service).

Each task ends with `pnpm lint && pnpm typecheck && pnpm test` green, plus `pnpm test:db` when it touches the schema,
`src/lib/team.ts` or a `*.db.test.ts`. `[P]` marks tasks that can run in parallel with the previous one. `[USn]` names
the user story.

## Phase 1: Setup

- [x] T001 Verify the research items marked **verify**, and record the outcome in `specs/010-push-reminders/research.md`:
  - headless Chromium refuses `pushManager.subscribe()`;
  - `ServiceWorker.deliverPushMessage` plus `registration.getNotifications()` work in the Playwright Chromium;
  - Safari allows `subscribe()` without a gesture once permission is granted (from WebKit docs or bug reports).
  If headless Chromium shows no notifications, the T013 service-worker scenario asserts through a `postMessage` from
  the `push` handler instead. Record which approach was used.
- [x] T002 [P] `src/lib/push/crypto.ts` on `node:crypto` only (no package install; `web-push` is ruled out by its
  MPL-2.0 licence):
  - `generateVapidKeys()` with `generateKeyPairSync("ec", { namedCurve: "P-256" })`;
  - `vapidAuthorization()`, an ES256 JWT signed with `dsaEncoding: "ieee-p1363"`;
  - `encryptPayload()`, RFC 8291 plus RFC 8188 `aes128gcm` in one record, with an optional fixed key and salt for
    tests.
  Tests in `src/lib/push/crypto.test.ts` (plan, Test plan):
  - the RFC 8291 Appendix A vector byte for byte (header, CEK, NONCE, final message);
  - fresh salt and key per call; the size limit;
  - JWT shape and claims; the signature verifies against the `k=` key, and a tampered token fails.

## Phase 2: Foundational (blocks every story)

- [x] T003 Schema and migration `push_reminders` in `src/db/schema.ts` and `src/db/auth-schema.ts`:
  - `push_subscription` and `task_push`;
  - `task_reminder.channel` with the PK `(user_id, day, channel)`;
  - the `user` columns `task_push`, `push_lead_minutes` (CHECK 0/15/60) and `push_titles`;
  - `web_push` in `SETTING_NAMES`.
  Also `additionalFields` in `src/lib/auth.ts` and the `updateProfile` type in `src/lib/team.ts`. Run
  `pnpm db:generate` and review the SQL: existing `task_reminder` rows become `email`, and `session_id` gets
  `on delete set null`.
- [x] T004 [P] `src/lib/push/send.ts` validation and text, with `src/lib/push/send.test.ts`:
  - `pushEndpoint` (allowlist, the AI_TEST_HOST hook, every AC-1 and AC-2 case refused) and `subscriptionInput` key
    lengths;
  - `timedMessage` and `summaryMessage` (generic vs titles, 120-character cut, three titles plus "+n", pl plurals for
    1/2/5/22, `navigate` via `taskLink` moved from `reminderMail`);
  - `payload()` declarative shape, `quiet()` and `ttlUntilQuiet()` around 07:00 and 21:00 in winter and summer time.
  Add the `push.*` message keys in pl and en.
- [x] T005 `vapidKeys()` (uses `generateVapidKeys` from T002; `d` encrypted with `encryptSecret`), `subscribeDevice`,
  `syncDevice` and `removeDevice` in `src/lib/push/send.ts`, with `src/lib/push/send.db.test.ts`:
  - one key row under concurrent first use, with the private key not in plain text;
  - endpoint upsert across users and the 10-device eviction;
  - session delete detaches the row; sync re-attaches for the same member and deletes for another; remove ignores
    other members' rows.
- [x] T006 `sendPush` and `pushToMember` in `src/lib/push/send.ts`, using `encryptPayload` and `vapidAuthorization`.
  Unit tests with mocked `fetch`: 201, 404/410, 413, 429, 500, a redirect with `redirect: "manual"` asserted, a
  timeout, an off-curve `p256dh` → `encrypt` failure without throwing, and exactly the six expected string headers.
  DB tests: gone rows deleted, `last_success_at` set, no push for an expired session, a deactivated member or a stale
  `vapid_key_id`.

## Phase 3: US1 - Turn on reminders on this device (P1)

- [x] T007 [P] [US1] Fake push service in `e2e/fake-ai/server.mjs`:
  - `POST /push/<id>`, handled before the key check: 201, with `gone*` → 410 and `busy*` → 429;
  - `GET /__push/<id>`;
  - update the header comment.
  Also `e2e/push.ts`: `stubPush` (P-256 keys, `addInitScript` stub of `PushManager.prototype.subscribe` and
  `getSubscription`), `pushes(id)`, and `decrypt` (RFC 8291 with `node:crypto`).
- [x] T008 [US1] Account UI and actions:
  - `push-device.ts` helpers (`pushSupport`, `subscribe`, `current`, `sameKey`, `unsubscribe`);
  - `PushDevice` with the tickbox, iOS guidance banner (info tone), blocked and unsupported notices, and toasts;
  - `subscribePushAction`, `removePushAction` and `sendTestPushAction` (rate limits; `sendTestPush` in `LONG_ACTIONS`);
  - `page.tsx` renders `PushDevice` with `publicKey` from `vapidKeys()`, and shows `push_unavailable` when the key
    cannot be read;
  - `account.push.*` and `errors.*` messages in pl and en.
- [x] T009 [US1] E2E in `e2e/push-reminders.spec.ts`:
  - enable → row exists → test notification arrives at the fake with a VAPID `Authorization` header and `TTL`, and
    decrypts to "Hydrophone";
  - untick → row gone and stub unsubscribed;
  - iPhone user agent without `PushManager` → guidance visible, no tickbox, axe clean;
  - blocked permission → blocked notice.

## Phase 4: US2 - A reminder when a task is due (P1)

- [x] T010 [US2] In `src/lib/task-reminders.ts`, extract the claim helper from the existing claim code (email
  behaviour unchanged) and add `sendTimedPushes(now, push)`, with DB tests in `src/lib/task-reminders.db.test.ts`:
  - lead 0/15/60 boundaries;
  - one push across two runs and two concurrent runs;
  - reschedule re-arms, a lead change does not;
  - done, unassigned and no-time tasks skipped;
  - quiet `now` and a quiet remind time skipped;
  - the 30-minute window;
  - 410 deletes the device;
  - a failure is retried once.
- [x] T011 [US2] Worker queue `push-reminders` (`* * * * *`, stately) in `src/worker/index.ts`, and
  `cli.mjs send-push-reminders [--now]` in `src/cli/index.ts` (usage text included). Add a `LeadTimeSelect` to Account
  and `setPreferenceAction` replacing `setTaskEmailAction` (clean cutover, zod union).
- [x] T012 [US2] `public/sw.js`:
  - a `push` handler that always shows a notification (fallback "Hydrophone");
  - a `notificationclick` handler that allows same-origin URLs only, focuses or navigates an open window, and
    otherwise calls `openWindow`.
  No `VERSION` bump (caching unchanged).
- [x] T013 [US2] E2E:
  - lead "15 minutes before", task due 2000-02-15 14:00 → `send-push-reminders --now 2000-02-15T12:45:00Z` → one push
    with `Topic` = the task id that decrypts to "Task at 14:00" with no title; a second run adds none;
  - a 22:00 task at 21:45 → none;
  - a `gone` device is removed;
  - the service worker scenario (CDP `deliverPushMessage`, declarative payload and non-JSON data both show a
    notification).

## Phase 5: US3 - Morning summary by email, push or both (P1)

- [x] T014 [US3] `sendSummaryPushes` in `src/lib/task-reminders.ts`, run from the `task-reminders` job and from
  `send-task-reminders` (extra counts in the output line). The Account "Morning summary (7:00)" fieldset gets the Email
  and Push toggles (`PreferenceToggle`), plus `account.morning.*` messages. Update `e2e/tasks.spec.ts:146` to the new
  Email label. DB tests:
  - push-only, email-only and both claim separately;
  - no device → no claim kept;
  - after 21:00 → no push;
  - the existing email tests pass with `channel`.
  E2E: Email off and Push on, two tasks due 2000-02-16 → `send-task-reminders --now 2000-02-16T06:30:00Z` → one push
  tagged `summary-2000-02-16` that decrypts to "2 tasks for today", and no GreenMail mail for that member.

## Phase 6: US4 - Task titles on the lock screen (P2)

- [x] T015 [US4] The "Show task titles in notifications" toggle, with a warning help text, using `pushTitles` through
  `setPreferenceAction`. E2E: after ticking it, the next timed push decrypts to the task title as its body. With the
  default off, no payload in the spec contains a seeded title (assert across all decrypted pushes of the spec).

## Phase 7: US5 - Leaving a device behind (P2)

- [x] T016 [US5] `PushSync` mounted in `AppShell` (re-subscribe on a key mismatch, `syncPushAction`, remove when
  permission is gone), and the unsubscribe step in `sign-out-dialog.tsx` `finish()`. E2E:
  - sign out → stub unsubscribed and row gone;
  - A's sessions deleted with `sql` → B signs in on the same page → A's row deleted and B's toggle off;
  - a password change in a second context → the first context's row is detached, and signing in again re-attaches it.

## Phase 8: Polish and gate

- [x] T017 Security gate on the diff: differential review, Semgrep, security review against SR-001…013 and AC-1…10
  (with the crypto module reviewed against RFC 8291 and RFC 8292 line by line), and `pnpm audit` (no new dependency
  expected). Close every high or critical finding. Check that no log line includes an endpoint and that read
  queries never select `app_setting.value` for `web_push` outside `vapidKeys()`.
- [x] T018 Phone and desktop check in light and dark: the Account Notifications section in each state (on, off,
  blocked, iOS guidance, unsupported), the morning summary fieldset, 44 px targets below `md`, and keyboard and screen
  reader labels. On the staging stack over HTTPS, a real Android Chrome, a desktop browser and an iPhone Home Screen
  app each go through enable → test notification → timed reminder → tap opens the record. Then run the full checks:
  `pnpm lint && pnpm typecheck && pnpm test && pnpm test:db`, `pnpm test:smoke`, and the full `pnpm test:e2e` (this
  is a large feature).

## Dependencies

- T001 comes before T009 and T013. T002 comes before T005 and T006.
- T003 comes before T005 and everything after it.
- T004 can run in parallel with T005. T007 can run in parallel with T005 and T006.
- T008 needs T005 and T006. T010 needs T006. T014 reuses T010's claim helper.
- T016 needs T008.
- The e2e tasks (T009, T013, T014, T015, T016) need T007.
- T017 and T018 come last.

## Notes

- T018: the Account section was checked on the compose stack at 390 and 1440 px, light and dark, pl and en, in the on,
  off, blocked, iOS-guidance and unsupported states (44 px rows below `md`, no horizontal scroll). The real-device run
  on staging over HTTPS (Android Chrome, desktop, iPhone Home Screen app) is still open for the owner: no devices or
  staging access from the implementation session.
