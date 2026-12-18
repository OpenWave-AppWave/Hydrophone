# Research: Web Push for task reminders (2026-12-18)

Based on the research brief from `ResearchPush`. The package facts were checked against the npm registry and the RFCs
on the same day. Recheck the details marked **verify** in T001 before relying on them.

## Platform support

- **Android Chrome** (since v42), **desktop Chrome, Edge and Firefox**, and **Safari 16+ on macOS 13+** support the Push
  API without installing the app. Firefox asks for permission only after a user gesture.
  Source: https://openpwa.net/compatibility/web-push/
- **iOS and iPadOS 16.4+** support push only in a web app added to the Home Screen. In a Safari tab, `Notification`
  and `PushManager` do not exist, so `'PushManager' in window` is false. The permission request must come from a tap.
  Endpoints are on `*.push.apple.com`.
  Source: https://openpwa.net/reference/notifications/ios-safari-push/
- **WebKit revokes the subscription when a push does not show a notification** (`userVisibleOnly: true` is
  mandatory). The service worker's `push` handler therefore has to call `showNotification` on every path, including
  when the payload cannot be parsed.
  Source: https://webkit.org/blog/16535/meet-declarative-web-push/
- **Declarative Web Push** (Safari 18.4+): a payload of the form
  `{"web_push":8030,"notification":{"title":…,"body":…,"navigate":"https://…","lang":…,"tag":…,"silent":false}}`
  is shown by the browser without running the service worker. `title` and `navigate` (an absolute URL) are
  required. Other browsers deliver the same JSON to the service worker's `push` event, where we call
  `showNotification()` ourselves. Same source.
- Subscriptions are bound to the `applicationServerKey` (the VAPID public key). Changing the key invalidates every
  subscription, so the client must re-subscribe when the key it holds (`subscription.options.applicationServerKey`)
  no longer matches the server's key.
  Source: https://www.rfc-editor.org/rfc/rfc8292 §3 and the brief.
- The Next.js 16 PWA guide uses the `web-push` package (not used here, see Crypto) with a hand-written `sw.js` that has `push` and `notificationclick` handlers.
  It also says to pass the VAPID public key to the client. We pass it as a server-component prop rather than
  `NEXT_PUBLIC_*`, because one image serves many instances and `NEXT_PUBLIC_*` is fixed at build time.
  Source: https://nextjs.org/docs/app/guides/progressive-web-apps
- **verify**: whether Safari allows `pushManager.subscribe()` outside a user gesture once permission is already
  granted. PushSync's re-subscribe after a key change depends on it. If Safari refuses, PushSync turns the device off
  and the Account page asks for one tap.

## Protocol facts used by the plan

- **Encryption**: payloads use `aes128gcm` (RFC 8188) with the RFC 8291 key schedule. Push services cannot read the
  payload.
  Sources: https://www.rfc-editor.org/rfc/rfc8291, https://www.rfc-editor.org/rfc/rfc8188
- **Payload size**: push services must accept at least 4096 octets of payload (RFC 8291 §4), so a payload under about
  3 KB of JSON is safe. Titles are capped (plan) to stay well below that.
- **Headers** (RFC 8030 §5.2–5.4):
  - `TTL` (required) is how long the push service keeps an undelivered message.
  - `Urgency` is one of `very-low | low | normal | high`.
  - `Topic` (up to 32 base64url characters) makes a newer message replace an undelivered older one with the same topic.
  Source: https://www.rfc-editor.org/rfc/rfc8030
- **Responses**:
  - 201 Created means the service accepted the message.
  - 404 and 410 mean the subscription is gone, so the row is deleted.
  - 413 means the payload is too large.
  - 429 means rate limited (may carry `Retry-After`).
  - Any other status is a failure.
  Sources: RFC 8030 §5 and §7.3; https://developer.chrome.com/blog/web-push-interop-wins (status handling).
- **VAPID**: an ES256 JWT (`aud` is the push service origin, `exp` at most 24 h ahead, `sub` is an `https:` or
  `mailto:` contact). Apple rejects `localhost` subjects with `403 BadJwtToken`.
  Source: https://www.rfc-editor.org/rfc/rfc8292 (details under Crypto below).
- **Push service hosts** in current browsers:
  - `fcm.googleapis.com` (Chrome, Edge on Android, Samsung Internet, Opera, Brave);
  - `updates.push.services.mozilla.com` (Firefox);
  - `*.notify.windows.com` (Edge on Windows);
  - `*.push.apple.com` (Safari, iOS).
  Source: the brief; https://openpwa.net/compatibility/web-push/

