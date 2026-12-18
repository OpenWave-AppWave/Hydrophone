# Feature Specification: Task reminders as push notifications

**Feature Branch**: `feature/010-push-reminders`
**Created**: 2026-12-18
**Status**: Draft. The owner decided the lock-screen text, timing, lead times, quiet hours, channels and key storage.
The open questions were resolved on 2026-12-18 (see Assumptions).
**Input**: "Task reminders as Web Push in the PWA"

## User Scenarios & Testing

### User Story 1 - Turn on reminders on this device (Priority: P1)

On the Account page, a member turns on notifications for the device in hand. They allow them in the browser prompt
and get a test notification. Each phone or computer is turned on separately.

**Why this priority**: Nothing else in this feature works until a device is subscribed.

**Independent Test**: Sign in. On Account, tick "Notifications on this device", then press "Send a test
notification". The fake push service receives one encrypted message for that device.

**Acceptance Scenarios**:

1. **Given** Android Chrome or a desktop browser, **When** the member taps "Notifications on this device", **Then** the
   browser asks for permission once. After "Allow", the box stays ticked and a toast says "Notifications are on for
   this device".
2. **Given** an iPhone with Hydrophone open in a Safari tab, **Then** the section has no tickbox. Instead an info
   notice reads "On iPhone and iPad, notifications work in the app added to the Home Screen: tap Share → Add to Home
   Screen, open Hydrophone from the icon and turn them on here."
3. **Given** a browser where the member blocked notifications, **Then** the section says they are blocked in the
   browser settings and has no tickbox.
4. **Given** a browser without the Push API, **Then** the section says this browser cannot show notifications.
5. **Given** the device is on, **When** the member presses "Send a test notification", **Then** a notification
   "Hydrophone: Notifications work" arrives on that device only.
6. **Given** the device is on, **When** the member unticks the box, **Then** the browser subscription is removed and
   no further pushes reach the device.

### User Story 2 - A reminder when a task is due (Priority: P1)

The member has a task "Zadzwoń do Acme" due today at 14:00 and set "15 minutes before" in Account. At 13:45 every
device they turned on shows "Hydrophone: Task at 14:00". Tapping the notification opens the task's record (deal,
person or company), or Tasks if the task has no record.

**Independent Test**: Seed a task due at 14:00 (Warsaw) for a member with one subscribed device and a lead time of 15.
Run `send-push-reminders --now <13:45 Warsaw>`. The fake service receives one push, and it decrypts to the generic
text. A second run sends nothing.

**Acceptance Scenarios**:

1. **Given** lead time "At the due time", **When** the clock reaches 14:00, **Then** one push goes to each of the
   member's active devices. Its lock-screen text is "Task at 14:00" ("Zadanie o 14:00") with no task title.
2. **Given** lead time "1 hour before", **Then** the push arrives at 13:00 with the same text.
3. **Given** the reminder was sent, **When** the member moves the task to 16:00, **Then** a new reminder goes out for
   16:00. **When** the member then changes only the lead time, **Then** no extra push is sent for the same due time.
4. **Given** a task that is done, without a due time, assigned to someone else, or unassigned, **Then** the member
   gets no timed push for it.
5. **Given** a task due at 22:00, or a reminder that would fall before 07:00, **Then** no timed push is sent (quiet
   hours 21:00–07:00 Warsaw). The task is in that day's 07:00 summary instead.
6. **Given** the worker was down at 13:45 and starts at 14:10, **Then** the reminder still goes out once. **Given** it
   starts at 14:40, **Then** it does not, because a reminder more than 30 minutes past its due time is dropped.

### User Story 3 - Morning summary by email, push or both (Priority: P1)

In Account, under "Morning summary (7:00)", the member ticks "Email", "Push notification", both or neither. At 07:00
Warsaw, a member with open tasks due today or overdue gets the summary on the chosen channels. The push says
"3 tasks for today" (or "3 tasks for today, 1 overdue", or "2 overdue tasks") and opens the home agenda.

**Independent Test**: A member with push only and two tasks due today. Run `send-task-reminders --now <07:30
Warsaw>`. One push decrypts to "2 tasks for today", and GreenMail receives no email for that member.