## Crypto: our own `node:crypto` module, not `web-push`

**Why not `web-push`.** Registry facts, read 2026-12-18 from https://registry.npmjs.org/web-push:
- 4.0.0 was published 2026-11-06 and has one maintainer.
- Its licence is **MPL-2.0**, which is not on the constitution's list of permissive licences for direct runtime
  dependencies (MIT, MIT-0, Apache-2.0, BSD, 0BSD, ISC).
- Main decided on 2026-12-18 not to add it and not to amend the constitution.
- Its sender also uses `https.request` only, so it could not reach the plain-`http` fake service anyway.
- The other libraries the brief looked at (`@pushforge/builder` 2.0.5, `@block65/webcrypto-web-push` 2.0.0) have
  unverified maintenance. They are rejected too.

What the module (`src/lib/push/crypto.ts`) implements, all with `node:crypto`:

- **VAPID key pair**: `generateKeyPairSync("ec", { namedCurve: "P-256" })`.
  - Public key: `export({ format: "jwk" })` gives `x` and `y`, and the raw uncompressed point is `0x04 ‖ x ‖ y`
    (65 bytes). As base64url, this is the `applicationServerKey` and the `k=` value.
  - Private key: the JWK (`d`, `x`, `y`) is stored, with `d` encrypted. It is loaded back with
    `createPrivateKey({ key: jwk, format: "jwk" })`.
  Source: https://nodejs.org/api/crypto.html#cryptogeneratekeypairsynctype-options
- **VAPID header** (RFC 8292 §2–3):
  - the JWT header is `{"typ":"JWT","alg":"ES256"}`;
  - the claims are `aud` (push service origin, `scheme://host`), `exp` (now + 12 h, at most 24 h) and `sub` (an
    `https:` or `mailto:` contact; Apple rejects `localhost` with `403 BadJwtToken`);
  - the signature is `sign("sha256", data, { key, dsaEncoding: "ieee-p1363" })`, the 64-byte raw `r‖s` that JOSE
    requires, not DER;
  - the header is `Authorization: vapid t=<jwt>, k=<base64url public key>`.
  Sources: https://www.rfc-editor.org/rfc/rfc8292, https://www.rfc-editor.org/rfc/rfc7518#section-3.4 (ES256 signature
  format), https://nodejs.org/api/crypto.html#cryptosignalgorithm-data-key-callback (`dsaEncoding`).
- **Payload encryption** (RFC 8291 §3–4 over RFC 8188 `aes128gcm`):
  1. Make a fresh P-256 key pair (`as_public`, `as_private`) and a 16-byte random `salt` per message.
  2. `ecdh_secret` = ECDH(`as_private`, `ua_public`), with `createECDH("prime256v1")`, `setPrivateKey` and
     `computeSecret`.
  3. `IKM` = HKDF-SHA256(salt=`auth_secret`, ikm=`ecdh_secret`,
     info=`"WebPush: info\0" ‖ ua_public ‖ as_public`, 32).
  4. `CEK` = HKDF(salt=`salt`, ikm=`IKM`, info=`"Content-Encoding: aes128gcm\0"`, 16), and
     `NONCE` = HKDF(…, info=`"Content-Encoding: nonce\0"`, 12). Both use `hkdfSync("sha256", …)`.
  5. The record is `plaintext ‖ 0x02` (last-record delimiter, no further padding), encrypted with AES-128-GCM as one
     record; the 16-byte tag is appended.
  6. The body is the header `salt(16) ‖ rs=4096 (uint32 BE) ‖ idlen=65 ‖ as_public(65)` (86 octets), followed by the
     ciphertext.
  7. The request headers are `Content-Encoding: aes128gcm` and `Content-Type: application/octet-stream`.
  Sources: https://www.rfc-editor.org/rfc/rfc8291, https://www.rfc-editor.org/rfc/rfc8188,
  https://nodejs.org/api/crypto.html#cryptohkdfsyncdigest-ikm-salt-info-keylen
- **Test vector**: RFC 8291 Appendix A gives fixed `as_private`, `ua_public`, `ua_private`, `salt` and `auth_secret`.
  It also gives the intermediate values (`ecdh_secret`, `PRK_key`, `IKM`, `PRK`, `CEK`, `NONCE`), the 86-octet header
  and the final message for the plaintext "When I grow up, I want to be a watermelon". Unit tests inject the fixed key
  and salt and compare the intermediate values and the final body byte for byte. That is why the encrypt function takes
  an optional `{ asPrivate, salt }` for tests.
  Source: https://www.rfc-editor.org/rfc/rfc8291#appendix-A
- The same RFC 8291 steps run in reverse (ECDH with `ua_private`) are the decrypt helper in `e2e/push.ts`. A
  round-trip unit test (encrypt with a random key, decrypt) covers the non-vector path.

Alternatives considered:
- **`web-push` 4.0.0** (MPL-2.0): rejected (see above).
- **A pg-boss `startAfter` job per task**: every reschedule or completion would have to cancel jobs. Rejected in favour
  of a one-minute sweep with claim rows (the pattern already in `src/lib/task-reminders.ts`).

## Testing facts

- Headless Chromium has no push service, so `pushManager.subscribe()` cannot return a real endpoint there (**verify**).
  E2E stubs `PushManager.prototype.subscribe`/`getSubscription` with `page.addInitScript`. The stub returns a
  subscription whose endpoint is the fake service and whose keys come from a P-256 key pair generated in the test, so
  the test can decrypt what the server sent (RFC 8291 decryption is about 25 lines of `node:crypto` with `hkdfSync`).
- Playwright grants the notification permission with `context.grantPermissions(["notifications"])`.
  Source: https://playwright.dev/docs/api/class-browsercontext#browser-context-grant-permissions
- The Chrome DevTools Protocol has `ServiceWorker.deliverPushMessage({ origin, registrationId, data })`, and
  `ServiceWorker.workerRegistrationUpdated` reports the registration id. Together they deliver a push event to our real
  `sw.js` without a push service. The test then reads `registration.getNotifications()` (**verify**: headless shows
  notifications to `getNotifications`).
  Source: https://chromedevtools.github.io/devtools-protocol/tot/ServiceWorker/#method-deliverPushMessage (checked in
  `browser_protocol.json`, 2026-12-18)
- The service worker registers only in production builds, which the e2e compose stack is (`src/components/service-worker.tsx`).

## T001 verification (2026-12-18)

Checked with Playwright 1.66 against a throwaway `localhost` page whose `sw.js` posts a message and then calls
`showNotification` on `push`, plus the WebKit source.

- **Headless Chromium refuses `pushManager.subscribe()`**: confirmed. Both the default headless shell and the new
  headless mode (`channel: "chromium"`) reject with `AbortError: Registration failed - permission denied`, even with
  the permission granted. E2E stubs `subscribe`/`getSubscription` as planned.
- **The default headless shell reports `Notification.permission === "denied"`** even after
  `context.grantPermissions(["notifications"])`, so `showNotification` throws there and the Account section would show
  "blocked". The new headless mode reports `"granted"`.
- **`ServiceWorker.deliverPushMessage` plus `registration.getNotifications()`**: confirmed in the new headless mode.
  A declarative payload and a non-JSON payload each left one notification (titles "Decl" and "Hydrophone").
- **Approach used**: `push-reminders.spec.ts` runs in its own Playwright project with `channel: "chromium"` (new
  headless) and asserts with `getNotifications()`; no `postMessage` fallback in `sw.js` was needed.
- **Safari `subscribe()` without a gesture once permission is granted**: allowed. `PushManager::subscribe` in
  WebKit (`Source/WebCore/Modules/push-api/PushManager.cpp`) consumes a transient activation only when the permission
  is `default`; with `granted` it subscribes directly. PushSync can therefore re-subscribe on a key change.

## Decisions

1. No new package. VAPID (ES256 JWT) and aes128gcm encryption are in `src/lib/push/crypto.ts` on `node:crypto`,
   checked against the RFC 8291 Appendix A vector. Sending uses `fetch`.
2. Generate the VAPID key pair on first use and store it in `app_setting` (`web_push`), with the private key encrypted
   (`encryptSecret`, AAD `app_setting:web_push:private_key`). No new env var.
3. Use the declarative payload shape for every browser, and give `sw.js` a `push` handler that always shows a
   notification.
4. Allowlist endpoint hosts, require that DNS answers are public, follow no redirects, and use a 10 s total timeout.
5. Run a one-minute sweep with claim rows for timed reminders. The 07:00 summary push reuses the morning email's
   claim table, with a `channel` column added.