**Acceptance Scenarios**:

1. **Given** "Email" only, the default for every member, **Then** behaviour is unchanged from 003: one email per day.
2. **Given** "Push notification" only, **Then** one summary push per day goes to the member's active devices and no
   email is sent.
3. **Given** both, **Then** both are sent, each once per day.
4. **Given** "Push notification" but no device turned on, **Then** nothing is sent and no claim is kept, so turning a
   device on later that day still brings the summary.
5. **Given** the worker was down from 07:00 to 09:00, **Then** the summary push goes out once at 09:00. If the worker
   starts after 21:00, no push is sent that day, but the email still is.

### User Story 4 - Task titles on the lock screen, by choice (Priority: P2)

A member who wants more detail ticks "Show task titles in notifications". A warning says anyone who sees the screen
will read them. From then on, a timed push shows "Task at 14:00" as the title and "Zadzwoń do Acme" as the body. The
summary lists up to three titles ("Zadzwoń do Acme · Wyślij ofertę · +1").

**Acceptance Scenarios**:

1. **Given** the default (off), **Then** no payload contains a task title, a record name or any other CRM text, only
   times and counts. The e2e test checks the decrypted payload.
2. **Given** titles on, **Then** a title longer than 120 characters is cut with "…". Notes, amounts, emails and phone
   numbers never appear in any payload.

### User Story 5 - Leaving a device behind (Priority: P2)

Signing out, a password change, a password reset, a temporary password or a deactivation all stop pushes to the
affected devices. A member who comes back to the same device and signs in again gets reminders again without
re-enabling. Another member who signs in on that device does not get the first member's subscription.

**Acceptance Scenarios**:

1. **Given** the device is on, **When** the member signs out, **Then** the browser subscription is removed and the
   server row is deleted.
2. **Given** the member changes their password on another device, **Then** every other session ends and this device
   gets no more pushes. **When** they sign in here again, **Then** the app re-attaches the existing browser subscription
   to the new session.
3. **Given** member A's session on a shared tablet expired without a sign-out, **When** member B signs in there,
   **Then** A's subscription is removed and B's device toggle shows off.
4. **Given** a deactivated member, **Then** none of their devices gets a push.

### Edge Cases

- **Multiple devices**: every device the member turned on gets each push. The notification `tag` is per task (and per
  day for the summary), so a device that receives the same reminder twice replaces it instead of stacking it.
- **A task reassigned after its reminder**: the new assignee gets their own reminder, because the claim is per task,
  assignee and due time.
- **A task created or moved inside the lead window** (due 14:00, lead 60, created at 13:30): the reminder goes out at
  the next sweep.
- **Daylight saving changes**: the due moment is the task's date and time in Europe/Warsaw, computed in SQL
  (`at time zone 'Europe/Warsaw'`). A time that does not exist on the spring change falls inside quiet hours.
- **Permission revoked in browser settings**: on the next app load, PushSync sees that `Notification.permission` is no
  longer `granted`. It removes the server row and unsubscribes.
- **A subscription the push service has dropped (404/410)**: the row is deleted at the first send that gets that
  answer.
- **VAPID key replaced** (operator deleted the setting after losing `ENCRYPTION_KEYS`): the server skips subscriptions
  made under the old key. Each device re-subscribes on its next app load, or the Account page asks for one tap if the
  browser requires a gesture.
- **More than 10 devices for one member**: the least recently used subscription is removed.
- **Device offline at send time**: the push service keeps the message until its TTL. A timed reminder's TTL is at
  most 1 hour, and every TTL ends before 21:00, so a phone that comes online late does not ring during quiet hours.
- **The worker and the CLI run the same sweep at once**: claims make sure each push goes out once.
- **No system SMTP**: the email channel sends nothing, as in 003. Push does not depend on SMTP.
- **Weekends**: treated like weekdays, the same as the morning email.

## Requirements

### Functional Requirements

- **FR-001**: The Account page MUST have a "Notifications" section with a per-device "Notifications on this device"
  tickbox. Ticking it MUST request permission from that tap and subscribe with `userVisibleOnly: true` and the server's
  VAPID public key. The server MUST store the subscription for the current member and session. Unticking MUST
  unsubscribe the browser and delete the row.
- **FR-002**: Instead of the tickbox, the section MUST show one of these states:
  - iOS or iPadOS without Home Screen install: guidance on adding the app to the Home Screen;
  - notifications blocked: a note that they are blocked in browser settings;
  - no Push API: a note that this browser cannot show notifications.
- **FR-003**: A member MUST be able to choose the lead time for timed reminders: "At the due time" (default),
  "15 minutes before" or "1 hour before". The choice applies to all of the member's devices.
- **FR-004**: A member MUST be able to turn on "Show task titles in notifications" (default off). The help text warns
  about lock-screen visibility.
- **FR-005**: Under "Morning summary (7:00)", a member MUST be able to choose the channels: "Email" (existing setting,
  default on) and "Push notification" (default off), independently.
- **FR-006**: The worker MUST run a sweep every minute. Each open task with a due date and time, assigned to an active
  member who has at least one live subscription, gets one push to each of that member's live subscriptions when
  `due moment − lead ≤ now < due moment + 30 min`. No push goes out if the Warsaw hour of `now` or of
  `due moment − lead` is in 21:00–07:00.
- **FR-007**: From 07:00 to 21:00 Warsaw, the morning job MUST send one summary push per member per Warsaw day when
  "Push notification" is chosen, the member has open tasks due today or overdue, and has a live subscription. The
  rules for the email (FR-005 of 003) are unchanged.
- **FR-008**: Lock-screen text MUST be generic by default:
  - timed reminder: title "Hydrophone", body "Task at {time}" / "Zadanie o {time}";
  - summary: title "Hydrophone", body "{n} tasks for today" / "{n} zadania na dziś", plus overdue counts with Polish
    plural forms.
  With titles on, a timed reminder uses "Task at {time}" as its title and the task title as its body, and the summary
  lists up to three titles. The text follows the member's locale.
- **FR-009**: Tapping a notification MUST open the task's linked record, or `/tasks` if it has none. The summary opens
  `/`. An open app window is focused and navigated rather than opening a second one.
- **FR-010**: Each (task, assignee, due moment) MUST produce at most one timed push, and each (member, Warsaw day) at
  most one summary push, across concurrent runs and restarts. A failed or crashed send is retried once on a later run.
- **FR-011**: "Send a test notification" MUST push a fixed test message to the current device only.
- **FR-012**: Signing out MUST unsubscribe the browser and delete the device's row before the session ends. Sessions
  that end server-side (revocation, expiry) MUST stop pushes at once.
- **FR-013**: On each signed-in app load, PushSync MUST act on the device's browser subscription:
  - re-attach it to the current session when it belongs to the same member;
  - re-subscribe when the browser's key differs from the server's;
  - remove it when it belongs to another member or the permission is gone.
- **FR-014**: The VAPID key pair MUST be generated the first time it is needed and stored in `app_setting` with the
  private key encrypted. No environment variable is added.
- **FR-015**: The service worker MUST show a notification for every push event, including when the payload is
  unreadable (fallback "Hydrophone"). It MUST open only same-origin paths when a notification is tapped.
- **FR-016**: The CLI MUST offer `send-push-reminders [--now <ISO>]`, which runs the same sweep as the worker.
  `send-task-reminders` MUST also run the summary push and print its counts.
- **FR-017**: All strings MUST be in pl and en, the UI MUST follow DESIGN.md, and controls MUST be at least 44 px on
  phones.

### Security Requirements

Threat → requirement, in the style of security-requirement-extraction.

- **SR-001 (SSRF through the endpoint, T: tampering/elevation)**: an endpoint MUST pass all of these checks:
  - a `https:` URL of at most 1024 characters, with no userinfo and no explicit port;
  - its host is exactly `fcm.googleapis.com` or `updates.push.services.mozilla.com`, or ends in `.push.apple.com` or
    `.notify.windows.com`;
  - every DNS answer for the host is public (`resolvePublicHost`) before each send.
  Sends MUST NOT follow redirects, MUST time out after 10 s, and MUST discard the response body. The only exception is
  the local test hook: `http:` endpoints on the host named in `AI_TEST_HOST`, which must be a compose service name
  with no dots or colons, the same rule as `resolveBases`.
- **SR-002 (malformed keys, T: tampering/DoS)**: `keys.p256dh` MUST be base64url and decode to 65 bytes starting with
  `0x04`. `keys.auth` MUST decode to 16 bytes. Input is parsed with zod at the action boundary. An encryption error on
  send marks that subscription failed and never stops the sweep.
- **SR-003 (acting on another member's device, T: spoofing/elevation)**:
  - every push action MUST start with `requireMember()`;
  - rows are written with the session's own user and session id;
  - remove and test act only on rows where both the endpoint and the user id match the caller;
  - an explicit subscribe of an endpoint held by another member moves it, because the device is in the caller's
    hands; the implicit sync deletes it instead (US5-3).
- **SR-004 (flooding, T: DoS)**:
  - subscribe and sync: 10 per minute per member;
  - test: 3 per minute per member;
  - at most 10 subscriptions per member (oldest evicted).
  Both rate limits use `allow()` from `rate-limit.ts`.
- **SR-005 (VAPID private key disclosure, I)**: the private key MUST be encrypted with `encryptSecret` (AAD
  `app_setting:web_push:private_key`). It is never selected by UI read queries and never logged, and only the public
  key reaches the client (as a server-component prop). Generation is race-safe: insert with `on conflict do nothing`,
  then re-select.
- **SR-006 (lock-screen disclosure, I)**: default payloads carry no CRM text. With titles on, only task titles, capped
  at 120 characters each and three per summary. Payloads never include notes, amounts, emails, phone numbers, record
  names or ids other than inside the `navigate` URL.
- **SR-007 (log leakage, I)**: endpoints are bearer capabilities and MUST NOT be logged. Logs carry only counts, the
  push service host and status codes. Data calls run inside `withoutQueryValues`.
- **SR-008 (stolen or forgotten sessions, S/E)**: pushes go only to rows whose session exists and has not expired,
  whose member is active, and whose `vapid_key_id` is current. Deleting a session sets the row's `session_id` to null,
  and only the same member's next session can re-attach it. Deleting the member deletes the rows.
- **SR-009 (open redirect from a notification, T)**: the server builds `navigate` from `BETTER_AUTH_URL` and fixed
  paths. The service worker opens `data.url` only when its origin equals `self.location.origin`, and opens `/`
  otherwise.
- **SR-010 (duplicates and push storms, DoS/repudiation)**: claim rows written before sending, with retries capped at
  2 attempts and stale claims re-tried after 10 minutes, as in 003's SR-007.
- **SR-011 (late delivery in quiet hours)**: `TTL` MUST NOT extend past 21:00 Warsaw of the send day, and is at most
  3600 s for timed reminders. `Topic` is the task id (32 hex characters) or `summary` for the morning summary.
- **SR-012 (device storage, constitution V)**: the service worker MUST NOT store payloads or CRM data and does not
  change its cache rules.
- **SR-013 (crypto correctness, no new dependency)**: VAPID (RFC 8292) and payload encryption (RFC 8291, RFC 8188)
  are implemented with `node:crypto` in one module. No package is added. The encryption MUST reproduce the RFC 8291
  Appendix A test vector byte for byte. The VAPID JWT MUST verify with the public key, carry an ES256 signature in raw
  `r‖s` form, and have `exp` no more than 24 h ahead. Every message uses a fresh ECDH key pair and a fresh 16-byte
  random salt.

#### Abuse cases

| # | Attacker | Attempt | Expected outcome |
|---|---|---|---|
| AC-1 | Signed-in member or XSS | Subscribe `http://169.254.169.254/latest`, `https://10.0.0.5/`, `https://attacker.example/` | `invalid_subscription`, no row (SR-001) |
| AC-2 | Same | `https://fcm.googleapis.com.evil.example/x`, `https://u@fcm.googleapis.com/x`, `https://fcm.googleapis.com:8443/x` | Refused (SR-001) |
| AC-3 | Same | 1000 subscribe calls in a loop | Rate-limited after 10 per minute; table stays at ≤ 10 rows for the member (SR-004) |
| AC-4 | Thief with a stolen session | Subscribes their own browser to watch the victim's task times | Victim's password change or a deactivation revokes sessions; the row is detached and pushes stop. Default payloads show only times (SR-006, SR-008) |
| AC-5 | Bystander | Reads a phone's lock screen | Sees "Task at 14:00" only, unless the member opted in (SR-006) |
| AC-6 | Next user of a shared device | Signs in after A's session expired | A's subscription is deleted by sync, not re-attached (SR-003, SR-008) |
| AC-7 | Compromised or spoofed push service | Answers 302 to an internal URL, or streams a huge body | Not followed; body discarded; 10 s deadline (SR-001) |
| AC-8 | Party able to inject a push payload | `navigate: "https://phish.example"` | The service worker opens `/` (SR-009) |
| AC-9 | Member | Calls the test action with another member's endpoint | No row matches; nothing is sent (SR-003) |
| AC-10 | Database dump | Uses endpoints to push spam | Needs the VAPID private key, which is encrypted under `ENCRYPTION_KEYS` (SR-005) |

### Key Entities

- **Push subscription**: one browser on one device for one member. It holds the endpoint and keys, the session it
  belongs to, the VAPID key id, and when it was created and last delivered to.
- **Timed push claim**: a task, its assignee and its due moment, with status and attempts.
- **Morning reminder claim** (existing `task_reminder`): a member, a Warsaw day and a channel (email or push).
- **Member preferences**: morning email (existing), morning push, lead time, titles on the lock screen.
- **Web Push key** (`app_setting` `web_push`): key id, public key, encrypted private key.

## Success Criteria

- **SC-001**: With the worker running, a timed reminder arrives within 1 minute of its reminder time on a subscribed
  Android or desktop device. Checked manually on the staging stack in T018.
- **SC-002**: No duplicate timed or summary pushes across two sweeps, concurrent runs or worker restarts (db test).
- **SC-003**: With default settings, no decrypted payload contains a task title (e2e).
- **SC-004**: No push is sent and no TTL reaches into 21:00–07:00 Warsaw (unit and db tests).
- **SC-005**: Turning on a device takes at most two taps (the tickbox and the browser's Allow). An iPhone in a Safari
  tab shows install guidance (e2e with an iPhone user agent).
- **SC-006**: After a session is deleted, its device gets zero pushes (db test).

## Assumptions

- The owner's decisions apply as given: generic text by default, lead times 0/15/60, the 07:00 summary, quiet hours
  21:00–07:00, member-chosen channels, and the VAPID key in `app_setting`.
- **No `web-push` package** (decision of 2026-12-18): it is MPL-2.0, which is outside the constitution's
  runtime-licence list, and the constitution is not amended. VAPID and aes128gcm encryption are our own small
  `node:crypto` module, tested against the RFC 8291 test vector.
- **Morning push is off until the member ticks it.** Existing members keep email-only mornings.
- **No "off" option for timed reminders.** Lead time is 0, 15 or 60 minutes; turning the device off stops all pushes.
- **Assignee only**: a timed push goes only to the task's assignee, the same person the morning email goes to. A task's
  creator gets nothing for tasks assigned to others.
- **7-day sessions**: session expiry after 7 idle days stops pushes, and the next sign-in on that device re-attaches
  the subscription automatically.
- **Late reminders**: a reminder more than 30 minutes past its due moment is dropped, and the task shows as overdue in
  the next summary.
- **Weekends** are the same as weekdays, as for the morning email.
- Lead time and the titles choice are per member, not per device. Turning notifications on and off is per device.
- Quiet hours, the 07:00 hour and the 30-minute catch-up window are fixed for everyone (single team, one zone).
- Reminders that fall in quiet hours are not deferred one by one; the 07:00 summary covers them.
- The email channel keeps its current behaviour: no quiet-hours rule, since it only starts at 07:00.
- Out of scope: snooze or "mark done" buttons in notifications, notifications about assignments or mentions, a list of
  devices, the per-task "remind me" override, app badges, `pushsubscriptionchange` handling (PushSync on the next app
  load covers it).

## Open questions

None. All seven were resolved on 2026-12-18 and are recorded under Assumptions.
