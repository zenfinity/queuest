# Changelog

## [1.83.4] — 2026-12-20

### fix: in a Safari tab, the cursor now arrives with the keyboard, not 1.5 seconds later (follow-up to #402)

1.83.3 fixed "+ Add" in the Home Screen app. In a Safari tab the keyboard did come up, but the cursor only reached the search field after a pause. Reported by hand, with a log from the phone taken from the Queue's "+ Add" and from a list's "+ Add".

- **Why.** 1.83.3 moves focus to the field when the keyboard is up, which it reads as the visible part of the page being much shorter than the window. In the Home Screen app only the visible part shrinks (797 to 401 pixels), so that works. In a Safari tab the window shrinks with it (655 to 373, then 573 to 326), the two never differ, the keyboard was never seen, and focus moved only when the 1.5 second fallback ran out.
- **The fix.** The keyboard is now measured against the taller of the window and how tall the visible part was when the keyboard was asked for (recorded once, at the tap, before the keyboard starts). A drop of 100 pixels or more from that is the keyboard, in the Home Screen app and in a Safari tab alike. In the log from the Lists page this would have moved focus about 130 ms after the tap, instead of 1.5 seconds.
- **The page itself was not slow.** In the same log the Add page was there 31 ms after the tap on a list's "+ Add"; the wait was the fallback above. The fallback stays for a keyboard that never shows (a hardware keyboard).

Tests: a Safari-tab case in `focus-bridge.test.ts` (the window and the visible part shrink together); the height is taken at the first tap and not at a second one made with the keyboard already up; and it is forgotten once the throwaway input is released. The phone-sized e2e has a Safari-tab case too, with the 1.5 second fallback pushed out of the way so that only the keyboard can move focus. Three deliberate breakages (measure against the window alone, take the height at every tap, never forget it) each fail a test aimed at them.

## [1.83.3] — 2026-12-20

### fix: on an iPhone's Home Screen app, "+ Add" now keeps the keyboard up (follow-up to #402)

1.83.2 worked in Safari and still failed in the app saved to the Home Screen: the search field was focused (the ring was there) but no cursor and no keyboard, so a tap into the field was still needed. Reported on a real phone, with a log of what the page did from a diagnostic build.

- **Why.** The throwaway input from 1.83.2 raises the keyboard in the tap, and the Add page then moved focus to the real field. In the Home Screen app the page is there about 40 ms after the tap (no browser around it, everything cached), but the keyboard takes about 170 ms to start. Focus moved from the throwaway input to the field before the keyboard had started, and iOS then never started it. Safari is slower to load the page, so the move came after the keyboard and it worked there.
- **The fix doesn't use a timer.** The move now waits for the keyboard itself: when it comes up, the visible area of the page gets shorter (797 to 401 pixels on that phone) and the browser says so. Focus moves then. A fast page waits for the keyboard; a slow connection, where the page arrives after the keyboard, moves at once; neither depends on how long anything takes. On the phone, in a diagnostic build with the same waiting, the keyboard was up 170 ms after the tap, focus moved at once after that, and the keyboard was still up 2.5 seconds later; the cursor was in the field.
- **When there is no keyboard to wait for** (a hardware keyboard on an iPad, or a browser that can't say), focus moves after 1.5 seconds anyway. Anything typed into the throwaway input meanwhile goes into the field, so a hardware keyboard loses no letters. If the person taps somewhere else while it waits, focus is not taken from them.
- Desktop is unchanged: no throwaway input, and the field takes the cursor at once.

Tests: `handOffTo` in `focus-bridge.test.ts` against a stand-in for the keyboard (a visible area that shrinks and says so): stays on the throwaway input until the keyboard is up however long that takes, then moves with nothing focused in between; at once if the keyboard is already up; ignores a resize that isn't a keyboard; the fallback with and without `visualViewport`; stops listening afterwards; leaves focus alone if the person tapped elsewhere or put the keyboard away; carries typed text over without overwriting; a newer tap isn't undone by an older wait; and no throwaway input means focus at once, as on a desktop. The phone-sized Chromium e2e now stands in for the keyboard too, with the 1.5 second fallback pushed out of the way, so that only the keyboard can move focus: focus stays on the throwaway input while the page waits, moves when the keyboard "comes up", at once if it was already up, after the fallback if it never does, and typed text isn't lost. Seven deliberate breakages (move at once, no fallback, listener not removed, steal focus from whatever has it, drop typed text, an older wait releasing a newer tap, release not stopping the wait) each failed a test aimed at them; one of them first exposed a test that could not tell (now strict).

**What was checked where.** The waiting itself ran on a real iPhone in the Home Screen app (the diagnostic build above) and worked. This release also adds carrying typed text over and the "still has focus" check, which only the tests cover, and the e2e checks the mechanism in Chromium with a stand-in keyboard, not iOS. There is no simulator here (Xcode isn't installed), so the pull request's preview deploy is the first run of this exact code on a phone.

## [1.83.2] — 2026-12-20

### fix: on an iPhone, "+ Add" now opens the keyboard on the search field (#402)

1.83.0 put the cursor in the Add page's search field, and on an iPhone it did nothing: no cursor, no keyboard. That entry said the cursor would be there either way and that was a guess. Reported by hand on a real phone after 1.83.0.

- **Why.** iOS Safari raises the keyboard only for focus that is set inside the tap itself. The Add page is loaded after the tap, so its own `focus()` runs too late and the browser ignores it. A desktop browser has no such rule, which is why it worked there and in every test.
- **The fix is the usual workaround.** On a touch device, a tap on a link that opens Add focuses a throwaway, invisible search input right then, inside the tap, which raises the keyboard. The page keeps that focus through the navigation, and when the real search field exists it moves focus there; focus moving from one input to another leaves the keyboard up. The throwaway input is then removed (and removed by itself after 4 seconds if no page ever claims it).
- **SvelteKit would undo it.** It blurs the focused element just before it renders the next page, which puts the keyboard away again. So the tapped link is marked `data-sveltekit-keepfocus` for that one click (SvelteKit reads it in its own click handler).
- **Where it applies.** One listener for the whole page, so every "+ Add" is covered without touching any of them (the Queue's, Lists', a list's own, a shared list's), using the same rule as before for when the cursor should go to the field. Not on a desktop (`any-pointer: coarse` is false), not offline (the field is disabled then and the cursor waits for the connection, as in 1.83.0), not for a new-tab or modified click, and not for a link to a search or to onboarding.
- **Not verified on an iPhone.** There is no iOS device or simulator here (Xcode isn't installed), so this is the standard fix for the cause above, not something I have seen work. The pull request has a preview deploy to try it on a phone before it is merged.

Tests: `opensAddForSearch` as a table, and `focus-bridge.test.ts` (the input is focused, search-shaped, invisible, held once, released, and gone by itself; which clicks raise it and which don't). A phone-sized, touch-emulated Chromium e2e checks what Chromium can: the throwaway input takes focus in the tap, hands it straight to the search field with nothing in between (an empty gap is the keyboard going away), and is gone at once; the same for a list's own "+ Add"; and nothing is raised for a search or onboarding, or with a mouse. Five deliberate breakages each failed a test aimed at them (never keep focus, don't accept the bridge as "nothing else has focus", never release it, never raise it, raise it for a mouse). The first run of one of them showed a weak assertion (an auto-wait hid a leftover input behind the 4 second timeout), now strict.

## [1.83.1] — 2026-12-20

### docs: the README screenshots are retaken by a script, and the README text catches up with the app (#390, #391)

The six screenshots in the README were taken by hand (the newest on 2026-09-15) and were not retaken when the app changed around them. They still showed the old navigation, a "Budget | Add | Queue | Lists | Settings" bar, and the README text had fallen behind in a few places too.

- **`npm run screenshots`** retakes all six into `docs/screenshots/`, from the same six titles and two lists every time. The titles are a snapshot in `scripts/screenshot-titles.json` (real TMDB data, trimmed to the fields the app stores, captured through the app's own Add flow), so a run needs no TMDB key; posters and logos still load from TMDB's image CDN. It drives a real browser through the built app, builds and starts one if nothing is on port 8788, and stops what it started. The Sync image signs up a throwaway account in the **local** database. `-- --only a,b` retakes some.
- **`npm run screenshots -- --check`** says which images may be out of date: for each one, the commits since its last commit on the source files it shows (the layout, the Add button and the dock for the queue, Lists and Gantt images, plus the page or view itself; the landing page for its image; the Settings page for Sync). Read-only, only warns, and always exits 0, so it is not a CI step. "May" is deliberate: a change to a file doesn't always change what the picture shows. This is the in-repo version of what a comment on #390 proposed; the external tool it mentioned isn't used.
- **The images are retaken** with the new nav (Queue and Lists tabs, "+ Add"), the dock's Watched and Caught up controls, Keep and Start labels on the Gantt lanes (three services subscribed, Peacock not), an open list on the Lists page, and the landing page as it is now. The Gantt and Lists images are cropped to what they show.
- **README text (#391).** The landing caption said "service-aware queue filters", which the hero doesn't show; it now says what it shows. The other captions match the new images. Activity-log Undo said a removed title comes back "with its note", but notes have had no UI since 1.74.0; it now says "its lists and progress". New: a one-line orientation (the tabs, Settings, "+ Add"), the hidden-titles note from 1.61.0 ("2 watched hidden · 1 hidden by service filter"), "More results" on search (1.50.0), the expired-sign-in banner (1.50.0), and a Screenshots section under Development.
- **So it doesn't drift again:** a line in `docs/ARCHITECTURE.md` §11 (changed the nav, the dock, the Add button or the landing page → retake and look), and a checkbox in the pull-request template.

Not changed: no app code, no tests. Checked by running the script twice from a cold start (build, server, six images, server stopped) and opening every image.

## [1.83.0] — 2026-12-20

### feat: the cursor is in the search field when you open Add (#402)

Clicking "+ Add" opened the page with the cursor nowhere, so searching took a click or a Tab first, on the most common thing the app does. Now the cursor is in the search field and typing goes straight into it, from the Queue's "+ Add", from Lists, from a list's own "+ Add", and when the address is typed.

- **When it doesn't.** Not when the page opens on a search that is already in the address (`/add?q=…`, which is also where `/search?q=…` redirects): the results are what to look at. And not in onboarding (`?onboarding=1`), where the setup screen comes first and a focused field would pull the page past it. That second case is my call and wasn't in the issue; it isn't an "Add click".
- **Phones open the keyboard too**, with no exception for touch. Not checked on an iPhone: iOS Safari is known to focus a field without raising the keyboard when the focus isn't a direct result of a tap, and this one follows a page load. The cursor will be there either way. If the keyboard stays down, say so and I'll look at the usual workaround.
- **Offline.** The field is disabled when there is no connection, and a disabled field can't take focus. So the cursor waits, and goes into the field when the connection returns, but only if nothing else has taken focus in the meantime, so it never pulls the cursor away from something you moved to. A hard load while offline is covered too: the page mounts before the layout has read the browser's online state, so the page asks the browser itself.
- **`Alt+←/→` is untouched, and needs nothing.** #402 planned to let the tab shortcut through when the search field is empty, because autofocus had once stopped it working on Add (#174). That no longer applies: since Add stopped being a tab (#371) the shortcut does nothing on `/add` whether or not a field has focus, the search field is the only `type="search"` input in the app, and it only exists on `/add`. A change to the guard would have no effect on anything, so I left it out.

Tests: `wantsSearchFocus` (the rule above, as a table); a new `e2e/add-focus.spec.ts` with seven cases: from Queue (and that the next keystrokes land in the field), from Lists, by address and from a list's own "+ Add", a page opened on a search, onboarding, opened offline then back online, and opened offline with focus moved elsewhere before the connection returns. Four deliberate breakages (never focus, ignore the search and onboarding rule, take focus from something else, trust only the app's own online flag) each failed the test aimed at them.

## [1.82.0] — 2026-12-20

### feat: the landing page tells visitors about sharing, import and offline, and two claims now match the app (#392, #393)

The landing page had six feature cards and never mentioned sharing, which is the largest area of 1.x work, or import, or that the app opens without a connection. Two of the things it did say were wrong. Both come from checking the page against the code and the README.

- **Two new cards, eight in all.** The grid is two columns, so eight keeps it even. *Watch together* sits after Lists: turn any list into a shared one; everyone you invite adds titles, ranks their top five and marks what's watched; the titles are end-to-end encrypted. *Bring your list, take it anywhere* sits after Sync: import from Letterboxd or IMDb or paste a list; add Queuest to your Home Screen and your queue opens even without a connection. I checked each claim before writing it. Two came out narrower than the first draft in #392: it says "the titles" are encrypted, not "it", because a shared list's name is stored in the clear on purpose (so an invite can say what you're being invited to), and it says your queue *opens* without a connection, not that it "works offline", because Add's search needs one.
- **"Set your watch budget" now says hours a week** (#393). It said a month. Onboarding asks for weekly hours (default 6) and then shows the month it comes to, so a visitor who typed a monthly number into the weekly field got four times the budget.
- **"Yours, not ours" no longer promises "delete everything in one click"** (#393). The control is Settings → Danger Zone → Reset everything. It asks you to confirm, so it is two clicks, and it wipes the queue and preferences on this device (a synced account is deleted separately, in the same section). The card now says "wipe it whenever you like".
- **The hero is untouched.** It matches the app's Grid, List and Gantt views. The README's landing screenshot is out of date now and is redone in the screenshots change (#390).

Tests: a new `e2e/landing.spec.ts`, the page's first. The features grid has eight cards (and the two new headings); "Start a queue" goes to `/add?onboarding=1`; and the budget step names the same unit that onboarding's own field does, so the two can't drift apart again. On the old page the first and third fail (6 cards found, "a month" found), and they pass on the new one. Not tested: the wording of the other claims, which a test would only restate. Checked by eye, in the dev preview, in dark and light and at a 375px width (no sideways scroll).

## [1.81.8] — 2026-12-20

### chore: `getRuntime` says each thing once, for movies and for TV (#389)

`getRuntime` in `tmdb.ts` was 151 lines, most of them repeats. The 12-field result was written out three times (a failed request, a movie, a TV show), the cast mapping twice, and two long inline types for the TMDB response repeated the same `credits`, `external_ids`, `genres` and `backdrop_path`. Nothing was broken and nothing a caller sees changes.

- **Split by kind.** `getRuntime` now only builds the request, returns the empty result for a failed one, and hands the response to `movieRuntime` or `tvRuntime`. Each fills in only what is its own (a movie's release dates, companies and director; a TV show's seasons, networks and creator).
- **Said once.** `emptyRuntime()` is every field empty, used for a failed request and as the starting point each kind fills in, so a field added to the result has one place to get its empty value. `titleFields()` holds what both kinds read the same way: genres, cast (the first eight, with a `null` picture when TMDB has none), IMDb id and backdrop. The response types are named (`TmdbMovieResponse`, `TmdbTvResponse`) over one shared `TmdbTitleResponse`.
- **Tests first.** The existing tests checked one field at a time, and nothing covered a failed request. `tmdb.test.ts` now pins the whole result for a movie, a TV show and a failed request (404 and 500), that all three have exactly the same twelve fields, the eight-person cast cap, the request URL for each kind, and the runtime fallbacks. They passed on the old code before the change and pass unchanged after. Six deliberate breakages (a shared empty object, a wrong cast cap, a kind that forgets the empty starting point, a movie without the shared fields, TV asking for release dates, a changed failure result) each failed tests.

## [1.81.7] — 2026-12-19

### chore: `undoStatus` says each rule once for your queue and for shared lists (#388)

The function that decides whether an activity entry can be undone had one `switch` for your own queue and a second, nearly identical one for a shared list. The `watched` and `seasons` cases were copied line for line, and the scopes differed only in how a title counts as gone: your queue keeps a removed title's row with a `removed` flag, a shared list simply has no row. A new rule (a new "can't be undone" condition) had to be made twice. Nothing was broken, and no answer changes.

- **One `switch`.** Whether the title is there is worked out once (`row`, or nothing when it is gone, however that scope says so), and `watched`, `seasons` and `added` use it. What really differs stays in its own place, with a comment: `removed` (a title with no row at all is "can't be restored" in your queue, but in a shared list that is just what removal looks like), `added` (in a shared list only the owner removes titles), and `tagged` / `untagged` (list membership is your queue's alone).
- **A table first.** A new test in `activity-undo.test.ts` runs `watched`, `seasons`, `added` and `removed` through both scopes with the same 25 situations, written down with both expected answers, including the order the checks run in (the entry's own validity, then whether the title is there, then whether it changed, then who is asking). It passed on the old code before the change and passes unchanged after. Breaking each rule on purpose (the owner check before the change check, the removed flag ignored, the shared list using the queue's "can't be restored", state judged before presence) made it fail.

## [1.81.6] — 2026-12-19

### chore: the Queue and Lists pages open the shared lists with one function (#387)

Both pages carried their own copy of `loadSharedMembership`, the code that opens every shared list to work out which lists each title is on (for the list chips and the detail panel). The copies had already drifted: the Lists page also counts the removal requests waiting on the owner (added in 1.80), and the Queue page did not, with no reason for the difference. Nothing was broken, and nothing on screen changes.

- **`loadSharedMembership(collections, colors)`** is now in `$lib/shared-membership.ts` and returns `{ membership, loaded, requestCounts }`. Each page keeps what it uses: both take `membership` and hand `loaded` to the watched-state reconcile; Lists also takes `requestCounts`. The Queue page now computes the counts too and ignores them, which costs a count over items already in hand.
- **`readString`** in `storage.ts` replaces `loadPref`, which both pages had word for word (the sort and view preferences). Same behaviour: the stored string, or the fallback if there is none or storage can't be read.

**Tests.** The new function has its own unit tests (grouping, the colour fallback, a list that fails to open being skipped without an error, and the request counts: owner lists only, a title counted once, removed titles not counted, no count for a list that failed). The Queue page's half had no test at all, so a new end-to-end test checks that a title on a personal list shows a second chip once that list is shared; I confirmed it fails when the Queue page's loader is broken.

**Left as they were**, and why: `toggleSelected` is not the same function on the two pages (the Queue's also disarms its bulk-remove), and with `toggleSeason` and `handleDndConsider` each is three or four lines over state that belongs to its own page or component, so a shared module would cost more than it saves.

## [1.81.5] — 2026-12-19

### chore: one way to send a JSON request from the client (#386)

Client code spelled out the same request in 19 places: the method, `headers: { 'Content-Type': 'application/json' }`, and `body: JSON.stringify(...)`, in eight files, one of them a private helper that four sign-in calls shared, so 22 requests in all. (The issue counted 20 places; one was already gone with 1.81.1.) A call that forgot the header, or used the wrong method, would only show up as a 400 from a route. Nothing was broken, and no request changes: every one sends the same bytes it did.

**What it is now**

- `jsonInit(method, body)` in `http.ts` returns the request options: the method, the one header, the stringified body. It is only options, so it works with any `fetch`, including `push.ts`'s injected `env.api` and a plain `fetch`. `report-failure` adds its `keepalive` by spreading it.
- `apiJson(url, method, body)` in `api-fetch.ts` is `apiFetch` with a JSON body. The response comes back untouched, so every caller's own error handling still runs. The six shared-list calls in `collection-actions.ts` use it.
- The other 16 requests keep the `fetch` they had, now with `jsonInit`: push, keypair, import, settings, release refresh and failure reports, and **sign-up, sign-in, recovery and the passphrase change**. Those four deliberately stay on a plain `fetch`: through `apiFetch` a wrong passphrase (a 401) would raise the app-wide "sign-in expired" banner on someone who is mid-sign-in. `sync-account-actions.ts`'s private `postJson` is gone; it was this helper under another name.

**How it is checked**

- Before anything moved, each of the 22 requests got a test pinning what it sends: the URL, the method, the single header, the body's exact keys, and that nothing else is set. They were green on the old code and unchanged after. `expectJsonRequest` in `test-fixtures.ts` is that shape, written once.
- Which `fetch` each call uses is pinned too, in both directions: a 401 to each of the six shared-list calls flags the expired sign-in, and a 401 to sign-up, sign-in, recovery and the passphrase change does not. I broke this on purpose to check the tests see it (sign-in through `apiFetch`, rename through plain `fetch`, the header dropped, a method swapped): each made a test fail. The first version of the "does not flag" test did not catch the sign-in case, because the flag is set a few ticks after the call returns; it now waits.
- New unit tests for both helpers, and `keypair.ts` has its first test file.

## [1.81.4] — 2026-12-19

### chore: every API route opens the same way, written once (#385)

Nearly every route began with the same four steps typed out by hand: refuse a cross-site request, check the caller is signed in, check the database is there, apply a rate limit. Across about thirty routes that made about as many copies, with the rules (the order, the messages, which counter) living in each one, so a change meant finding all of them and a new route copied whichever it found first. Nothing was broken, and no route's behaviour changes.

**What it is now**

- `$lib/server/guards.ts` has three helpers. `requireAccount` is for a signed-in account: it refuses a cross-site write (403), a signed-out caller (401), a missing database (503, with the route's own message) and an account over its limit (429), in that order, and hands back the user and the database. `requireDb` is the same for a route with no account yet (sign-in, sign-up, recovery, an invite's preview). `limitByAddress` counts a request against the caller's address, for the routes anyone can call.
- 22 routes (every one that had the opening) use them: sync, the account and its keys, passphrase and recovery code, sign-in, sign-up and recovery, collections and everything under one, invites, push, the notify signal, and the search, title, person and failure routes. `api/push` lost its own private copy of the same thing.

**How it is checked**

- `route-prelude.test.ts` is one table of every route's opening: for each route and method, what a cross-site request, a signed-out one, a missing database and an exhausted limit each get, with the exact message and the exact counter name and limit. It was written against the hand-written code first and passed unchanged after each family of routes moved, which is what says the helpers do what the copies did. It also lists the route files and fails by name when one has no row, so a new route can't skip the opening.
- `guards.test.ts` pins the helpers themselves: the order, that a refused request is never counted against a limit, that each account and each name has its own counter, and that the counter is the same key a hand-written limiter would have used.

**Left hand-written on purpose**

- `api/collections/[id]/notify` takes the origin, sign-in and database steps from the helper but keeps its limiters where they are: they run after the id and the body are checked, so a caller can't fill the limiter's table with ids it made up (#384). Bending the helper to carry that would hide the order that matters.
- `auth/me`, `auth/signout`, `share`, and the routes that only check the origin and a setting (`feedback`, `import-fetch`, `import-search`, `major-providers`, `refresh-providers`) have no shared opening to take.
- The five address-limited routes (`title`, `search-more`, `search-suggestions`, `person-external-id`, `failure`) keep their own origin check and "not configured" 503, which sit between other steps; only the limit moved.

**For tests:** a read handler now reads `request` (to see that it is a read), so a test that builds a fake GET event needs one. The existing ones were updated; nothing else about them changed.

## [1.81.3] — 2026-12-19

### chore: push's server side, with each rule written once (#383)

A review of 1.81.0 found places in web push where two copies of one rule could drift apart, or a name or comment said less than the code did. Nothing was broken. One behaviour does change, and it is in the user's favour: signing out can now always forget a device (below).

**Each rule once**

- **The shape of a device's keys** (a 65-byte point starting with 4, and a 16-byte secret) was checked when a device registered and again when sending. It is now `isValidPushKeys`, used by both.
- **What a list id looks like** was written twice, loosely for the push payload (any uuid) and strictly for the server (v4, which is what the server mints). It is now one definition in `$lib/collection-id.ts`, outside `server/` because the service worker reads it too. The push payload is therefore as strict as the server already was; ids are always v4, so nothing real is affected.
- **Forgetting devices** had two functions that ran the same statement. It is now `removeSubscriptions`, taking a list.
- **How long an alert may wait** had a constant in `notify.ts` and a hidden default in the sender that no code used. `ttl` is now required, so the constant is the only place.
- **The VAPID key** is parsed once per isolate and shared by Settings and the notify signal, instead of re-parsed and re-imported on every request.
- **"Is this the same title?"** was spelled out by hand in four places in `collection-actions.ts` (all the removal-request and shared-list item changes). They now use `itemKey`, the one definition the merge engines use.

**Saying what it means**

- **`DELETE /api/push` checks only that it was sent an endpoint** (a non-empty string under 1,024 characters), not that the host is on the allowlist. That list decides where the Worker may *send*; using it to decide what an owner may *forget* meant that if a host were ever removed from it, devices registered under it could no longer be forgotten, and sign-out's cleanup would quietly fail for them.
- The notify endpoint's description now sits on `POST`, where an editor shows it, and the constant that was named like a value is `accepted()`.
- `deliverToUser` returns nothing; nobody read what it returned. `pushEnabled` says that an account with no row reads as on.

**Left as it was:** `requestRemoval` still works out whether *this* call made the request by comparing the entry before and after, rather than having `moveRemovalRequests` report it. Doing that would change the return type of three functions for the same result, since a concurrent request on another device is already collapsed into one alert by the burst window.

Tests: `isValidPushKeys` (wrong lengths, wrong first byte, not base64url, and that `encryptPayload` holds to it), the one key per secret, `DELETE` forgetting a device registered under a host that is no longer allowed, `DELETE` refusing every non-endpoint, and a push that names a uuid which isn't a v4 being ignored. `collection-id.test.ts` is the old list-id tests, moved with the rule.

## [1.81.2] — 2026-12-19

### fix: the notify limiter's memory could be grown without limit, and no longer can be (#384)

The endpoint a member's device calls to tell a list's owner something happened (`POST /api/collections/:id/notify`, new in 1.81.0) counted requests per list and member in memory, and did so before checking that the caller was in the list. The list id is the caller's own, and a well-formed random one is still a valid id, so one signed-in account could make the Worker remember a new counter for every id it tried. A comment in the route claimed malformed ids were the only way to do that, which was wrong for well-formed ones.

The limiter's table was also not built to be big. Once it held 5,000 keys, every new key walked the whole table looking for expired ones: about 235 µs per request at 5,000 keys and 1.1 ms at 30,000, so the cost of a flood grew with its own size.

Fixed in three parts, none of which changes what a real user sees:

- **The route limits per account first, then per list.** A new per-account cap (60 an hour, across all lists) runs before the database is read, so a stream of made-up ids is refused cheaply and costs one counter however many ids it tries. The per-list-and-member limit is unchanged (10 an hour) but now runs only after membership is confirmed, so its counters exist only for real lists.
- **The limiter's table has a ceiling** (20,000 keys). Past it the oldest key is forgotten to make room, which lets that one caller through once more; for an approximate limiter that is the right trade for a bounded Worker. A key that starts a new window moves to the back, so a caller who keeps coming isn't the one forgotten.
- **Sweeps are spaced out** to at most once every 10 seconds, instead of on every new key past 5,000.

Measured with the same test as before: the per-insert cost is now flat at about 0.4–4 µs from 1,000 keys to 30,000, and the table stops at 20,000.

Tests: the limiter's new ceiling, the spacing of its sweeps and the move-to-back rule (each checked to fail when its rule is removed), and in the route that a non-member trying 40 random list ids leaves one counter, that only real memberships start per-list counters, and that an account over its cap is refused before any database read without affecting anyone else. `docs/ARCHITECTURE.md` now says a limiter should be keyed by something the caller can't make up.

## [1.81.1] — 2026-12-19

### fix: the Notifications section waited for the server before it showed a switch it could use (#381), plus a tidy of the push client (#382)

Settings → Notifications picked what to show from the browser alone and only then asked the server for its settings. For as long as that request was in flight, which is a second or more on a slow connection, it showed a **Notify this device** switch whose key hadn't arrived. Tapping it said "Push alerts aren't set up on this server yet", with no permission prompt, and that message stayed on screen after the settings arrived and showed the opposite. It now says **Checking this device…** until both the browser and the server have answered, and shows nothing to tap before that, so neither state can be seen.

Behind it, with no other change to how push works:

- **One load state** (`loading`, `failed`, `ready`) replaces three variables that had to be kept in agreement.
- **Turning a device on reports why it didn't, not a sentence.** `enableThisDevice` returns `not-configured`, `blocked`, `dismissed`, `no-worker`, `refused` or `failed`, and the Settings control owns every sentence. That removes the reset-then-recompute that kept "blocked" from showing twice.
- **One `Switch`** replaces three copies of the track-and-thumb markup (two in Notifications, one for cancellation alerts).
- **One way to read a failed response's message** (`errorMessageOf` in `$lib/http`), shared by `throwIfNotOk` and the push client, and **one `registerSubscription`** for the two places that told the server about a device.

Tests: a new e2e holds `GET /api/push` open and checks that the section says it is checking, offers nothing to tap and shows no error, then offers the switch once released (it failed before this change). The push client tests now check the reason for each way turning a device on can fail, and `errorMessageOf` and `throwIfNotOk` have their own tests.

## [1.81.0] — 2026-12-19

### feat: an alert on your device when a member asks you to remove a title (#378)

Until now the owner of a shared list learned about a removal request (#376) only by opening the app. Now a device you choose can tell you.

- **Opt in per device, in Settings → Notifications.** Nothing is asked of the browser until you turn **Notify this device** on, and nothing happens on first load. The section only appears when you're signed in, since a device's subscription belongs to an account.
- **The alert is generic.** It says "A removal request in {list}" and opens that list. It never carries the title or who asked, and the server couldn't tell it either of those: it can't read a list. The alert is encrypted to your device, so the push service that carries it (Google, Mozilla, Apple) can't read it.
- **A burst is one alert.** Several requests on a list within ten minutes send one, and a repeat replaces the one still on your lock screen.
- **One switch pauses everything.** **Alerts for my account** (shown once this device is on) mutes every device at once without forgetting any of them.
- **iPhone and iPad are told what they need.** Web push reaches only an app added to the Home Screen (iOS 16.4 or later), so from a Safari tab Settings says exactly that instead of showing a switch that can't work. A browser that has blocked notifications, or has no push at all, says so too.
- **Failing never breaks anything.** If push is off, blocked, expired or the server isn't set up for it, the request still reaches the owner in the app exactly as in 1.80.0: the strip, the marker and the count.
- **Signing out, or deleting your account, drops the device**, so a signed-out phone isn't woken for an account it has left.

**Two things the server now knows in plaintext** (`docs/ARCHITECTURE.md` §3): a device's push subscription, linked to the account that opted it in; and that a member of a list signalled the owner at a given time (not stored: seen while handling it, and counted in memory for the rate limit). Neither says what the request was about.

**This needs a database migration and a Worker secret before it does anything**, both run by a person (see `CLAUDE.md`): migration `0008_web_push.sql` (a new table, and an account switch that reads "on" for everyone but changes nothing until a device subscribes), then the secret `VAPID_PRIVATE_KEY`, then the deploy. Until the secret exists Settings says "Alerts aren't set up on this server yet" and nothing is sent. The migration must be applied before the code is deployed: the new code reads the account switch and the new table, and deleting an account clears its devices, so against the old schema those would fail.

Details: the client signals with `POST /api/collections/:id/notify` and a body of `{ "kind": "removal_request" }` once `requestRemoval` has saved the request: a member of the list only (404 otherwise, the same as for a list that doesn't exist), rate-limited per list and member, and always answered with the same 202 so it can't be used to learn who has push on. The sender (`$lib/server/web-push.ts`) signs with VAPID and encrypts per RFC 8291 using WebCrypto alone, with no library; its tests include the RFC's own worked example, and it was also run under the Workers runtime to be sure. A subscription may only point at a known push service, because the Worker will post to it. A device the push service reports as gone (404/410) is forgotten; any other failure keeps it. The key is one secret, a JWK made by `npm run vapid:generate`, and the public half is derived from it. The service worker gained `push` and `notificationclick` handlers, and a push it can't read still shows a generic notification, since a browser withdraws permission from a worker that shows none. The endpoint and the per-account switch are what email alerts (#377) will reuse.

Tests: unit tests for the sender (the RFC example byte for byte, a receiver written separately reading every message, the VAPID token verified with its public key, which endpoints are allowed, what each push-service answer means), the notify endpoint (membership, rate limit, the burst collapsing, an owner who muted, a missing key, a deleted list, devices forgotten or kept, and that nothing but the list's name and the kind reaches a device), the device endpoints (validation, a device moving between accounts, the cap, one account unable to touch another's), the payload and what a tap may open, and the client flow (when it asks for permission, what it sends, rolling back if the server says no, sign-out). Real SQL was also run against the local database. A new `e2e/push-notifications.spec.ts` covers the Settings control end to end with the browser's push API faked, including an iPhone in a Safari tab and signing out; `e2e/removal-requests.spec.ts` now also checks that asking sends the owner's server nothing but the kind.

## [1.80.0] — 2026-12-14

### feat: members can ask the owner to remove a title from a shared list (#376)

Remove on a shared list was the owner's alone, and nothing said so: a member opened the same details panel that has **✕ Remove** on their queue and on every other list, and found no button. It read as a bug. Now a member has the button, and it asks.

- **A member's ✕ Remove** (in the details panel) confirms with "Hide this for you and ask {owner} to remove it for everyone?" and a **Hide and ask** button. It hides the title **for that member only**, records a request, and removes nothing for anyone else. The card's ✕ and the bulk "Remove from list" stay the owner's.
- **Nothing is lost.** The title is counted in the list's hidden-titles note ("1 you asked to remove"). Tap it to show the titles you asked about, marked "Asked to remove" (or "Kept by owner"), and **↩ Bring back** in the panel takes the request back and shows the title again. Showing them is per list.
- **The owner sees the requests** as a "Removal requests" strip on the list (who asked, with **Remove it** and **Keep it**), a "Removal requested" marker on the title, a notice with **Keep it** in its panel, and a count in the list's header ("1 removal request") that shows before the list is opened. **Remove it** removes the title for everyone, as it always has. **Keep it** clears the request and leaves the title where it is; it stays hidden for whoever asked until they bring it back. Nobody else is affected either way.
- **Owners are unchanged.** Their Remove still removes outright, and there is no exception for titles a member added themselves.
- **No notification yet.** The owner sees a request when they open the app. Telling them while they are away needs the server to learn something in plaintext, so it is its own decision: email is #377 and web push is #378, both related to the alerts backlog in #8.

**After this deploys, older open tabs and home-screen apps must reload before editing a shared list.** A request is a new field on shared titles, so the shared-list format goes to 7 (`docs/ARCHITECTURE.md` §6); a build from before would strip it on its next write. Until it reloads it can still read the list, and its write is refused with the usual "newer version of Queuest. Reload to keep editing it" message rather than losing anything. There is no database migration and nothing to run against production.

Details: a per-account `removal_requests` on shared items, `{ state: 'asked' | 'kept' | 'withdrawn', at }`, merged per account by the newer `at` (ties go to the state that hides least, so nothing is hidden by a clock accident) and stamped after the entry it replaces. One entry both hides the title for that member on every device and puts the request in front of the owner, so there is no second store to keep in step. Reading and writing it is `removal-requests.ts`; the actions are `requestRemoval`, `withdrawRemovalRequest` and `keepRequestedTitle`, which re-check against the merged list when they apply, so a Keep for a request that was withdrawn meanwhile does nothing.

Tests: unit tests for the helpers, the merge (either direction, ties, a stale `asked` losing to a withdrawn request, an owner's Keep surviving a member's older copy), the parser (the three states, junk dropped, `__proto__`-style keys refused, the 50-account cap), and the actions against a stubbed blob (own entry only, nothing removed, format 7, not re-stamped on a retry, one Keep for several requesters). A new two-person `e2e/removal-requests.spec.ts` runs the whole thing: ask, hidden for the member, the owner's count and strip and marker, Keep it, the member getting the title back, asking again, and the owner removing it for everyone.

## [1.79.0] — 2026-12-13

### feat: a title's TMDB and IMDb ids, to copy

The details panel now lists the ids a title goes by, so you can paste exactly the title you mean into another tool (a media manager, a spreadsheet, a bug report) instead of matching on a name and a year.

- **An IDs section at the bottom of the panel**, with a **Copy** button on each row. Tapping it puts the bare id on your clipboard, with no label or link around it (`603`, `tt0133093`), and the button says **Copied ✓** for a moment. If the browser refuses the copy it says **Couldn't copy**, and the id is select-all text, so you can still take it by hand.
- **TMDB's id names the kind**: "TMDB movie" or "TMDB TV", because TMDB numbers a movie and a show separately and one number can be both.
- **The same on every surface that shows the panel**: your queue, a personal list, a shared list, and a search result on Add.
- **A row is left out when the title has no such id.** A title added a while ago may not have an IMDb id yet, and TMDB has none for some; the IMDb ↗ link at the top of the panel follows the same rule.

Nothing about your data changes; the ids were already stored with every title, queue and shared list alike.

Details: `titleIds` (new `src/lib/title-ids.ts`) decides which ids a title has and what each is called, and `DetailPanel` takes an optional `tmdb_id` for it, since the panel's `id` is a queue row's own number (or a stand-in on a shared list) and only a search result's is TMDB's. Add passes it explicitly. Copying goes through the existing `copyText` helper, which falls back from the async clipboard API.

Tests: unit tests for `titleIds` (movie and show wording, a missing or blank IMDb id, a TMDB id that is not a real one, whitespace). A new `e2e/title-ids.spec.ts` checks both ids on the queue and the clipboard contents after each Copy, a title with no IMDb id, and a shared list's panel; the detail-panel parity spec now expects the IDs on every surface.

## [1.78.0] — 2026-12-09

### feat: "Only watched", the same as "Only caught up"

The Caught up control already cycles through three states: hide those titles, mix them in, or show nothing but them. Watched was still a plain on/off switch. It now works the same way, so you can look at just what you have finished.

- **One tap cycles it.** **Watched** (hidden, the default) → **✓ Watched** (mixed in with the rest) → **Only watched** → back to hidden. It is teal when included and orange when it is the only thing shown, like Caught up.
- **It is a button now, not a switch.** Its accessible name is "Watched titles: Hidden / Included / Only", the same wording Caught up uses. The old "Show watched items" switch is gone.
- **Only means only.** The queue, a personal list and a shared list all show nothing but watched titles, and the summary line says "only watched". Titles with something left to watch go too, and so do caught-up series: a series you are waiting on is not one you have finished.
- **Both on Only** shows watched and caught-up titles together.
- **The note says what is left out.** In Only mode the hidden-titles note reads "N not watched hidden", and tapping it goes back to the usual view. When the control is on Hide, the note still reads "N watched hidden" and tapping it mixes them in.
- **Counts still add up.** Every title is hidden by exactly one cause, so what you see plus what the note says is always the whole list. When both controls are on Only, what is left out is counted under Watched.

Nothing about your data changes, and the setting is still just for this visit, like the other filters.

Details: `queueControls.watchedOn` (a boolean) is now `queueControls.watched`, the same three-way mode as `caughtUp`, and `CaughtUpMode` is renamed `StateMode` since both controls share it. `hiddenByState` takes `{ watched, caughtUp }` and a new `stateFilterSummary` builds the summary line's wording, so the queue no longer spells it out inline.

Tests: unit tests cover every combination of the two controls in `hiddenByState`, the summary wording, the dock labels, the note wording, and that the hidden counts plus the visible titles add up for all nine combinations with each service filter. A new `e2e/only-watched.spec.ts` cycles the control on the queue and on a personal list, checks the summary line and note, and that the note returns to the usual view. The existing specs that used the old switch now use the button.

## [1.77.0] — 2026-12-09

### feat: "+ Add" is a button, not a tab (#371)

Add was never somewhere you go; it is something you do. It needed "+ Add" links on every list and a "Go to my queue →" banner to get you back out of it, which is how a flow behaves rather than a tab. It is now a floating **+ Add** button, and the tabs are just **Queue** and **Lists** (Settings stays at the right).

- **Where it is.** Bottom-right, in the Material style of an extended floating action button: a tall pill in the app's orange with a plus and the word. On a phone it sits just above the filter dock, because the dock is a pill at the bottom centre and the two would overlap if they shared a row; from a desktop width the dock is in the top bar, so the button takes the usual bottom-right spot.
- **Where it shows.** On the Queue and Lists pages, always, including an empty queue (where the dock is hidden and where you most need it). Not on Add itself, Settings or the landing page. Anything that opens over the page (the details panel, the filter popover, the drag bar) covers it.
- **It is a real link** to Add, so it opens in a new tab too, and a screen reader reads it as "Add". The footer gets extra room at the bottom of these two pages so its text is never under the button.
- **Swipe and Alt+←→ step between Queue and Lists.** With Add out of the strip there are two tabs; from Add or Settings the gesture does nothing, as it already did from Settings. The one-line tab-switching tip on Add's first-run screen is gone, since Add is no longer a tab to switch from.

Nothing about your data changes. The "+ Add" links on each list and the "Go to my queue →" banner after adding are unchanged.

Details: `AddFab.svelte`, shown by the layout when the dock's pages have hydrated; the tab strip's list lost its Add entry, so the swipe and keyboard order follow.

Tests: a new `e2e/add-fab.spec.ts` looks at real boxes at a phone and a desktop width (in the bottom-right corner, not overlapping the dock, not over the footer text when scrolled to the end), that it shows on Queue and Lists (even empty) and nowhere else, that it opens Add, and that the strip is Queue and Lists with Alt+arrows stopping at the ends. The offline e2e now starts its "nothing from the API is cached" check from the Queue, where the button is.

## [1.76.0] — 2026-12-09

### feat: the Budget page is gone; its settings live in Settings (#370)

The tab strip said "Budget" next to Queue and Lists, but Budget was never a place you went to: it was two settings and a report. It is the first step of making Queue and Lists the only tabs (#369).

- **Viewing Budget** (hours a week × weeks a month) and **Subscribed Services** (which services you pay for) are now sections of **Settings**, just above Cancellation Alerts, which depend on both. They work exactly as before.
- **"What to subscribe to next" is gone, because the Gantt lanes already show it.** A lane adds up the same remaining watch time per service, draws it against the month line, and marks a service you don't pay for **Start** when its queue fits in a month. With no services set there is nothing to compare against, so the lanes now say so in one line and link to the section that sets them.
- **The in-queue nudge toward Suggest is gone too.** The Gantt nudge stays, so the Queue shows at most the sync nudge or the Gantt one.
- **Old links still work.** `/budget` goes to Settings' budget section and `/suggest` goes to the Queue.

Nothing about your data changes. The budget and subscribed services are the same values in the same places, so a budget you set before this release is still there. A retired hint id (`suggest`) is still accepted when syncing, so a device on an older build doesn't lose its dismiss record.

Details: `BudgetSettings.svelte` and `SubscribedServices.svelte` hold the two sections (the code moved out of the Budget page); `loadBudgetPrefs` now sits next to `saveBudgetPrefs` in `progress.ts`. `/budget` comes off the service worker's precache list, since a redirect can't be served as a page from the cache.

Tests: `loadBudgetPrefs` and its round trip with `saveBudgetPrefs` (a missing, legacy, half-written or non-positive saved value); a new `e2e/budget-settings.spec.ts` (both redirects, no Budget tab, opening Settings saving no budget of its own (the Queue's first-visit prompt is keyed on there being none), editing it saving and surviving a reload, and the lanes note leading to Settings, then Keep once a service is set); the offline e2e no longer visits the Budget tab.

## [1.75.0] — 2026-12-08

### feat: one details panel on your queue, your lists and shared lists

The panel that opens when you tap a title was assembled separately on the queue, on the Lists page and on a shared list, and had drifted: a control added to one (the episode stepper, the media-server check) had to be remembered on the others, and **Remove** was a different button with different wording on each. It is now one panel with the same sections everywhere, and one Remove.

- **Remove looks the same everywhere** (✕ Remove) and takes the title off the place you opened it: your queue, that list, or that shared list. A list is a curated subset of your queue, so leaving a list never touches the queue, and the label doesn't need to say so. A shared list is the one place that still asks first (a second tap, "Confirm remove"), since it removes the title for every member; that is still owner-only.
- **On the Lists page, the panel's two removals are now one.** "✕ Remove from _list_" is now just ✕ Remove, and "Delete from queue…" is gone from there: to delete a title from your queue entirely, remove it from the queue. The ✕ on a card in a list is unchanged.
- **The other buttons match too.** Watched / Unwatch / Caught up is one button, drawn the same on all three. The shared list's Rank button stays, since only a shared list ranks.

Nothing about your data changes. Remove on a shared list looks a little different (grey with red on hover, like the other two, rather than red text).

Details: `src/lib/shared-view.ts` is the one adapter that shows a shared item as a queue row (the id, the list's watched state, seasons and place, and the stamp for it); it replaces five inline copies in `SharedListSection` and the Lists page. `QueueDetail.svelte` is the panel for the queue and for a personal list, taking only what Remove does from the page, and `DetailWatchedButton` / `DetailRemoveButton` are the footer buttons all three share. `docs/ARCHITECTURE.md` has a checklist entry for each.

Tests: `shared-view.test.ts` (the id, the list's state over a copied row's own, the stamp, the media-server mark left to the caller), and a new `e2e/detail-panel-parity.spec.ts`: the same sections on the queue, on a personal list and on a shared list (the stepper, the media-server check, Choose lists, Watched, Remove, no notes, no second removal, Rank on the shared one only), and that Remove takes a title off only the surface it is on. `shared-detail-lists.spec.ts` took a title out of the queue with the Lists page's old "Delete from queue…"; it now does it from the queue.

## [1.74.0] — 2026-12-08

### chore: notes come off the screen (#366)

Notes on a title (added in 1.3.1, #155) can no longer be seen or edited: the Notes section in a title's detail panel and the 📝 on its card are gone, on your queue, your lists and shared lists. They went unused, and they were the one part of the panel that differed by who you were (on a shared list only the owner could edit one), which got in the way of making the panel the same everywhere.

**Nothing already written is deleted.** A note you saved is still stored, still syncs between your devices, and still goes with a backup or into a shared list; the app just has no place to show or change it. Whether to bring notes back or remove them for good is tracked in #366, since dropping the field would silently erase any note that exists.

Details: removed the panel section and its `onSetNote` prop, `setItemNote`, `setCollectionItemNote` and the two card badges. The field, its parse, the sync and shared-list merge, `collapseNotes`, and the note carried when a list is shared or kept as a personal list are untouched. Also corrected three comments in `DetailPanel.svelte` that 1.73.0 left stale (the stepper and the list props are no longer queue-only).

Tests: the shared-note tests are removed with the function; the tests that a note survives an import, merging duplicate rows, keeping a list as a personal one and undoing a removal are kept, and are now what guards the carry-through. The "not activity" test now uses an "on my server" mark, which is what it was really about.

## [1.73.0] — 2026-12-08

### feat: episode progress on shared lists, and in step with your queue (#134)

Episode-level progress (1.72.0) only worked on your own queue. Now it works everywhere a title lives, in your queue, in personal lists and in shared lists, and it stays in step between them.

- **On a shared list,** a show's detail panel has the same **+ / −** per season ("E4 of 10"), the card's season chip says where you are (`S3 E4`), and the time left, the list's total and the sort by runtime count only what hasn't been watched.
- **It's the list's place, not yours alone.** Like watched and seasons, a shared list has one place per show, the same for every member: when anyone steps, everyone sees it, with no "whose progress" to it. Finishing a season on the list ticks it, as it does in your queue.
- **It follows the title between your queue and your lists, both ways.** A step in your queue reaches every shared list that has the show; a step on a list reaches your queue and your other lists. Whichever was set most recently wins, and stepping back to nothing, or finishing a season, reaches everywhere too (the same rule as watched, §7 of `docs/ARCHITECTURE.md`). Sharing a list, or copying a title into your queue, brings its place along.
- **Personal lists** already had it: they are views of your queue, so the stepper in a list's detail panel and the `S2 E2` chip on its cards have worked since 1.72.0, and there is a test for it.

**Also on your own devices:** the place now has its own timestamp, so a step you took on one device isn't lost when another device saved something else about the same show later (a tag, a note). Before, the device that saved the row last decided where you were.

**Format 6.** A shared list gains a field (`shared_episode`), so, as with every new shared field, a member on an older build can still read the list but has to reload before they can edit it again; nothing is lost, the older build's write is refused before anything is stored.

Not done (same as 1.72.0): the activity log doesn't record episode steps, so a step raises no "new activity" dot for the other members, and undoing a season tick doesn't bring back the place it cleared.

Details: the place is its own stamped value (`shared_episode`, `{ season?, episode?, at }`) with its own merge (newest stamp wins whole; "none" is a value; a tie goes to none, then the earlier place), rather than part of the seasons, because a step taken on a device that hasn't yet seen another's season tick would otherwise un-tick it. The mirror (`planWatchedSync`) has a third leg for it, and the queue row gets `current_episode_at`. A position saved before it had a stamp is dated by its row's last edit.

Tests: the merge rule and every tie, the parse (a place, a stamped "none", half a place dropped), the planner (queue to list, list to queue, stepping back, three holders, no stamp, equal values untouched, independence from watched and seasons), the explicit mirror (stamped after a clock running ahead, skipping the list just written, a season ticked elsewhere clearing the place) and reconcile, the shared write and its clearing with a ticked season, sharing and copying a row, the queue's stamp and the personal-sync merge by stamp, and e2e: stepping on a shared list with the chip and time left, both directions with your queue, finishing a season, and two real members seeing and moving each other's place.

## [1.72.0] — 2026-12-08

### feat: episode-level progress (#134)

A season used to be all or nothing: halfway through one, it still counted as fully remaining, which is where the Gantt bars and the monthly budget were least accurate. Now you can say how far you are.

- **In a show's detail panel,** each season you haven't finished has a **+** ("watched another episode"). The row then reads **E4 of 10** and gains a **−** to take one back; from episode 1, **−** clears it. Tapping **+** on the last episode finishes the season, which is ticked, exactly as if you had tapped its chip.
- **The season's chip on the card says where you are** (`S3 E4`, in orange; the tooltip says "episode 4 of 10"), so the queue shows your place without opening anything.
- **The time left follows.** The in-progress season counts only the episodes you haven't watched, prorated from its runtime, and that is the number the Gantt bars, the monthly budget, the per-service totals and the Suggest ranking already read, so they all tighten with no other change.
- **One place per show.** Stepping a different season moves your place there, and ticking the season you're in (by hand, or by finishing it) ends it. Marking a whole title watched leaves your place as it was, so unwatching it brings you back to where you were.
- **It follows you across devices,** and it's your own: it lives on your queue row, so on a sync the device you last moved it on wins (not whichever is furthest along). Shared lists keep season-level progress, as before, and don't carry it, so there is no change to shared lists and no format bump.

**A stale place can't linger.** It is only counted while its season exists, isn't ticked, and is strictly inside it. A season you ticked on another device or from a shared list, or a season list TMDB has since changed, simply reads as no place.

**Also fixed on the way:** the detail panel kept a copy of the title from when it was opened, so a season chip tapped in it didn't change until you reopened the panel. It now follows the live queue, on the queue page and on the Lists page.

Not done: a "continue watching" surface, the activity log recording episode steps, and undoing a season tick restoring the place it cleared (the issue noted the first as a natural next step).

Details: `current_season` and `current_episode` were removed in #123 when nothing set them; this restores them, with the validation they lacked (a pair of positive whole numbers, else dropped on import and sync). The merge note in `sync.ts` is updated, and `docs/ARCHITECTURE.md` has a section on it.

Tests: the position's validity rules, every step (including finishing a one-episode season and moving between seasons), the prorated time (and a stale position ignored), the write and its clearing when a season is ticked, the import/sync parse, the sync merge (newer row wins, a cleared place stays cleared, a season ticked elsewhere), the action, and e2e: stepping through a season in the panel with the time left and the chip following, ticking the chip by hand, the same stepper in the Lists page's panel, and a place that crosses a real encrypted sync to a second device.

## [1.71.0] — 2026-12-08

### qol: a list's color control says what it is (#358)

A list's color was a bare 20px dot in its Info panel, with only a hover tooltip to say it could be clicked (so nothing at all on a phone), and it was the one control in the panel without a text label. It's now a **drop-shaped swatch in the list's color followed by the word "Color"**, styled like the actions beside it (Share, Read-only link). A tap anywhere on it opens the picker, and it is 36px tall to tap comfortably.

- **A thin gray outline** keeps a pale color visible on the light theme and a dark one on the dark theme; both extremes were checked.
- **Focus** rings the whole control when the picker is focused from the keyboard, and the control keeps its accessible name, "List color".
- **If you can't change it,** it shows the drop alone: no label, no pointer cursor, no hover state, with the tooltip explaining who can. That's a member of a shared list; the owner and any personal list get the full control. Nothing looks clickable that isn't.

**The picker audit the issue asked for:** this is the only color picker in the app (`<input type="color">` appears nowhere else), and one component serves personal and shared lists, so one change covers both. Colors are also set without a picker (auto-assigned on creation, carried over when a list is shared, restored on import), and colors that are only shown (list chips, Gantt lane swatches, the drag handle, member colors) deliberately get neither the drop nor a label.

Tests: `e2e/list-info.spec.ts` covers the owner of a personal list and of a shared list (the label, the drop in the list's own color, the size, the focus ring, the picker still driven as a real color input) and a member of a shared list (the drop with its tooltip, and none of the label, the pointer or the "Change color" control).

## [1.70.0] — 2026-12-08

### qol: "+ Add" moves from a list's title bar into the open list (#357)

The title bar of a list carried a name, a count, an "N new" badge and a "+ Add" link, which on a phone left a shared list's name a few characters wide, and meant the toggle was only part of the bar. "+ Add" now sits inside the open list, at the top, opposite **Select**, so the two list-level actions are together. The title bar is one toggle across its full width, for personal and shared lists alike.

- **It's there even when there's nothing to show.** On an empty list, or one whose titles are all hidden, Select has nothing to select, but "+ Add" is still at the top, which is when adding is most wanted.
- **Same behavior as before:** it opens `/add` aimed at that list, and adding returns you to the list, open and scrolled into view (#340). It is a link, so it's reachable by keyboard, and its name still includes the list's ("Add items to …").
- **The cost is one more tap:** open the list, then "+ Add". That seemed a fair price for the cleaner bar; worth confirming once it's in use.

Tests: `e2e/add-to-list.spec.ts` opens the list before using the link, checks a closed list's bar has no link (personal and shared), that the toggle spans the card, that the link can take focus, and that it stays, with Select gone, once every title is hidden.

## [1.69.0] — 2026-12-08

### qol: a list's title bar no longer repeats "N hidden" (#356)

A list's title bar ended with `· 11 hidden`, and the open list already says the same thing with the breakdown ("9 watched hidden · 2 caught up hidden"), so the bar's copy added nothing and, on a phone, took room from the list's name (a shared list's was left a few characters wide). It's gone from the title bar of both personal and shared lists, collapsed or open. The title count and the runtime are as they were.

The note inside the list is unchanged, and so is what it reveals when tapped. The queue page is untouched too: its count line has no collapsing pane, so the note there is the only place that count appears.

Tests: the hidden-titles e2e now asserts the header never says "hidden", for a personal list and a shared one, while the in-pane note still appears and still shows the titles.

## [1.68.0] — 2026-12-08

### feat: a one-time nudge to back up, once there's something worth losing (#258)

1.59.0 put the "last backup" line and the "What if I lose access?" explainer in Settings, and held back the option that needed a threshold and a dismiss state. This is it: a single, dismissible reminder at the top of the queue.

- **When it shows:** this device has never made a backup, and the queue has **20 or more titles, or any watched history**, whichever comes first. A queue with a few unwatched titles in it is left alone.
- **What it says depends on whether you sync.** Without sync: your titles live only in this browser, clearing site data or losing the device would lose them, and a backup file is the only other copy. With sync: the queue is encrypted in your account, but if you lose your passphrase *and* your recovery code nobody can get it back, not even us, and a backup file depends on neither.
- **"Back up now"** goes straight to the Export section in Settings (`/settings#export`). Making a backup is what ends it: the reason it showed is gone.
- **Dismissing it is permanent, and follows your account.** It's kept with the other hint state (`sq:hints`), which syncs, so closing it on your phone doesn't bring it back on your laptop. No new storage key, so the key partition test is unchanged.
- **It never stacks.** It waits behind the first-visit budget callout and the cancellation alert and takes their place once they're out of the way, and it doesn't appear until the app knows whether sync is on, so you never see the wrong wording flash.

Not done: re-nudging when a backup goes stale. The amber line in Settings already says that, and a reminder that comes back is the kind that gets ignored. An older build that re-pushes your synced state can drop the dismissal; the worst case is seeing the nudge once more.

Tests: the rule (under and over the threshold, watched history, a backup made, a stale backup), the `backup` hint surviving the synced-state round trip, and e2e: left alone when small, appearing with history and with the right wording with and without sync, waiting behind the budget callout, dismissal surviving a reload, and the link through to a real export that ends it.

## [1.67.0] — 2026-12-03

### feat: Undo from the activity log (#345)

Removed the wrong title, or marked something watched by accident? **Settings → Activity** now has an **Undo** under the entries that can be reversed:

- **A removal** puts the title back as it was: its note, its lists, its place in them and its watched state. On a shared list it comes back with the watched state and seasons it had, but not its notes.
- **A watched mark** or **season change** goes back to what it was, in your queue or on a shared list.
- **An add** (to your queue, a list, or a shared list) is taken back by removing it.
- **Adding to a list, or taking out of one** is reversed.
- **A list rename** is renamed back (a personal list, or a shared list you own).

**Undo is a new change, not a rewind.** It is made now, through the same paths as doing it by hand, and the log gets a line of its own ("You undid marking Severance watched"); the entry it reversed stays, marked **Undone**. Because an undo is an entry too, it has its own Undo, which is the redo.

**It never overwrites a newer change.** An entry is only offered when the title is still as the entry left it and nothing has happened to it since; otherwise it says why ("Can't undo: changed since", "removed since", "added again since"). That is checked again at the moment you press the button, and on a shared list again inside the write, against the list as it is then, so someone else's change that lands in between is not undone either. If it has moved, nothing is written.

**On a shared list, any member can undo anyone's action**, within what they can do by hand: removing a title is the owner's, so undoing an add is too, while putting a removed title back and undoing a watched mark or seasons are open to every member. It is logged under whoever did the undo.

Not covered, since they're bigger or involve other people's access: undoing an import, deleting a list, sharing a list, joining and leaving. They show no button.

**A shared list moves to blob format 5.** An undo is recorded with the entry it reversed, which is a new field in a shared list's log, so, as with 1.66.0, a member whose app is older than this release can still read the list but has to reload before editing it. Nothing is lost.

Details: putting a removed title back on a shared list needs the title again (a shared removal leaves nothing behind), so it is looked up by its TMDB id through a new `GET /api/title`, which returns it the way a search result is. Your own removals are soft deletes, so restoring one is clearing the mark, stamped now so it also wins on your other devices. Not done here: a toast with Undo right after a removal, and restoring a shared title's notes. A toast would reuse this, and is a separate change.

Tests: the rules for when Undo is offered (every kind, in your queue and on a shared list; a newer change, a change that was taken back, a redo; names a rename can't tell apart), doing each undo and refusing each conflict without writing, the shared-list check inside the write (a change landing between the read and the push), the owner-only rule, a removal looked up, the new endpoint, restoring a row, and e2e: your own queue, a title that has changed since, and a member's action undone by the owner.

## [1.66.0] — 2026-12-03

### feat: an activity log in Settings, for your queue and for every shared list (#344)

"Who removed that?" and "when did we watch this?" now have somewhere to be answered. **Settings → Activity** lists what happened, newest first: titles added and removed, marked watched or unwatched, season progress, titles joining or leaving a list, imports, and lists created, renamed, deleted, shared, joined or left. A filter narrows it to your queue, one of your lists, or one shared list.

**On a shared list, it says who.** Each line shows the member who did it, in their color, and every member sees the same log: it lives in the list, not on anyone's device. It replaces the "Watched by" initials that went in 1.63.0.

**Yours follows you.** Your own log (what you did to your queue and lists) is kept on the device and synced with the rest of your account, so your phone and laptop show the same history. Without sync it stays on this device. It isn't part of an export, and Delete everything clears it.

**Kept for 90 days, at most 500 entries** per log (yours, and each shared list's), whichever comes first. A full log is about 11 KB compressed, well under 1% of what a list's blob may hold.

**Private like the rest.** Both logs are encrypted with the same keys as the queue and the list: the server stores them as it stores everything else, ciphertext it can't read, and nothing new is visible to it.

**A shared list moves to blob format 4.** The log is a new part of a shared list's data, so, as with 1.63.0, a member whose app is older than this release can still read the list but has to reload before editing it. Nothing is lost: the first write by a new build raises the list's minimum, and an older build's write is refused before anything is stored.

Details: on a shared list the log is worked out from what each write changed, so every way of editing a list is recorded (and the log can't disagree with the list). More than ten titles added at once are one line ("added 25 titles"), so an import can't crowd out the rest. List-level events (you shared, renamed, deleted, joined or left a list) are in your own log and not the list's, so they survive losing access to it. The log records what happened; Undo from it is #345.

Tests: parsing an untrusted log, merge and trim (the 90-day and 500-entry limits, order independence, an entry the cap cut staying cut), the size of a full log, recording through a 409 retry exactly once, other members' entries surviving a conflict, the actor on a shared list, personal sync of the log, every place a person's action is recorded, and e2e: your own actions and renamed list, and two people on one shared list.

## [1.65.0] — 2026-12-03

### feat: a list's settings live in its Info panel, members show in their colors, and Rankings sit under the cards (#350)

An expanded list used to carry a row of buttons (Rename, Share, Read-only link, Delete or Leave, plus a "You own this" label) and, on a shared list, a header that turned into a text box when you renamed it. All of that was in the way of the titles.

**Info holds the settings.** Both personal and shared lists now end in a short footer: **Info** (and **Invite**, on a shared list you own). Info opens the list's settings: the name, edited in place (Save and Cancel appear once you've changed it, Enter saves, Escape reverts, and the list stays open); the color; and, last, **Delete** or **Leave**, which still takes a second tap. On a personal list, Share and Read-only link are in there too; on a shared list, the invite link, the pending invites and the member list. A member sees a shared list's name and color but can't change them.

**Members in their colors.** The member list shows each person's email in the color of their drag handles in the list, with their role (owner or member) in gray beside it, so it doubles as the key to who added what. The "Added by" legend uses the same.

**Rankings under the cards.** On a shared list the Rankings toggle moves below the titles, above Info, and Select stays at the top with the views.

Collapsing a list closes its Info panel and drops a Delete, Leave or remove-member that was waiting for its second tap. Nothing is stored or synced differently: no format change.

Tests: a new e2e for the personal list (rename in place, delete behind two taps, collapse disarms it) and for a shared list with two members (what is in the footer, where Rankings sit, colors and roles, the owner renaming, a member's read-only view and Leave); the existing specs that shared a list now open Info first.

## [1.64.0] — 2026-12-03

### feat: "caught up" — a series you're waiting on isn't one you've finished (#347)

If you've watched every season of a show that's still going, it used to sit in your queue forever (or disappear under Watched, as if you were done with it, until you remembered to look). A series that is still returning is now **caught up** once every season that has aired is ticked, and it steps out of the queue until the next season airs.

**✓ Caught up.** On a returning series, the ✓ Watched button says "✓ Caught up" and ticks every aired season instead of marking the whole show watched. The undo, "Not caught up", unticks them. Movies and series that have ended work as before. Select → Mark watched does the same for a mix of both.

**A control of its own.** The dock has a new **Caught up** chip next to Watched. It cycles through three states: hidden (the default), included (mixed into the queue with a "✓ Caught up" badge and its next-season date), and only (just the caught-up titles). It is separate from the Watched switch, which stays for things you're done with for good: Watched doesn't bring caught-up titles back, and the other way round. It applies to the queue, to personal lists and to shared lists.

**It says what it's hiding.** The hidden-titles note from 1.61.0 now counts caught-up titles apart from watched ones ("2 caught up hidden"; in Only mode, "5 not caught up hidden"), and a tap puts them back.

**It comes back by itself.** Nothing is stored: a title is caught up because of its seasons, which ones are ticked, and whether the series is still returning, so when a new season airs the title stops being caught up and shows up in the queue again, with no sync or format change. To notice a new season, the queue now quietly re-checks the release info of your caught-up titles when it opens, at most every 12 hours (the "Refresh providers" button in Settings does it for everything, on demand). A series that has ended by then, with every season ticked, is marked watched. A shared list's copy of a title isn't refreshed, so there a new season shows up once the season's stored date has passed (or a member re-adds the title).

**Already marked watched?** Existing watched series stay as they are. A returning series you'd marked watched before this, with its seasons not all ticked, still lives under Watched; tick its seasons, or use Not caught up and then Caught up, to move it.

Smaller: the cancel-alerts and budget numbers no longer count a title you're caught up on (it has nothing left to watch yet); marking a title watched that already is, on a shared list, no longer counts as new activity for the other members.

Tests: the derivation (aired seasons, the next season's date, precedence over a leftover watched mark), the filters and counts in every mode, the writes for a returning series and for everything else, the shared-list write, the refresh and the "ended" case; and e2e on the queue (mark, hide, count, include, only, undo, a new season returns it) and on a shared list.

## [1.63.0] — 2026-12-03

### feat: watched is one state for the whole shared list, and every member's queue follows it (#342)

On a shared list, each member used to have their own watched mark for the same title. A title could look unwatched to you while other people's initials sat on it as having watched it, and the ✓ Watched button only reflected your own mark. The "Watched by" initials are gone from cards and the detail panel, and watched is now one state per title, the same for everyone: when anyone marks a title watched or unwatched, it shows that way for every member after sync. "Hide watched", the hidden-titles counts and the watched styling all read that one state.

Season progress works the same way: one list-wide set of watched seasons per title, not one per member, so the season chips and the remaining runtime are the same for everyone.

**Your queue follows the list.** Each member's own queue row for a title now agrees with the list. Of the queue and every shared list that has the title, the place whose state was set most recently wins, and the others are brought into line, whenever the lists load. A change someone else makes reaches your queue; an unwatch sticks, in both directions, and so does clearing a season. Two people changing it at once end in the same answer on every device: the later change wins, and on an exact tie unwatched wins. A change you make on one list also reaches your other shared lists with the title, as before, so a title on two lists is watched on both. (That also means a change on one list can reach another list through any member who is on both. That is "newest wins" working as written.)

**How it's stored.** A new `shared_watch` (`{ watched, at }`) and `shared_seasons` (`{ seasons, at }`) on each shared item, each with its own timestamp, because a bare flag can't say "unwatched" in a way that survives a merge. A queue row remembers when its own watched state changed too (the stamps added in 1.62.0), which is what makes "newest wins" comparable between a row and a list. The merge rules are in `collection-sync.ts`, the comparison across the queue and all the lists is `planWatchedSync` in `watched-mirror.ts` (pure, with its own tests), and `docs/ARCHITECTURE.md` §5–§7 and §11 describe the new rule. The one-time "watched wins" backfill the old mirror needed is gone: the stamps make it unnecessary.

**Existing lists lose nothing, and need no migration.** Until a list has the new fields, its state is read from the old per-member marks: a title is watched if any member had marked it, stamped with the newest mark; its seasons are everyone's together. Nothing is rewritten until someone acts, and the old marks are left in the blob, ignored. The first time seasons are compared and nothing has a stamp yet, they are unioned once so no one's progress is dropped.

**What to expect on the first load after this ships:** your queue may pick up watched marks that another member made on a shared list, and an unwatch you did before this of a title someone else had marked will be overridden by their mark. That's the "watched if any member watched it" conversion, and it happens once.

**Older builds.** This is a new shared-list format (3). The first time anyone writes a list from this build, a member still on an older build can read it but gets "Reload to keep editing" instead of silently stripping the new fields; they also see the old per-member marks until they reload. Nothing needs running on the server: the `min_format` column already exists, so merging deploys everything.

Smaller: an unwatch now counts as activity for the "New" badge (it used to be invisible, since it removed a mark); copying a shared title to your queue, or keeping a deleted list, starts the new row from the list's watched state and seasons; and the unused `metaExtra` slot on the queue's cards, which only the watcher initials used, is removed.

Tests: the merge rules, the legacy readers and the parser; the planner across the queue and several lists (newest wins, ties, order independence, the one-time union, stale writes); the reconcile and the mirror, including a clock that runs ahead and a write that lands after someone else's newer change; and e2e: a second member's mark is hidden for the owner, reaches the owner's queue, and the owner's unwatch from the queue reaches the member.

## [1.62.0] — 2026-12-03

### feat: the queue remembers when a title's watched state last changed (#342, part 1)

No visible change. This is the groundwork for #342, which makes watched (and season progress) one shared state per shared list instead of one per member. For a list's state and your queue's to be compared ("the newest change wins"), the queue has to know _when_ its own state last changed, and until now it couldn't: `watched_at` goes null on an unwatch, so an unwatch had no time of its own, and `updated_at` moves on every edit, including a tag or a note.

Two new optional fields on a queue row: `watched_state_at` (the watched state, either direction) and `watched_seasons_at` (the season list). `setWatched` and `updateShowProgress` are the only things that write watched state, and they stamp them; anything that goes through them gets this for free. They sync and back up with the row.

How the personal merge uses them:

- **Watched state.** When both copies have a stamp and they differ, the newer one wins, even if the other copy was saved later for something unrelated. That fixes a small existing loss as a side effect: unwatching on one device could be undone by tagging the same title on another, because the tag edit made that copy newer overall.
- **Season progress.** With a stamp on both sides the newer list wins whole, so clearing a season sticks; before, a stale copy's union would bring it back. If either side has no stamp, seasons union exactly as before, so nothing a not-yet-updated device marked is lost. A union that gained a season the stamped side lacked has no single time, so it's left unstamped.

There is no format guard on the personal blob, so a device on an older build will drop the stamps when it re-saves a row. That's safe by construction: a missing stamp always loses to a present one and the seasons fall back to the union, which is today's behaviour.

Nothing reads the stamps yet. Rows get them as titles are marked, and the part of #342 that compares them against shared lists follows.

## [1.61.0] — 2026-12-04

### feat: lists and the queue say how many titles their filters are hiding (#346)

A shared list's card showed a chip for "Together", but Together's own list didn't seem to have the title, and a refresh didn't change that. It looked like stale data. It wasn't: the title was in Together, marked watched, and a list hides watched titles by default, with nothing to say so. (#346 was filed as a data bug and rewritten once that was found.)

The queue, every personal list and every shared list now say what the Watched switch and the service filter are keeping off screen, by cause: "2 watched hidden", "1 hidden by service filter". A list's header gets a plain "· 1 hidden" after its count (the header is itself a button, so it can't hold another), and the same numbers appear as a line at the top of the expanded list, or on the queue's summary line, where each one is a button that turns that filter off. It shows even when everything is hidden, next to "Nothing matches these filters." instead of leaving that message to explain itself. Nothing is said when nothing is hidden.

The count is built from the same steps as the lists it describes: `hiddenInScope` in `queue-actions.ts` applies the watched rule and then `filterByService`, exactly as `visibleInList` does, and a unit test checks that what's shown plus what's counted as hidden always adds up to what's in the list, across every combination of the two filters. A title that both filters would drop counts once, as watched. A shared list's view was one chain of filters; it's now split into the same two stages so it can count what each drops, and what it shows is unchanged.

Turning a filter off from the note is the same as turning it off in the dock, which is global, so it applies to every list, not only the one you tapped it in. A per-list override would be a separate change. The service-filter wording is covered by unit tests but not an e2e, since that needs subscribed services set up; the e2e covers the watched case on the queue, a personal list and a shared list. The state that started this, one list hiding a title another still shows, can't be built from the UI: marking a title watched on one shared list also marks it on the others that have it (#337), so the shared-list e2e checks that a list which hides a watched title says so, not that two lists disagree.

This is also the groundwork for #347's "Caught up" filter, which hides caught-up shows by default: this note is how those stay findable, and it's built per cause so that filter can add a third.

## [1.60.1] — 2026-12-04

### test: the watched-mirror e2e no longer fails intermittently

`e2e/watched-mirror.spec.ts` (from #337) failed now and then, and I put that down to slow-machine timeouts and loosened them. That was wrong, and it kept failing. Run in isolation it failed about one time in three, always after the full 50 seconds, which no amount of slowness explains.

What was actually happening: the spec clicked "✓ Watched" in the queue and went straight to `/lists`. The click returns as soon as it's dispatched, but marking a title watched is an asynchronous write to IndexedDB, and leaving the page before it commits discards it. The title was then never marked at all, so there was nothing to mirror and every retry waited for a mark that did not exist. (A dump of the queue's stored `watched_at` after a failed run was `null`; when the test waited after the click it was always set within 50 ms.)

Two fixes in the spec, no app change:

- **It waits for the mark to be stored** before navigating: the card drops out of the queue only after the write has finished.
- **Its retry no longer toggles "Show watched items" on every attempt.** The switch is persisted, so each retry flipped it and every second attempt hid the watched title again. It now only turns it on.

12 consecutive runs pass, including the first one after a cold server start, which was a reliable failure before. The PR #339 description's "most likely slow-machine timeouts" note was not right; this is the cause.

## [1.60.0] — 2026-12-04

### feat: "+ Add" for shared lists, a list-aware Add button, and back to the list afterwards (#340)

Adding titles to a specific list took more steps than it should: personal lists had a "+ Add" link, shared lists had none, and on `/add` the big button still said "+ Add to Queue" in orange even when you'd arrived from a list, then left you on `/add` once the title was in.

- **Shared lists have "+ Add" too,** in the list's header like personal ones. It links to `/add?shared=<id>`, by id rather than name, since a shared list's name can match a personal list's (or another shared list's). `/add` resolves the id to the list; a list you can't see (you left it, it was deleted, you're signed out) says so and falls back to your queue rather than guessing. The add buttons wait for the shared lists to load first, so they never briefly point at the queue.
- **The big add button matches the list.** Opened from a list, the card button and the detail panel's footer button read "+ Add to *List Name*" (then "✓ Added to *List Name*"), wear that list's color, and the default click adds there. A list with no color keeps the orange. Text is white unless the color is light (yellow, pale), where it flips to dark so it stays readable. The ▾ menu still offers the queue and other lists, minus the one you're already aimed at.
- **Back to the list afterwards.** Once a title lands in the list the page was opened for, `/add` goes to `/lists` with that list opened and scrolled into view, after a short beat so the "✓ Added" is seen. Adding to the queue or a different list from the ▾ menu stays on `/add`, and `/add` and `/add?onboarding=1` with no list behave exactly as before.

Left open, as in the issue: whether to go back after the first add or offer "Add more" / "Go to list". For now it goes back every time, which means adding several titles to one list is a "+ Add" per title.

Tests: unit tests for resolving the list from the params (including a shared and a personal list with the same name, an unknown id, and the colors), for which adds count as "to this list", and for the text color; an e2e spec that drives personal and shared lists end to end (link, button name and color in the card and the detail panel, the redirect and the opened list), the no-redirect and unchanged-default cases, and the missing-list fallback.

## [1.59.0] — 2026-12-02

### feat: Settings says when you last backed up, and what happens if you lose access

The recovery story is built carefully at signup and then never mentioned again, but nobody loses a recovery code the day they get it. They lose it a year later, on a device they no longer own. These are the two cheapest useful pieces of #258, both informational and neither nagging:

- **A "Last backup from this device" line** under Export Watchlist: *Never*, *Today*, *12 days ago*, *8 months ago*. It's amber when there's never been one or the last was 90 or more days ago, and updates the moment a download succeeds. It's this device's own record (`sq:last-export`, a device-local key: it describes a file on this device, and the key partition test now covers it), so it doesn't follow the account.
- **A "What if I lose access?" disclosure** that says it plainly: without sync your queue exists only in this browser and a backup file is the only other copy; with sync it's also encrypted in your account, a recovery code gets you back in if you forget the passphrase, and if you lose both nobody can recover it, by design, so a backup is the one copy that depends on neither; backups don't include shared lists.

Not done here: the second option in the issue, a one-time dismissible nudge once a queue holds real investment. It needs a threshold and a dismiss state, so I held it until the first two have been seen in use.

Unit tests for the formatter and storage (including a garbled value and unavailable storage); an e2e spec that drives a real download and checks the line updates and survives a reload.

## [1.58.1] — 2026-12-02

### docs: an architecture doc (#260), which also answers the code-tour request (#157)

The subtle parts of the system lived only in inline comments and in whoever last worked on them. `docs/ARCHITECTURE.md` is a decision-heavy map rather than a per-file tour:

- **The encryption model:** the four kinds of key and how they chain (passphrase → auth key and a random DEK wrapped per unlock method; the keypair for shared lists; per-list DEKs; invites carrying the key in the URL fragment; rotation on member removal), and what that rules out server-side.
- **What the server can and can't see:** the plaintext columns, the ciphertext, and the consequence that "only the owner can remove" is a UI rule, not a server one.
- **Identity:** `id` vs `itemKey` vs a shared item's key, why `syntheticId()` exists, and tombstones.
- **The two merge engines and why they differ,** including the per-account field pattern that `watch`, `in_library`, `season_watch` and ballots follow.
- **The shared-blob format guard and rolling upgrades,** and the deploy order for a database change.
- **Keeping your own marks in step** between the queue and shared lists (#337, #329).
- **The `sq:` synced/local partition rule,** server-side notes, how the tests are organized, and a checklist for common changes.

It's linked from the README and from `CLAUDE.md`, since the latter is what an agent reads first. No code changes.

## [1.58.0] — 2026-12-02

### feat: Select mode and bulk actions inside lists

The queue has **Select** with bulk actions; lists had none, so acting on several titles in a list meant doing it one at a time. Every expanded list now has **Select**, with a bar of actions that fit the list. One list is in select mode at a time, tapping a card or row selects it, and collapsing the list or tapping **Cancel** leaves select mode.

- **Personal lists:** **Mark watched** / **Mark unwatched**, **Remove from list** (takes the selection off *this* list only, per #330; the titles stay in your queue and other lists), and **Assign** to other lists: your other personal lists and your shared lists, picked as chips and committed together, like the queue's bar.
- **Shared lists:** **Mark watched** / **Mark unwatched** (your own mark, in one write to the list; your queue rows and any other shared list with the titles follow, as in #337), **Copy to my queue** (carrying your own marks, as in #332), and for the owner **Remove from list**, which asks for a second tap since it removes the titles for everyone.
- The two new bulk writes to a shared list, `setCollectionWatchedMany` and `removeItemsFromSharedCollection`, each make **one push** for the whole selection rather than one per title.
- The bar is one component, `ListSelectBar.svelte`, used by both kinds of list.
- Unit tests for the two bulk actions (one write, only your own mark touched, a failed write reported); an e2e spec on each kind of list.

## [1.57.0] — 2026-12-02

### feat: shared lists can see and change which of your lists a title is in

Opening a title from the queue or a personal list shows a **List** section in its detail panel: chips for every list it's in, plus **Choose lists →**. Opening one from a **shared** list showed none, so from there you couldn't see whether a title was in your queue or any of your lists, or add it to one. The only way into your queue was the drag bar's **Copy to my queue** tile.

- **The same List section on a shared title's panel:** chips for your personal lists that have it (from your queue row, if it's there) and your shared lists, and **Choose lists →** opens the same dialog as the queue's.
- **A title that isn't in your queue yet works.** Picking a personal list for it makes your copy first, the way Copy to my queue does, and then tags it. Opening the dialog and cancelling adds nothing: the copy is only made when you actually pick a list. You can also assign it to another shared list from there.
- **An "Add to list" tile on the shared drag bar,** next to Copy to my queue and the ballot tiles, as in the queue.
- **Copying a shared title into your queue now keeps your watched mark.** Copy to my queue (and the new path above) used to start the queue row unwatched. Since #337 the queue is the source of truth for your mark, so loading the shared lists would then have cleared your watched mark on that list. The copy now carries your own mark across (and only yours).
- The Lists page supplies what the shared list needs (your lists, your other shared lists, the Choose lists dialog) through one `SharedListContext`, instead of threading each piece down separately.
- Not done, left as the issue's open question: whether "in my queue" should be its own chip or state in this section.
- New e2e spec: take a title out of your queue so it lives only on a shared list, open it from there, cancel the dialog (nothing is added), then pick one of your lists and see your copy appear in it. Unit tests for the watched carry-over, including the revive path.

## [1.56.0] — 2026-12-02

### feat: the drag handle says whose title it is; tighter lists on phones

Shared lists were cramped on a phone, and each card's left edge carried two competing colored stripes: the list's border and the card's own added-by color. The added-by color moved to the drag handle, the list's color now shows only on its top and left edges, and the page margin, padding and gap were trimmed.

- **The drag handle carries the color,** everywhere it appears: a **colored ⠿ plus one thin line**, with the handle's gray background left alone. On a card (grid) the line is a **1px top edge** on the handle bar, and the glyph is raised from 12px to 16px so the color shows; in a list row it's a **short 1px rule right after the glyph**, between the handle and the poster. On a **shared list** it's the member who added the title (the old 3px left stripe is gone, and "Added by …" is now the handle's tooltip); on the **queue and personal lists** it's your own color, the same one your additions carry on shared lists, so you learn which is yours. With sync off, or before your account id is known, the handle is the plain gray ⠿ it was, with no line.
- **A brighter member palette.** Member colors are now their own set: 600 shades on light and 400 on dark, in the same hue order as the list colors so no member's hue changed. They're CSS variables (`--member-0` … `--member-7` in `app.css`), so they follow the theme with no JavaScript, and everything that used `memberColor` switches together: the handle, the detail panel's "Added by" dot and the Rankings legend.
- **Your account id is known once,** from a new `GET /api/auth/me` (the session's own `{ id, email }`, no database read), kept on the sync status and stored on the device for the account it belongs to. Before, the client only knew its email and worked its id out per shared list, which fails for someone with no shared lists. Signing out forgets it; a 401 here is reported as an expired sign-in (#320).
- **Lists use the width.** The list's color is drawn on the **top and left borders only**, only the top-left corner is rounded, the padding on the right is dropped so the grid runs to the page margin, and the column gap on phones is `gap-2` (a `compact` option on the grid view, used by the Lists page; the queue keeps its gap). Personal lists get the same, so the page doesn't mix two styles. Together each card is roughly 10–12px wider on a phone.
- The shared-list views no longer take `accentColor`/`cardTitle` (added in #334) in favor of `handleColor`/`handleTitle`.
- New e2e spec: with sync off the handle has no line; signed in, its color is one of the member palette for the active theme, light and dark, and the line matches the glyph. Unit tests for `memberColor` (same hue order as the list palette) and the account id (asking once, storing and restoring it only for its own account, signing out, a 401, offline).

### fix: an Unwatch right after first use is no longer undone by the one-time backfill

The first reconcile on a device (#337) is "watched wins", so a mark made in only one place long ago isn't lost. But it could also see an Unwatch you'd just made ("shared still watched, queue not") and put the mark back, if you acted before that first pass had finished. Titles you act on while the backfill is still pending are now remembered (`watched_mirror_settled`) and planned as an ordinary mirror, where the queue wins, so an explicit action always beats the backfill; the list is dropped once the backfill completes. Unit-tested. (This was found while chasing an intermittent e2e failure that turned out, most likely, to be slow-machine timeouts: the two e2e specs that poll for background pushes now allow generous time. Reproduced under deliberate CPU load: 1 failure in 10 before, 0 in 12 after.)

## [1.55.0] — 2026-12-02

### feat: list cards show the other lists a title is in

Queue cards show which lists a title is also in: filled chips for personal lists, outlined chips for shared ones. Cards on the Lists page showed none, in personal and shared lists alike, so you couldn't tell what else a title belonged to without opening it. They now show the same chip row.

- **Personal lists** pass the queue's chip data to the grid and list views. **Shared lists** show the title's personal lists (from your queue row, if it's there) and your other shared lists that have it. A title that isn't in your queue just has no personal chips.
- **The list you're looking at is left out**, since a chip for "this list" inside it is noise. A promoted personal list and its shared twin are different things, so each still shows as a chip on the other's cards.
- The chip logic moved out of the queue page into `buildItemChips` in `queue-actions.ts`, which the queue page now also uses.
- New unit tests for it, and an e2e spec checking the chips on both kinds of list card.

## [1.54.0] — 2026-12-02

### feat: season progress on shared lists is yours, and visible to the list

On a shared list, TV titles had no season chips on their cards, and the detail panel's season chips did nothing. Behind that, a shared title had one `watched_seasons` array for the whole list: copied from whoever added it, frozen at that moment, and read by everyone as "the" progress. Per #274's rule, **watched anywhere means watched everywhere**, your season progress is one fact about you wherever the title appears, so it's now yours, and visible to the other members.

- **Chips on shared cards and rows,** the same S1 / ✓S2 chips and next-season chip as the queue's (grid and list), showing *your* progress; tapping one toggles it. The shared card's remaining runtime and the list header use your progress too. The detail panel's chips toggle, and each season shows the initials of the members who've watched it, like the watcher avatars on cards.
- **Same record as your queue.** When the title is in your queue, your queue's `watched_seasons` is the source of truth: toggling a season on a shared card, or in the queue or a personal list, changes it, and every shared list with the title gets your updated entry (the #337 mirror, extended). The queue row is written first and locally, so closing the page mid-write can't undo the tap; loading the shared lists also reconciles any list that disagrees. A title that's only on shared lists keeps your progress only there.
- **Stored per member, merged per member.** A new `season_watch` field on shared items maps each account to `{ seasons, at }`. The newer entry per account wins whole (like ballots), so writing yours never touches anyone else's, and clearing a season sticks, which a union couldn't do (a note on the design: #329 sketched a bare `number[]`, but an array has no ordering signal to merge two of one person's devices, so each entry carries its own timestamp). Parsed through the same untrusted-input allowlist as `watch` (account keys checked, seasons whole numbers 0–1000, capped).
- **Carry-over.** When a shared title enters your queue, `watched_seasons` starts from your own `season_watch` entry instead of empty: Copy to my queue, and a list being deleted or left. Never from anyone else's. Promoting a personal list seeds your entry from your queue progress, and the old group array is no longer written or read (values already in existing lists are simply ignored).
- **Format 2.** This is the field the #336 guard exists for: the client now writes blob format 2 (`COLLECTION_FORMAT = 2`). Once someone on this build writes to a list, members on older builds can still view it but must reload before they can edit it. **This needs migration 0007 applied before this deploys** (it came with v1.51.0).
- **One season chips component.** The chips markup was duplicated in the queue and Lists pages; it's now `SeasonChips.svelte`, used by both and by shared lists.
- New e2e spec: tap a season on a shared card, see it in the queue; tap one in the queue, see it on the shared list; and the detail panel toggles.

## [1.53.0] — 2026-12-02

### refactor: shared lists use the queue's own cards and rows

`SharedListSection` kept its own copy of the grid card and list row instead of using `QueueGridView`/`QueueListView`, and the copy had drifted. Shared cards now *are* the queue's cards, so they stop drifting and pick up the queue's behavior:

- **Click anywhere on a card or row to open it,** not just the poster (grid) or the title (list); shared rows get the queue's hover highlight.
- **🚫 "Not on streaming services" is a button** that opens the Kanopy / Hoopla "Check your library" popup, as in the queue.
- **The runtime line is the queue's** provider-colored line with a dot, instead of the list's color with no dot, so shared and personal lists match side by side on the Lists page.

What only a shared list has is kept, passed to the views through new optional slots (`accentColor`, `cardTitle`, `highlight`, `badge`, `metaExtra`, `actionsBefore`, `removeAction`, `libraryTitle`): the ☆ ranking button, the **New** badge and ring, watcher avatars, the member-color left edge with "Added by", the owner-only two-tap ✕, and drag-to-rank (the view's drag zone now feeds your ballot, with the ordering frozen during the gesture as before). A shared item is adapted to the view's shape by `toViewItem`: `watched_at` is your own mark, and a stable negative id stands in for its tmdb_id+media_type identity. The views' `seasonPicker` is now optional, which is what #329 will fill in for shared lists. Queue and personal-list callers are unchanged.

Removed the dead code the old fork left behind: the `inline` mode and `onStats` (nothing passes them since #273), and the `compactCard` snippet (the Lists page coerces the Timeline view to grid). `SharedListSection` is 306 lines shorter.

New e2e specs on a shared list: a click on the card's own text opens the detail and 🚫 shows the library popup (grid and list); ☆ ranking and the owner two-tap remove still work; and a real mouse drag on a card handle commits your ranking.

## [1.52.0] — 2026-12-02

### fix: watched in your queue and on your shared lists stay in step

Marking a title watched in your queue didn't change your mark on the shared lists that have it, so other members never saw your initial among the watchers; marking it watched in a shared list didn't change your queue either. That broke #274's rule, "watched anywhere means watched everywhere", where everywhere means one person's memberships of a title and a shared list is one of those. Shared lists still keep each person's marks separate; this only links *your own* two records. It adds no new fields, so it doesn't depend on #336's guard.

- **Queue → shared lists.** `toggleWatched` and the bulk Watched/Unwatched now also set or clear your `watch` entry on every shared list that has the title, in one pass per list (`mirrorWatchedEverywhere` in the new `lib/watched-mirror.ts`). It runs in the background, is silent on failure, and only touches your own entry.
- **Shared list → queue.** Toggling watched on a shared card updates your queue row first (local and instant, so closing the page mid-write can't undo it), then the shared list, then any other shared lists with the title. A title that isn't in your queue still mirrors between shared lists.
- **Reconcile on load.** Mirror writes are network pushes and can fail or happen offline, so whenever the Queue or Lists page loads your shared lists it also pushes your entry wherever it disagrees with your queue (the queue wins, so Unwatch sticks). `planWatchedSync` is the one pure rule behind all of this.
- **One-time backfill.** The first reconcile on a device is watched-wins in both directions, so nobody loses a mark they only made in one place; it's recorded only if every list loaded and wrote cleanly, and after that the queue wins. (If a mirror write failed after an Unwatch on another device before this device's first run, that device's backfill can bring the mark back once.)
- **Mounted views refresh.** A mirror that changes something announces it (`queuest:watched-mirrored`), so an open queue, personal lists and open shared lists reload instead of showing the old mark.
- **Your account id is resolved once** (`getMyAccountId`, kept on the sync status as `accountId`) instead of per list per action; the Jellyfin shared-list pass uses it too. `setWatched` can carry an existing timestamp so a mark made on a shared list keeps its time in the queue.
- Unit tests for the plan, the mirror, the reconcile and the queue hooks; an e2e spec runs queue → shared list → queue through real encrypted pushes.

## [1.51.0] — 2026-12-02

### feat: shared lists refuse writes from builds too old to keep a newer field

When a release adds a field to shared-list titles, any member still on an older build could silently delete that field for everyone: older builds drop fields they don't know when they re-read a list, and the next change they make pushes the list back without it (this includes an open tab that hasn't reloaded since a deploy). Personal sync already refuses a newer format; shared lists had nothing. This is the guard, and it ships first so the next field (#329) can rely on it.

The server can't read a list, but it can see what the writer says it speaks, so the server enforces it. That also works against builds already in use, which a client-side check couldn't.

- **Every list write now says its format** (`X-Collection-Format`, `COLLECTION_FORMAT = 1` in `collection-sync.ts`). A missing header counts as format 1, which is every build in use today, so nothing changes for anyone until a later release sends 2.
- **The server keeps a minimum per list** (`collection_blobs.min_format`). A write below it is refused with **426** and the stored list is left untouched; a write at or above it succeeds and raises the minimum to the writer's, in the same statement as the write, so two preconditions (the version and the format) can't race. Reading is never affected: an older build can still view the list.
- **426, not 409:** builds in use today retry a 409 until they give up, but stop at any other status with their write refused and nothing lost.
- **New builds treat a 426 as final**, with no retry, and say "This list was updated by a newer version of Queuest. Reload to keep editing it." It's counted as a new content-free failure class, `collection_format_refused` (#254), so we can see how often it happens.
- **Bump the format only for changes an older build would strip** from shared titles, not for every release, since every bump makes older members reload before they can edit.

**Needs migration `0007_collection_min_format.sql`** (one defaulted column on `collection_blobs`, additive), applied before this code deploys: `npx wrangler d1 migrations apply queuest-db --remote`. Not run from here. It was applied to the local database only, and a new e2e spec sends real requests at it (200 at format 2, 426 below it with `X-Collection-Min-Format`, reads unaffected, a stale version still 409).

## [1.50.0] — 2026-12-02

### feat: "More results" on search · fix: expired sign-in is surfaced · fix: recovery code Copy button

- **More results (#319).** Search showed the top 8 matches and stopped. When there are more, a **More results** button now loads the next 8 under the ones you have, as many times as you like. Each batch is fetched from a new endpoint, `GET /api/search-more?q=&offset=`, and hydrated exactly like the first screenful (providers and runtime). It's same-origin only, rate limited to 20 a minute because each title costs two more TMDB calls, capped at 5 TMDB pages per query, and the button hides when the results run out. Searching again resets it. The hydrate step moved to `lib/server/search-hydrate.ts` so the page and the endpoint share it.
- **An expired sign-in is now said out loud (#320).** When the server stopped accepting a device's session, the shared-list requests failed silently: the Lists page rendered "No shared lists yet" and the only trace was a "Sync GET failed: 401" in Settings. Now:
  - Sync and every shared-list request (`apiFetch`, wrapping `fetch` for those calls) report a 401 to one place, `markSessionExpired()`, which sets `sessionExpired` on the sync status. It does nothing on a device with sync off, so a signed-out visitor's 401 isn't called an expiry.
  - A banner on every page except Settings says sync and shared lists are paused, that your saved titles are safe on the device, and links to **Sign in again**.
  - Settings shows a passphrase field right in the sync status ("Sign in again"), with no sign-out first. The next good sync clears the flag.
  - The Lists page shows why the shared lists didn't load instead of the empty state, keeps whatever it had already loaded rather than wiping it, and offers **Try again** for other failures.
- **The recovery code's Copy button (#318)** was small gray text that looked disabled, gave no sign it had worked, and did nothing where the clipboard API isn't available. It's now a bordered **Copy code** button that turns into **Copied ✓**, falls back to the legacy copy path, and says so if neither works, and tapping the code selects all of it. The same helper (`lib/clipboard.ts`) now backs the invite, read-only and whole-queue link copy buttons on the Lists page, which used to throw on a refused clipboard.
- New e2e specs for the expired session and the copy button; unit tests for `copyText`, the 401 handling in sync and shared-list loading, `searchMultiPage` and the new endpoint.

## [1.49.2] — 2026-12-02

### fix: ✕ in a personal list only removes the title from that list; the list header stays accurate

Two bugs on the Lists page, both in how a personal list behaves once it's expanded.

- **✕ no longer deletes the title from your queue (#330).** On a card or row inside a personal list, ✕ (and the detail panel's remove button) used the queue's remove, which soft-deleted the whole title: gone from the queue and from every other list it was in. Now ✕ takes the title off *that list only* and says so: its label is "Remove from {list}". Deleting from the queue entirely is still possible from the detail panel, as a separate "Delete from queue…" button that needs a second tap to confirm.
- **The header's count and runtime stay live and match what the list shows (#331).** "12 titles · ~31h" was stored state that only a few handlers refreshed, so it went stale after removing a title or toggling a season, and it counted watched or filtered-out titles the list wasn't displaying. It's now computed from the same visible set as the list body (`visibleInList` / `summarizeList` in `queue-actions.ts`), the way the queue's summary line and shared-list headers already work. The "Nothing here yet" and share-warning copy still talk about the whole list.
- `QueueGridView` and `QueueListView` take an optional `removeLabel` so a page can say what ✕ does.
- New e2e spec `e2e/list-remove.spec.ts` covers both: removing from a list leaves the title in the queue, and the header drops as titles are removed or marked watched.

## [1.49.1] — 2026-11-21

### perf: rate limiting no longer writes to KV on every request

Cloudflare warned the account had used half of the daily Workers KV free tier. The rate limiter was the cause: on every API request it let through, it read a KV counter and wrote it back. That's two network calls per request, and the free tier allows only 1,000 KV writes a day for the whole app. Search suggestions, which fire as you type, sync, and shared-list loads all counted.

- **The counter is now kept in memory** in each running Worker instance (`src/lib/server/rate-limit.ts`). Rate limiting uses no KV reads or writes and adds no network calls, so every API request is also a little faster. The 21 call sites drop their KV argument, and the 11 endpoints that only fetched KV for rate limiting no longer need it.
- **Tradeoff:** counts are per instance, and Cloudflare runs many, so the limits are approximate. That's fine for what they guard: almost every limited endpoint needs a signed-in account, and the point is to stop a runaway client or a flood from running up costs. The hard backstop against one IP flooding `/api/*` is a Cloudflare WAF rate-limiting rule, set up in the dashboard, which blocks requests before they reach the app.
- **Why not Cloudflare's Rate Limiting binding:** it would be the ideal replacement, but Cloudflare doesn't offer it to Pages projects, only to Workers. Moving hosting to Workers would make it available later.
- **KV writes that remain** are only for things that must be stored: a sign-in session (one per login), a read-only share link (one per link created), and the rare sync-failure counter.
- Tests reset the in-memory counter before each test (`src/test-setup.ts`), and new unit tests cover windows, separate keys, and sweeping expired keys.

## [1.49.0] — 2026-11-21

### feat: delete a shared list, or leave one

There was no way to get rid of a shared list once a personal list had been promoted. Now the owner gets **Delete** and members get **Leave**, both with a confirm step, in an expanded shared list's actions on the Lists page.

- **The owner deletes:** the list disappears for the owner right away. Every member keeps its titles as a plain personal list with the same name and color, the next time they open the app, and sees a one-time note saying the owner deleted it.
- **A member leaves:** same result for them, straight away, with no effect on anyone else. Their ranked picks are removed first, so the group ranking stops counting a vote from someone who's gone.
- **What's kept:** each member's own watched and "on my media server" marks, and the list's note where their personal copy has none. Titles already in their queue just gain the list; their existing marks and notes are never cleared. Season progress isn't carried, since on a shared list it's the group's (same as **Copy to my queue**).

**Why the delete is staged on the server.** Shared lists are end-to-end encrypted, so the server can't turn a list into anyone's personal list. Only each member's own app can, by reading the list one last time. So the owner's delete doesn't erase anything at first:
- `DELETE /api/collections/[id]` (owner only) sets a new `deleted_at`, revokes unclaimed invites, and removes the owner.
- Each member's app sees `deletedAt` in the shared-lists listing, keeps the titles, then calls the new `DELETE /api/collections/[id]/membership`.
- Whoever leaves last triggers `purgeIfEmpty`, which erases the encrypted data, invites, and the list itself. An owner alone in a list purges it straight away.
- Every write endpoint (save list data, rename or recolor, remove a member, create an invite) now refuses a deleted list with `410 Gone`. Reading it and leaving still work.
- The owner can't leave a live list, because a list with no owner couldn't be managed. They delete it instead.
- Leaving doesn't rotate the list's key the way an owner removing someone does. The person chose to go, and the server stops serving them the list's data the moment their membership row is gone.

**Needs migration `0006_collection_deleted_at.sql`** (one nullable column on `collections`), applied before this code deploys.

**Known gap:** if a member never opens the app again, the deleted list's encrypted data stays on the server, unreadable to it. A scheduled clean-up after some months could close that later.

## [1.48.1] — 2026-11-21

### docs: bring the README up to date with v0.9.5–v1.48.0

The README was last fully refreshed in v0.9.5. This pass checks it against every release since then and against the code.

- **Removed an inaccurate claim:** Criterion import. Criterion is only on the import-fetch proxy's list of allowed sites, from the v0.5.2 SSRF fix (#65). No parser or UI handles a Criterion export, and a Criterion link would fail as an unrecognised format. Import is now described as Letterboxd and IMDb CSVs plus pasted lists, in both Features and Known limitations.
- **Corrected names:** "Refresh provider data" is now **Settings → Refresh Data**, which also refreshes cast, release dates, and seasons. "Settings → Export" is now **Settings → Export Watchlist**.
- **Added shipped features the README didn't mention:**
  - notes on titles (v1.3.1)
  - a title in several lists at once, each list with its own order (v1.19–1.20)
  - drag-and-drop actions (v1.32–1.39)
  - installable and offline (v1.43)
  - the desktop backdrop image in the detail panel (v1.13)
  - the services step in onboarding, and signing in from the landing page or the Import section (v1.46)
- **Development section** now covers `PUBLIC_ORIGIN`, `npm run db:migrate:local` (needed for sync, sign-in, and shared lists locally), and the check, lint, unit, and e2e test commands.

## [1.48.0] — 2026-11-21

### feat: the Jellyfin connection follows your account

Before, the server address and token were saved only on the device where you connected, so each device needed its own setup. With sync on, they're now saved to your account too, and every device you sign in on is connected after its next sync.

- **Privacy:** the connection travels as its own field in the sync payload, which is encrypted on your device before upload, so Queuest's server never sees the token in readable form. It's still never included in a `.queuest` export.
- **Merging:** it's merged last-write-wins on a timestamp. **Disconnect** writes a "disconnected" marker that syncs too, so disconnecting on one device disconnects them all instead of being undone by another device's copy. **Reset everything** still only clears it from that device.
- **Validation:** a pulled connection is accepted only if it's a `https://….ts.net` address with a bounded token, so a bad sync payload can't send your token anywhere else.
- **Connect and check** now tests the connection before saving anything, so a mistyped address or token is never stored or synced.

### feat: everyone on a shared list sees titles on any member's media server

On a shared list, the 📀 badge now shows for every member when *anyone* on the list has the title on their server, on the assumption that people sharing a list can use each other's library. The detail panel says whose server it's on, for example "On you@example.com's media server". Each member's own checkbox stays theirs, so one member unchecking never removes another's mark. Nothing changes in storage: each member's mark was already kept separately on shared titles. Only what's shown changed.

The setup guide and README now describe both changes, including that other members of a shared list can see which titles are on your server.

## [1.47.0] — 2026-11-21

### fix: the Jellyfin check missed every movie that's part of a collection

Jellyfin groups movies into collections by default. When it does, a library listing returns one BoxSet in place of each collection's movies, so those movies never reached Queuest's matching. On the library this was found on, 59 of 175 movies were hidden this way, including Ghostbusters (2016) inside its collection. The check still reported success, because it matched every movie that isn't in a collection.

The library request now sends `CollapseBoxSetItems=false`, so every movie comes back individually. Checked against that same real server: the listing goes from 116 movies plus 14 BoxSets to all 175 movies, and Ghostbusters (2016) now matches by its TMDB id.

### feat: the Jellyfin check also marks titles in shared lists

The check used to cover only your queue, which includes your personal lists, since a title in a personal list is a queue row. It now also goes through every shared list you belong to, when sync is on. It sets only your own entry in each matching title's per-member `in_library` map, the same mark the checkbox sets, and never touches other members' marks. Like the personal pass, it only adds marks. It skips titles you've already marked and titles removed from the list, and pushes once per list that has new matches. A list that fails to load or save is skipped without stopping the rest, and the shared pass never fails the personal one. **Check library now** reports both counts, for example "Marked 3 new titles in your queue and 2 in shared lists."

Titles that were missed are marked on the next check: automatically within 6 hours of opening the app, or straight away with **Settings → Media Server → Check library now**. The setup guide now says shared lists and movies in collections are covered.

## [1.46.0] — 2026-11-21

### feat: sign in from the landing page and the Import section

Before, the only way to sign in to an existing account was Settings → Sync. On a fresh browser that meant going through onboarding first, or hunting for it. There are now three entry points:

- **Landing page:** the hero says "No account needed. Stays in your browser. Have an account? Sign in". The page footer also has a Sign in link. Both show only to visitors who haven't been onboarded on this device.
- **The Add page's Import section** (now titled "Import from list, Queuest Backup, or account") opens with "Already use Queuest on another device? Sign in to bring your queue here." This shows only when sync isn't on.
- **The onboarding footer** has "Sign in to an existing account" next to "Import a watchlist instead".

All three go to `/settings?sync=signin#sync`, which opens Settings straight to the sign-in form with a short explanation. A successful sign-in from there finishes onboarding:

- it marks the device welcomed, so a cold load of `/` goes to the queue
- it waits for the first sync pull, so the queue isn't empty on arrival
- it goes to `/app`

A pending shared-list invite keeps its own redirect. Signing in from Settings directly works as before.

## [1.45.0] — 2026-11-21

### feat: Jellyfin library check

Settings has a new **Media Server** section. Enter your Jellyfin server's address and an access token, and Queuest asks Jellyfin which movies and shows it has, then marks matching queue titles as "On my media server" (the checkbox from 1.44.0). After that, the check runs when you open the app, at most every 6 hours, and there's a **Check library now** button.

- **The browser talks to Jellyfin directly.** The address and token are stored only in this device's IndexedDB, outside the sync blob, so they never reach Queuest's servers or your other devices. Reset everything clears them.
- **Tailscale addresses only.** The address must be `https://…ts.net`, which is what `tailscale serve` gives you. An https page can't call a plain-http server, and the CSP's `connect-src` now allows `https://*.ts.net:*` (any port) and nothing else new. Checked in the browser: a `.ts.net` request passes CSP and other hosts are still blocked.
- **Matching** uses TMDB id plus movie/series type, with IMDb id as a fallback. Jellyfin's provider-id keys are read case-insensitively.
- **It only ever adds marks.** It never unchecks a title, since you may have marked one by hand for a different server.
- **The automatic check fails silently** (usually you're just off the tailnet) and tries again next time you open the app. The Settings button shows a specific error instead: can't reach the server, rejected token, or an HTTP error. A connect attempt whose first check fails isn't saved.
- **Setup guide:** [docs/jellyfin-tailscale.md](docs/jellyfin-tailscale.md), linked from the README, covers `tailscale serve`, getting a token, and troubleshooting. That includes the most common mistake: adding `:8096` to the address, which points at Jellyfin's plain-http port instead of Tailscale's https one.
- **Matches are written in one transaction,** so a large first match triggers one sync push, not one per title. If the Queue page is already open, it reloads to show the new badges.

## [1.44.0] — 2026-11-21

### feat: mark a title as on your media server

The detail panel for a personal-queue title now has an **On my media server** checkbox. Checking it records when you marked it (shown as "since <date>"), and a 📀 badge appears next to the note badge in the queue's list and grid views. The mark is stored as a new optional `in_library_at` timestamp on the item, so it syncs between devices and carries through backup export/import like notes do. It's a user edit, so it stamps `updated_at` and follows the existing whole-item last-write-wins merge. Checking it again on a title that's already marked does nothing, so the original date is kept. Shared-list titles get the checkbox too, but stored per person. A new `in_library` map on shared items records each member's own mark (account id → when they marked it), so your mark shows only for you. It's merged per account the same way the shared-list watch marks are, so two members marking at once don't overwrite each other. Promoting a personal list to a shared one turns your existing marks into your entries in that map, and copying a shared title into your queue drops the map. It's manual only for now. Pulling this automatically from Jellyfin is a possible follow-up.

## [1.43.1] — 2026-09-20

### docs: the README now says what's actually measured (#259)

The README said "No analytics" (Data & Privacy) and "nothing is tracked" (How it works), but two aggregate measurements already ship: Cloudflare Web Analytics, which Cloudflare's edge injects into every page (the CSP was opened for it in #233), and #254's content-free failure counters, which post a failure-class name to `/api/failure` when a sync fails in one of six specific ways (signed-in sync users only). Neither is per-person, but "no analytics" wasn't accurate, and for a product that leads with privacy the wording is the point.

Both are now described under Data & Privacy, and the "nothing is tracked" line points there. The claims are limited to what was checked: Cloudflare's docs state Web Analytics uses no cookies or `localStorage` and doesn't fingerprint, and the beacon's own source passes every reported `location` and `referrer` through a function that strips the query string and `#fragment`, so a search term in `/add?q=` isn't sent. Page paths are, so a share-link path (`/share/<token>`) is visible to Web Analytics as a path; the key lives in the fragment and is never sent.

This also records the decision on #259, whether onboarding thresholds (the ~10-item Lists hint, the ~20-item sync nudge, the weekly-hours default of 6) deserve measuring: not now. No new measurement is added, and those thresholds stand as explicit guesses to revisit through feedback rather than data.

## [1.43.0] — 2026-09-20

### feat: Queuest now opens offline (#257)

The app installed to a home screen but had no service worker, so an installed copy opened to a network error with no connection — even though the whole queue already lives in IndexedDB and every main view only reads local state. The data was local; the app just couldn't boot without a network to fetch its own JavaScript.

New `src/service-worker.ts` precaches the app shell (the Queue, Add, Lists, Budget, Settings, and landing pages) plus every build asset, so those tabs boot and navigate with no connection at all. What it intercepts is an allowlist (`classify()` in `$lib/sw-routing.ts`, unit-tested on its own), not a denylist: anything not explicitly matched — `/api/*` (including the versioned, precondition-based sync and shared-list blobs, where a stale cached GET could cause a spurious 409 loop or a merge against outdated state), SvelteKit's `__data.json` requests, `_app/version.json`, non-GET requests, and every cross-origin request — is left untouched, so it hits the network exactly as before and can never end up in a cache.

Pages are network-first (with a 3-second timeout for a connection that's up but useless), falling back to the precached copy only when the network fails. Online, you always get the current HTML, so a stale shell can't pin anyone to an old build — the cache is only ever written at install, never at runtime, so the cached HTML always matches the cached chunks. Install fetches the pages first and the assets second, so a deploy landing mid-install fails the install rather than caching mismatched builds, and a new worker replaces the old one immediately, so a broken one can always be fixed. A page that genuinely needs the network (a share link, say) shows a small "You're offline" page built into the worker instead of the browser's error. For long-lived tabs — a home-screen PWA can stay open for days — SvelteKit now polls for new builds every 30 minutes and a small banner offers a reload, and the worker re-checks for updates whenever the app returns to the foreground.

Anything that needs a connection now says so instead of failing silently: Add's search is disabled with "You're offline — search needs a connection. Your queue and lists still work.", the error page reads "You're offline" rather than "500 · Failed to fetch" when offline navigation to Add fails its server load, and sync now pushes queued edits the moment a connection returns rather than waiting for the next tab switch.

Two things worked out differently than expected, both found by testing in a real browser rather than by reading code. First, the offline page was originally a static file, but Cloudflare Pages redirects `/offline.html` to `/offline` (a route that doesn't exist), which made the worker's install fail outright and would have meant it never activated in production — so it's now a string the worker builds a response from. Second, TMDB posters are deliberately *not* cached by the worker: its own `fetch()` calls are checked against the CSP it's served with (`connect-src` doesn't include `image.tmdb.org`), which blocked every poster including online ones, and fixing that would have meant a CSP exception for the worker with a failure mode that breaks posters for everyone. It turns out not to be needed for the common case — TMDB serves posters with a year-long `max-age`, and the browser's own HTTP cache already shows any poster you've seen while offline. A poster you never loaded online can't appear offline, and a browser that evicts its HTTP cache under storage pressure (iOS Safari is the likeliest) may drop some; worth revisiting if that shows up in practice.

The worker is registered manually and only in production builds (`serviceWorker: { register: false }` in `svelte.config.js`), so `vite dev` never runs one under HMR. CSP needed no change for registration itself; `worker-src 'self'` is now stated explicitly in `kit.csp`, `hooks.server.ts`'s fallback, and `_headers`. Playwright blocks service workers by default now so the existing specs still see the network directly; the new `e2e/offline.spec.ts` opts back in and covers booting and navigating offline, the search and error-page messaging, the offline page, that nothing from `/api/*`, `__data.json`, or `version.json` ever lands in a cache, and that registering raises no CSP violations on either the prerendered landing page or a dynamic one.

### fix: real app icons and matching launch colors (#316)

The manifest's only icon was the 1200×630 social-share banner, and there was no `apple-touch-icon` at all. Checked against Chrome itself rather than assumed: headed Chromium reported `manifest-missing-suitable-icon` and `no-acceptable-icon` for the manifest as shipped, and reports neither now (headless Chromium skips these checks entirely and reports nothing either way, so it isn't evidence).

Added 192×192 and 512×512 icons, a 512×512 maskable icon (full-bleed, with the glyph kept inside the central safe zone launchers crop to), and a 180×180 `apple-touch-icon` linked from `app.html` — all rendered from the mark the inline favicon already used (a white bold "Q" on `#f97316`), so no new design, just that mark at the sizes installers ask for. `og-image.png` is now only for link previews and is out of the manifest's `icons`. The manifest's `background_color` and `theme_color` are now the dark palette (`#030712` / `#0f172a`): dark is the app's default, and `background_color` is what an installed app paints while launching, so it used to open on a white flash.

The service worker's precache now also skips `og-image.png`, `robots.txt` and the icons — they're only read by crawlers or at install time, so downloading them on every worker install was wasted bytes.

## [1.42.0] — 2026-09-20

### fix: importing a list or accepting a share link no longer drops previously removed titles (#313)

The same tombstone collision v1.41.0 fixed for search and "Copy to my queue" (#312) was still live at the other two places that add titles: a removed title still occupies its slot in `watchlist`'s unique `[tmdb_id, media_type]` index, so re-adding it throws the same `ConstraintError` a genuine live duplicate does — and both call sites checked `existing.deleted_at` afterward but treated the tombstoned case as a dead end.

**Pasting/importing a list** (`importRows`) was the worse of the two: on a tombstoned collision it skipped the tag/shared-push branch but then incremented the added counter unconditionally, so the banner read "✓ Added 1 title." while the queue stayed empty — and the title wasn't listed under "Not found" either, so nothing anywhere hinted it hadn't landed. **Accepting a read-only share link** (`addAllToQueue`) reported the title as a skip, which the share page renders as "already in your Queue" — inaccurate, since it had been removed — and still didn't add it.

Both now revive the row via `reviveItem` (added in v1.41.0), the same fix in the same shape: the revive carries the target list tag through the payload itself (a wholesale write, so no separate `addQueueTag` call), and an imported title revived into a shared-list target is pushed to the shared collection like any newly added one. `share-token-actions.ts`'s "one case genuinely left to skip" is gone; a skip is now reserved for a collision with no matching row at all. Confirmed against the real IndexedDB in the dev server, before and after: import, remove, re-import went from a false "Added 1 title" with an empty queue to the title actually returning, and the share-link path went from a wrong skip to a real add.

## [1.41.0] — 2026-09-17

### fix: re-adding a previously removed title silently did nothing (#311)

Found while manually testing Phase 3 of drag-to-reorder (#306) against the real local backend: remove a title from the queue, then re-add it — via search's "Add to Queue," or a shared list's "Copy to my queue" drag action — and nothing visibly happened. No error, but the title never reappeared.

Root cause: `removeItem` soft-deletes (stamps `deleted_at`, never calls `store.delete()`), so a removed row keeps occupying its slot in `watchlist`'s unique `[tmdb_id, media_type]` index. Re-adding the same title collides with that tombstone and throws the same `ConstraintError` a genuine live duplicate would throw — and every call site catching that error (`addAndPlace` in `add-actions.ts`, the new `addCollectionItemToQueue` in `queue-actions.ts`) treated it as "already satisfied, nothing more to do" without checking whether the row it collided with was actually still active.

New `reviveItem` in `db.ts` clears the tombstone and writes the row as a wholesale-fresh add (unwatched, no stale list membership or notes carried over, landed at the end of custom Rank order same as any new item) — reusing the tombstoned row's id rather than the old data. Both call sites now check `existing.deleted_at` after a collision and revive instead of no-op. `updated_at` is stamped fresh on revival, so it wins the sync engine's last-write-wins merge against a still-tombstoned copy on another device once they sync.

## [1.40.0] — 2026-09-16

### fix: Choose List dialog's inactive chips now preview the list's own color (#308)

Reported right after the Choose List dialog shipped (#307, v1.39.0): a list's configured color only ever showed up on its chip *after* the item was already in that list — every unselected chip rendered flat gray regardless of what color the list actually held, so there was no way to scan/recognize a list by color while picking, only confirm it after the fact. The `style={isActive ? ... : ''}` binding in `ChooseListDialog.svelte` (copied verbatim from `DetailPanel`'s original chip markup, which had the same gap) only ever applied `queueColors[name]` in the active case. Both states now show the list's own color — solid fill once selected, a colored border/text tint before that — matching the pattern the shared-collection chips right below them already used.

### fix: personal list accordion's expand caret moved to the leading edge (#309)

`/lists`' personal-list header rendered its disclosure caret (▸) as the *last* child of the toggle button, after both the title and the "N titles · ~Xh" runtime text — landing it oddly glued to the right of the runtime clause instead of reading as a disclosure marker for the row. The Shared Lists accordion directly below it on the same page puts the identical caret first, before the title. Moved the personal-list caret to match.

### docs: refresh screenshots for Collections and sync, the rest of #195

#298 (earlier this cycle) only reshot the landing hero and a flat, listless Gantt demo — the actual asks in #195 (a queue with colour-coded lists and per-list runtime totals, the Gantt view's list axis toggle, a Sync settings shot, and a light-mode shot) were still outstanding. Added `docs/screenshots/lists-collections.png` (`/lists` with two colour-coded lists, one expanded), `queue-gantt-by-list.png` (the Gantt view's "Group lanes by: List" axis, previously undocumented), `sync-settings.png` (a synced throwaway account in Settings → Sync, per the issue's own instruction not to shoot a real email), and `grid-view-light.png` (light mode, doubling as the Grid view's colour-coded list badges) — replacing the stale, unused `grid-view_lightmode.png` that predated the drag-handle and Lists work. Updated the README Showcase section's captions and image order to match.

## [1.39.0] — 2026-09-15

### feat: a focused Choose List dialog, reachable from the drag tile and the detail panel

The drop-zone action bar's "Add to list" tile (#294-drag Phase 2) opened the full detail panel — a workaround from when listing every list as its own tile in the bar didn't work as a real interaction. That's heavier than the job calls for: picking up a card to add it to a list doesn't need the poster, overview, cast, notes, and seasons along for the ride.

New `ChooseListDialog.svelte` — just the list-membership picker (the same chip-toggle interaction the detail panel already had, immediate-commit per click, no staging), as a small centered modal rather than an edge-anchored sheet, since one of its two triggers — the drag tile — vanishes the instant the drag ends and has no stable element left to anchor a popover to. Matches the app's one other centered dialog (Settings' Feedback modal) rather than inventing a new pattern.

`DetailPanel` no longer owns list-mutation logic itself (`onAddTag`/`onRemoveTag`/`onClearTags`/`onAssignShared` are gone from its props) — its List section is now a read-only summary of current membership plus a **Choose lists →** button that opens the same dialog, stacked on top of the still-open panel. **Manage lists →** (navigates to `/lists`) is untouched, a distinct affordance from picking this one item's own lists. Since the dialog can open from inside an already-open detail panel or entirely on its own from the drag tile, each list-mutation refreshes both the dialog's and (if showing the same item) the detail panel's state, so toggling a chip in one updates the other live without either closing.

## [1.38.0] — 2026-09-15

### feat: bring drag-to-reorder to shared lists, phase 3 (final) of the unified model

The last piece of #294-drag: shared lists' Grid/List views now carry the same persistent drag handles as the personal queue, with the same drop-zone action bar underneath — **Copy to my queue**, **Move to top of my ballot**, and (once you've actually ranked something) **Remove from my ballot**.

A shared list has no canonical order of its own to drag into — its "Rank" sort is a read-only Borda tally across every member's ballot, not a writable field — so dragging here can only coherently mean "edit my own ballot," reusing `setMyBallot` exactly like the existing ☆-to-rank panel already does. Dropping a card anywhere else in the grid/list (not on a tile) commits wherever it landed as the new ballot, the same mechanic the dedicated ballot panel already offers, just reachable straight from the card itself now.

The tally being read-only ruled out Phase 1's snapshot-then-switch trick (there's no field to pre-seed that would make the post-switch view match the pre-switch one, since the tally is a pure function of everyone's ballots). Used a local freeze instead: the instant a drag starts, the currently-visible order is captured and the view reads from that frozen snapshot instead of the live, tally-driven one until the drag's own effect has actually landed — so flipping to Rank sort underneath an in-progress drag never reflows the card out from under the cursor, and releasing the freeze only after the ballot commit lands (not before) avoids a visible flash back to the stale order.

New `addCollectionItemToQueue` in `queue-actions.ts` — a `CollectionItem` isn't a differently-shaped type needing conversion, it's `WatchlistItem`'s own interface minus `id` (see `types.ts`'s own doc comment), so this is the same `addItem()` primitive every add path already uses, just stripping the two collab-only fields and the shared list's own membership/queue-specific ones. Reuses `add-actions.ts`'s existing "a collision here means already queued somewhere, treat it as satisfied" precedent for a duplicate rather than inventing a new one.

This completes the three-phase drag-to-reorder initiative: persistent handles everywhere (v1.32.0), a drop-zone action bar (v1.35.0), and now shared lists using it too — all sharing one interaction language across the whole app.

## [1.37.0] — 2026-09-15

### fix: drop-zone action bar never worked on a real queue, only short test lists

v1.36.0's reliability fixes were verified against a 3-item test queue and genuinely helped — but the actual remaining failure only shows up with a real, longer queue, which is exactly what every real user has. Reproduced directly: a 23-item queue's Grid renders a CSS grid box 2285px tall against a 768px viewport, because the box spans every row it has, not just what's currently scrolled into view.

`svelte-dnd-action` decides which zone a drag is "in" by comparing the pointer against each candidate zone's raw bounding box and picking whichever wins a depth-based tie-break — there's no concept of "visible" versus "off-screen but technically still inside this box." Once a queue is taller than one screen, the origin Grid/List zone's box already contains the action bar's fixed on-screen position long before the pointer physically gets there, so it always won that comparison — the tile was never a candidate, on any list longer than a screen's worth of cards, regardless of how carefully the pointer was aimed. This is the actual root cause of the original report (the fixes so far had addressed real but secondary problems).

Fixed by no longer asking `svelte-dnd-action` which zone the drag is in for this specific question. The action-bar tiles are now plain elements, not `dndzone` targets; a small pointer tracker in `DragActionBar.svelte` calls `document.elementsFromPoint()` directly on every move and walks the returned front-to-back stack (needed because the library's own floating dragged-card clone, at `z-index: 9999`, is the actual topmost hit at the cursor and has to be looked past) to find whichever tile, if any, is really underneath the pointer. Both the live highlight and the final drop decision now come from that, entirely independent of the size of whatever list the drag started in. Grid/List's own same-zone reordering is untouched — still `svelte-dnd-action` end to end, just no longer asked to arbitrate against a zone that isn't really there.

## [1.36.0] — 2026-09-15

### fix: drop-zone action bar was unreliable and unclear on a real device

Real-device testing of v1.35.0's action bar surfaced three problems synthetic testing hadn't: drops frequently just fell back to a same-zone reorder instead of triggering a tile; nothing showed which tile a drop would actually land on; and listing every personal/shared list as its own tile in the bar didn't work as a real interaction — too many small, identical-looking targets.

**Why drops were missing**: `svelte-dnd-action` reuses the same `flipDurationMs` value passed to a zone both for the reorder-flip animation and, less obviously, to pace its own cross-zone polling loop (roughly `max(flipDurationMs, 100ms)`). Grid/List's 250ms flip duration meant the library only rechecked "which zone is the pointer over" about every 267ms — slow enough that a normal decisive swipe down to the action bar could finish inside a single gap, landing the drop back in the origin zone no matter where the finger actually was on release. Grid and List now pass `flipDurationMs: 0` to the drag zone specifically (decoupled from the animation, which still runs off its own separate value), dropping the library into its ~21ms polling path.

**Highlight**: the library's own `dropTargetStyle`/`dropTargetClasses` mark every eligible zone as valid for the whole drag, not "the pointer is over this one right now." Each tile now derives its own targeted state from whether the shadow item is currently inside it (`onconsider`'s own item array, already tracked) and applies a clear active style — scale, ring, solid color — independent of the library's styling hooks.

**"Add to list" is one tile now, not six.** Dropping on it reopens the item's own detail panel — the exact personal/shared list picker that already exists there — instead of trying to fit a tile per list into the bar. Down to three tiles total (Move to top, Move to bottom, Add to list), each roomier and easier to land a drop on.

## [1.35.0] — 2026-09-15

### feat: drop-zone action bar, phase 2 of the unified drag-to-reorder model

Phase 2 of #294-drag: picking up a card or row now also raises a fixed bar along the bottom of the screen with a handful of one-drop actions — Move to top, Move to bottom, and one tile per list the item can be copied into (capped at 6, with a "+N more — open the card" note beyond that pointing at the existing detail-panel picker rather than growing into a scrollable list of its own). Drop the card onto a tile instead of a normal grid/list position and that tile's action runs instead of a reorder. On `/lists`, the tile set is scoped to whichever list is actually being dragged from — the list itself is excluded from its own copy targets, and every other personal list plus every shared list the account belongs to is offered.

Built on `svelte-dnd-action`'s own cross-zone `type` matching rather than manual hit-testing: each action tile is its own tiny drop zone sharing a type with whichever surface started the drag. Dropping onto a tile is a "move to another zone" as far as the library's concerned, which by default deletes the item from its origin zone's own tracked list — both Grid and List's `onfinalize` now special-case that trigger to put the card back exactly where it was, since the real effect happens entirely in the tile's own closure, not through the normal reorder path.

Two things came out of building this that also affect plain reordering, both shipped as part of this rev rather than held back:
- `useCursorForDetection` is now on for both zones. The library's default hit-testing point is the *dragged card's own center*, not the cursor — a reasonable default when a handle sits in the middle of what it drags, but ours sit at an edge (Grid: bottom bar; List: leading edge), so the center trails the actual touch point by a large, size-dependent offset. Harmless for a same-zone reorder (both the "entered" and final-index math carry the same offset, so it mostly cancels out), but it meant the reference point often never reached the action bar at all — dragging felt unresponsive the moment a target lived somewhere other than inside the originating list.
- Along the way, confirmed directly (a `display:contents`-style aside from v1.34.0's fix, this time verified against the library's own `requestAnimationFrame`-gated observation loop) that this environment's own browser-automation tooling won't reliably drive a multi-zone drag unless something forces the tab to actually render a frame partway through the gesture — not an app bug, just a note for how this and future drag work gets verified in this session.

`queue-actions.ts` gains `moveItemToEdge`/`moveCollectionItemToEdge`, thin wrappers around the existing `reorderItems`/`reorderCollectionItems` that just reorder to `[item, ...rest]` or `[...rest, item]` first. New `drag-session.svelte.ts` singleton (same shape as `queue-controls.svelte.ts`) and `DragActionBar`/`DragActionTile` components, mounted once in `+layout.svelte`.

Phase 3 (bringing this and persistent drag itself to shared lists — building your ballot by dragging, copy to queue) follows as its own rev.

## [1.34.0] — 2026-09-15

### fix: grid view drag never actually reordered anything

Dragging a card and dropping it on another didn't displace it — the card would follow the cursor, but nothing swapped places, and List view (dragging the exact same data through the exact same `svelte-dnd-action` config) worked fine. Root cause: Grid's drop zone was a `class="contents"` wrapper div, kept out of CSS grid layout so cards stayed direct grid children (#231) — but `svelte-dnd-action` decides whether the pointer is over a zone at all by calling `getBoundingClientRect()` on the zone element itself, and a `display: contents` element always reports a zero-size rect (verified directly: `{top:0,left:0,width:0,height:0}` for any such element, in any browser). That rect check is what gates every reorder-tracking event the library fires — with it permanently failing, the pointer was never recognized as "inside" the Grid zone for the whole gesture, so nothing ever swapped, no matter how the drag was carried out. Applying `dragHandleZone` to the CSS grid container itself, instead of a transparent wrapper one level in, fixes it: the grid element already needs to be a real box for layout, so it has a real rect to hit-test against, and no extra element is needed since the grid's own children were already the drag items.

This also retroactively explains an earlier assumption in this initiative's own dev notes, that a drop not completing under browser automation was a "known limitation of synthetic pointer events" — it wasn't; it was this bug, hit by real touch input the same way.

## [1.33.0] — 2026-09-15

### fix: grid view's drag handle was anchored to the poster, not the card

v1.32.0 put the persistent Grid handle flush to the poster's own bottom edge, reasoning the Watched/Remove row below it already "owned" the card's literal bottom. That was wrong in practice — reported as drag-to-reorder "not doing anything" on mobile grid view, because the actual press target was a thin band between the poster and the title, not where anyone would look for it (under the Watched button, matching where the List view's handle already sits relative to its row). Moved `DragHandle`'s `card` variant to a full-width bar at the true bottom of the card, below Watched/Remove, and restyled it from an over-image dark overlay to a plain bar matching the card's own chrome now that it's no longer sitting on top of a poster. List view (which already anchored correctly) is untouched.

## [1.32.0] — 2026-09-15

### feat: persistent drag handles, phase 1 of a unified drag-to-reorder model

First of three revs bringing the rest of the app's drag-to-reorder up to what the shared-list ranked-choice ballot already proved out — a handle that's just always there, not something you have to switch into Rank sort mode to even see. Grid and List views' handles are no longer gated behind Rank mode; they're always rendered (bottom edge of the poster on Grid, leading edge of the row on List — the ballot's own handle is untouched, it's the model this generalizes from) and picking one up switches sort to Rank automatically, the same way starting to drag a sorted list in most apps quietly becomes "custom order."

That auto-switch is the part that needed real care: Grid/List's live drag-tracking mirrors the `items` array into local state via `onconsider`, on the assumption that the array doesn't change out from under it mid-gesture. Flipping sort to Rank reactively would violate that — every open list's items recompute against whatever rank is currently stored, which may not match the order actually on screen the instant you picked up the handle. New `snapshotSortOrderLocally`/`snapshotTagRankLocally` helpers (`queue-actions.ts`) fire once, right as a drag starts: they stamp the *currently displayed* order into the rank field synchronously, in memory, before the sort-mode switch happens — so by the time `sortBy` flips to `'rank'`, the freshly-stamped rank already matches what's on screen, and nothing jumps. On `/lists`, where several lists can be expanded at once, every currently-expanded list gets snapshotted this way, not just the one being dragged — they all read Rank order from the same field, so without that they'd all jump the moment the (page-wide) sort setting flips underneath them.

Also added `delayTouchStart` to every drag zone, including the ballot's, which had gone this whole time without it — persistent, always-visible handles meaningfully widen the surface where an accidental touch-scroll could otherwise kick off a drag instead.

Phases 2 (a drag-triggered action bar — move to top/bottom, copy to a list) and 3 (bringing this to shared lists' own item view, unifying with the ballot) follow as their own revs.

## [1.31.0] — 2026-09-15

### feat: landing page mock auto-rotates through its three views

The interactive Grid/List/Gantt mock on the landing page never moved on its own, so a first-time visitor had no particular reason to notice the three tab buttons were clickable — it just read as a static panel. It now auto-advances through the three views every 4 seconds, which doubles as its own hint that they're switchable: watching the highlighted tab move teaches that before anyone needs to click. Stops for good the moment someone clicks a tab manually (auto-advancing after that would just fight their own navigation) and pauses while the pointer is over the panel so a mid-read view doesn't get pulled out from under them. Respects `prefers-reduced-motion` via the same `motion.reduced` check already gating this page's parallax and scroll-reveal.

## [1.30.0] — 2026-09-15

### fix: /lists was capped to a mobile-width column on desktop (#294)

The whole page — personal list rows, and every shared list's expanded poster grid — rendered inside a fixed `max-w-md` (448px) div, nested inside the layout's own `max-w-5xl`, so a shared list's grid was squeezed to a quarter of the screen instead of getting the same multi-column layout `/app` gives the identical content. `QueueGridView`/`QueueListView`/`SharedListSection` needed no changes at all — they already use the same responsive grid breakpoints `/app` does; they were purely being starved of width by the one wrapper div. Dropped it, matching `/app`'s own precedent of relying solely on the layout's cap rather than re-declaring it. The two rows that actually become unusable at full width — a growing text input, not just more space — keep their own `max-w-md`: the New List field and any list's rename-input row.

### fix: landing page's interactive mock never caught up to two real UI changes (#286)

Prompted by #285 (which turned out to already be fixed as of v1.28.0 — the per-list runtime-total line on the landing page is accurate, not touched here). The deeper accuracy pass found the mock itself had drifted: it never got the drag-to-reorder handle that replaced rank arrows in v1.25.0/#281, and it never got the Keep/Start/Cancel lane-status badges #242 added to the real Gantt view — notable since feature card 3 ("Know what to cancel") directly sells that exact mechanic, and the mock meant to preview it was missing the one element that shows it. Added a small `⠿` handle to the Grid and List tabs and a Keep/Cancel pill to the Gantt tab's two lanes (thin Hulu → Cancel, over-budget Apple TV → Keep, matching the card's own copy), all in the mock's existing stylized, hardcoded-hex idiom rather than porting the real components' live Tailwind classes. Left the mock's colored-text provider pills alone — the mock's own doc comment already rules out real TMDB image loads on a marketing page, so that's deliberate stylization, not drift. Whether to also add copy for Suggest or shared-list ranked-choice voting — both real, shipped, and currently unmentioned on the landing page — is a scope decision, not a factual correction, and is left for a separate follow-up issue rather than folded into this drift fix.

## [1.29.0] — 2026-09-15

### feat: /add orients you outside the guided onboarding flow too (#293)

`/add` had two faces gated on a single `?onboarding=1` param: the guided signup flow's post-search CTA and nav tip, or — via the permanent "Add" nav tab, the normal everyday way anyone gets here — nothing at all. Before searching, one static line; after adding, no confirmation of where anything went beyond a small inline "✓ Added" swap. Concretely: create a new list on `/lists`, and there was no path to `/add` at all, let alone one that knew which list you meant.

`/lists`' personal list rows now carry a "+ Add" link (`/add?list=<name>`) that gives `/add` a destination to orient around for the first time — naming it in the pre-search copy, defaulting every result card's one-tap action to that list instead of Queue (`AddToListButton`'s new `defaultTarget` prop, inert everywhere else), and offering a way back while the list is still empty. Separately, and for every visit regardless of `?list=` — including the plain nav-tab case with nothing but a bare Queue — a "✓ Added N titles · Go to my queue →" banner now appears once you've actually added something this visit, and stays for the rest of it. A *permanent* CTA on every visit was explicitly out of scope (would recreate #289's nagging problem); a nudge conditioned on having just acted isn't one.

Deliberately not reused: `sq:hints`' dismiss/re-arm/retire system (`#289`/`#291`) — that machinery exists for conditions that can stay true forever and need synced cross-device state; `/add`'s emptiness resolves itself the instant one item lands, closer in spirit to `ListHint`'s plain, no-dismiss shape.

Found and fixed along the way: the search form posted to `/search`, which 301-redirects preserving only `q` — silently dropping `onboarding=1` (and now `list=`) the moment anyone actually searched, which is the whole point of the page. This had been quietly breaking the onboarding CTA's persistence since it shipped; the form now posts to `/add` directly with hidden inputs carrying both params through.

## [1.28.0] — 2026-09-14

### chore: retire the standalone per-list page (#284)

`/lists/[id]` duplicated `SharedListSection`'s own card markup and had drifted out of sync with it release after release as features (notes, DetailPanel, drag reorder, filters, view modes) landed on the accordion instead. Now that `/lists` renders every shared list as a full accordion using that same component, the standalone page supplied nothing the accordion doesn't already cover. Removed it — and its `+page.ts` sibling, which supplied `ogTitle`/`ogDescription` link-preview copy for direct shared-list links — and, matching this app's established pattern for every other retired route (`/search`, `/suggest`, `/collections/join/[token]`), kept it as a 301 to `/lists` rather than letting old bookmarks or shared links 404. One accepted, documented trade-off: a link shared before this ships will unfurl with generic Queuest branding after the redirect instead of "Shared list on Queuest" — the link still works, only the preview card degrades. `/collections/[id]`'s own long-standing redirect (`#208`) now points straight at `/lists` rather than chaining through the page that no longer exists.

### feat: show each list's own runtime total (#285)

The README and landing page have promised this since Lists shipped, but nothing on `/lists` ever rendered it — personal lists never computed a total, and shared lists computed one (`SharedListSection`'s `remainingMins`) only to throw it away, since the one caller that read it via `onStats` was the standalone page just removed above. Personal and shared list headers now both show it next to the existing title count, e.g. "3 titles · ~4h 12m" — an empty list still shows a bare count, no runtime clause.

### feat: assign items to other lists from inside `/lists` (#287)

Opening an item's detail panel from `/lists` deliberately omitted the list-assignment picker — a deliberate cut from the #273/#274 Queue/Lists split, back when `/app` was still where you'd browse a list's contents and its own detail panel already had the picker. Now that browsing lives on `/lists` itself, that was backwards: there was no way to add an item to another list from the exact place you're looking at it. Wired it through, mirroring `/app`'s own detail-panel usage — personal list chips, shared list chips with real membership state, and notes editing, all previously Queue-only.

## [1.27.0] — 2026-09-13

### fix: the nav-tab hint dot was ambiguous on desktop and unreachable on mobile (#288)

A small orange dot lighting up the Queue tab after your first add read like a notification badge, not a "here's what to do next" cue — and its actual content (a swipe/Alt+arrow tab-switching tip) only ever appeared on hover or keyboard focus of that tab. On touch, tapping the tab's `<a href>` navigates rather than holding a hover state, so the tooltip never rendered — and that same tap fired the tab's `onmouseenter`-adjacent dismiss handler, meaning a mobile user could burn the one-time hint without ever seeing it. Removed the mechanism entirely (`NavHint.svelte`, `nav-hint.svelte.ts`, the `sq:nav-hint-dismissed` key, and every wire-up in `+layout.svelte`/`add/+page.svelte`); the swipe/Alt+arrow tip survives only as plain copy under the onboarding "Go to my queue →" button, shown once, not preserved elsewhere.

### feat: Gantt and Suggest get a real discovery path, with dismiss/re-arm/retire state (#289, #291)

Two features had no discovery path anywhere in the app — nothing ever pointed a user toward the Timeline/Gantt view or the Suggest section. Added two new in-flow nudges, each firing when its feature's value proposition becomes concretely true for that user's own data rather than on a usage counter: **Gantt** once the queue's total remaining runtime outgrows the monthly budget (the exact two quantities its bars encode), and **Suggest** once a provider the user isn't subscribed to already holds a full month's worth of unwatched queue weight (reusing `budget/+page.svelte`'s own existing `aggregateByProvider`-based "What to Subscribe to Next" math, not new aggregation logic).

Unlike the existing permanent in-flow hints (`ListHint`/`SyncHint`, #242), both of these conditions can stay true forever — a chronic over-queuer never un-exceeds their own budget — so a permanent nudge would just be #242's nag problem back in different clothes. Added a small dismiss/re-arm/retire state machine instead: dismissing without using the feature re-arms after 30 days, up to 3 total showings; actually using the feature (switching to Timeline view) retires the hint for good. This state (`sq:hints`) is synced across devices rather than device-local — learning a feature exists on one device means knowing about it everywhere, the same way the feature itself is available everywhere.

Since three hints (`SyncHint`, plus the two new ones) could all become independently eligible on `/app` for the same no-sync, large-queue user, added a single priority-ordered arbitration point there so at most one ever shows at once: Sync outranks Suggest outranks Gantt (data-loss-adjacent > money-adjacent > viewing-convenience). `SyncHint` deliberately stays outside the new dismiss system — giving it a dismiss path would cut against it being the one most worth always showing.

### fix: ListHint's self-retiring guard, restored for parity (#290)

`ListHint` on `/lists` lost its `existingCollections.length === 0`/`loaded` guards in the #273 Queue/Lists split — not a currently-visible bug (the surrounding markup already only renders it when there are no lists), but the guard belongs on the component itself per its own doc comment, and restoring it is cheap insurance against a future refactor decoupling the two.

## [1.26.0] — 2026-09-09

### fix: forward-migrate version-2 sync/backup payloads instead of rejecting them forever

`APP_STATE_VERSION` bumped 2→3 in v1.19.0 (#274 PR1) when list membership moved from a scalar `queue_tag` field to a `queue_tags` map, and `deserializeAppState`'s version gate started throwing "Unsupported backup format version" for anything stamped version 2. That gate fires on the sync engine's pull step, before merge or push ever runs — so any account whose last-pushed server blob predates the bump gets stuck in a permanent sync-error loop with no path to recovery, and any `.queuest` backup file exported before v1.19.0 fails to import the same way.

Forward-migrates version 2 instead: parses the legacy scalar `queue_tag` field and re-runs it through the exact same duplicate-row collapsing logic the v5→v6 IndexedDB migration already uses (`collapseGroup`/`collapseNotes`, relocated from that migration's closure to module scope in `db.ts` and reused, rather than reimplemented, in `app-state.ts`'s new `migrateV2Items`). A title that was in two lists — two rows under the old shape — becomes one row with both tags active, same as the IndexedDB migration already does for a device's own local data. Both callers of `deserializeAppState` (the sync engine, and backup-file restore) get this fix for free, since neither has any version-specific logic of its own.

## [1.25.0] — 2026-09-09

### refactor: drag handle to poster corner, drop the rank arrows

Grid-card footers in rank mode crammed 5 controls (drag handle, ↑, ↓, watched, remove) into one row under a narrow poster column, visibly spilling over. Since v1.24.0 fully wired drag-to-reorder end-to-end, the ↑/↓ buttons were redundant with dragging — and `svelte-dnd-action`'s drag handles are independently keyboard-operable (tab to focus, space/enter to lift, arrow keys to move), so removing the buttons doesn't regress keyboard accessibility, only a discrete-click alternative to dragging.

Drops the arrows everywhere and relocates the grid card's drag handle to an overlay badge on the poster's bottom-right corner, mirroring the poster's two existing overlay badges (a "✓ Watched" badge top-left, a select-mode checkmark top-right). The poster is a `<button>`, and `dragHandle` makes an element a real `role="button" tabindex="0"` — an interactive element can't nest inside another `<button>` — so the relocated handle is a sibling of the poster button inside a new wrapping `<div class="relative">`, not a descendant. List rows aren't cramped the same way (full-width row, not a narrow card column), so only the arrows come out there; their drag handle stays put.

Removing the buttons made `moveItem`/`moveItemInCollection` (`queue-actions.ts`) fully dead code — no callers left outside their own unit tests — so both were deleted along with the wrapper functions and prop wiring that existed only to call them.

## [1.24.0] — 2026-09-09

### feat: real grid/list views for personal lists, drop vestigial color dot

Personal lists on `/lists` rendered a small hand-rolled thumbnail row instead of respecting the grid/list toggle shared lists and `/app` already honor. Swaps them for `QueueGridView`/`QueueListView` — personal items are already true `WatchlistItem[]`, unlike `SharedListSection`'s `CollectionItem`s, so the same components drop in directly — to get provider chips, watched/remove buttons, season chips, and drag-to-reorder for free. Also removes the list header's static color dot, redundant now that the card's border already carries the identity color.

Surfaced and fixed a latent cross-zone drag bug in the process: none of the three `svelte-dnd-action` zones in the app (`QueueGridView`, `QueueListView`, `SharedListSection`'s ballot-ranking panel) opted out of accepting drops from other simultaneously-mounted zones — harmless while only one zone ever existed on a page at once, but not once multiple lists can be expanded (and dragged within) simultaneously. Fixed by adding `dropFromOthersDisabled: true` to all three.

## [1.23.0] — 2026-09-09

### style: unify each list's management row and accordion into one card

The two-box-per-list look (a gray management row stacked directly on top of the bordered accordion) was visually redundant, and personal list items weren't clickable while shared list items already were. Merges each list into one identity-colored bordered card: the header (name/count/chevron) stays always visible, and both the titles and the management actions (Share/Rename/Delete, or Invite/Info for shared) reveal together on expand instead of the actions sitting pinned above a separate box.

`SharedListSection` gains three small additive props — `footerActions`, `isRenaming`/`nameSlot`, and `newCount` — so its caller can fold rename/invite/info/color-picker chrome into the same card without the component exposing any of its internal expand/decrypt-once state. Personal list items are now clickable, opening the same minimal `DetailPanel` the queue uses, with working season-progress toggling. Collapsing a list now clears any armed delete/rename/promote state targeting it, so a "Confirm delete" button can't sit one click from firing behind a re-expand with none of the context of having just clicked it.

## [1.22.0] — 2026-09-09

### style: restyle Lists page as per-list accordions (#273 follow-up)

Reverts the "Browse" toggle + full-width Grid/List panel from the initial #273 split in favor of the accordion style shared lists already had at the bottom of the Queue page before that split: `SharedListSection`'s non-inline mode (border-color = the list's own identity color, chevron toggle, titles revealed on expand, its own cached component instance so re-expanding doesn't re-decrypt) is simply re-added to `/lists` unchanged. Personal lists get an equivalent, lighter card — same border/chevron/count shell, poster+title rows with rank move-up/down when sorted by Rank. Multiple lists (personal or shared) can be expanded at once now, matching how shared lists always behaved.

Removes what the dropped panel needed and nothing else did: `QueueGridView`/`QueueListView` usage built for it, and the filter dock's whole "List" filter section plus `queueControls.collectionFilter`/`sharedFilterId`/`sharedListOptions` — dead now that list browsing isn't dock-driven at all.

### fix: TMDB attribution logo stopped loading

The footer's hardcoded asset URL carried a stray `/2/` path segment (`/assets/2/v4/logos/...`) that TMDB's asset host no longer serves. Confirmed via TMDB's own current logos-attribution page that the same file still exists at `/assets/v4/logos/...`, one segment shorter.

## [1.21.0] — 2026-09-09

### refactor: split Queue and Lists — list browsing moves to /lists (#273)

`/app` goes back to being just the flat personal queue: the "Shared Lists" browse section, the `collectionFilter`-driven inline shared-list view, and `ListHint` are all gone from it.

`/lists` gains real browsing: each personal or shared list row gets a "Browse" toggle (replacing v1.20.0's rank-only "Reorder" widget) that sets `queueControls.collectionFilter` — the same value the filter dock's "List" section already wrote. A personal/Uncategorized selection renders the list's items via `QueueGridView`/`QueueListView` (reusing the same sort/filter pipeline and per-list rank reordering as the queue); a shared selection reuses `SharedListSection` unchanged. `sortBy`/`sortDir`/`viewMode` hydrate from and persist to `localStorage` from both pages now, since only whichever page was mounted previously listened for dock-driven changes.

## [1.20.0] — 2026-09-08

### feat: list chips, multi-select assignment, per-list rank (#274 PR2 of 2)

Replaces the single-color swatch and Group toggle with per-title list chips — personal (filled) and shared-derived (outlined) as visually distinct clusters, since a promoted personal list and its same-named shared counterpart can both be active on one item at once. `DetailPanel`'s List picker and the Queue page's bulk-assign bar both become genuinely multi-select chip pickers, backed by new add/remove primitives (`addItemToCollection`, `removeItemFromCollection`, `bulkAddToCollection`, `bulkRemoveFromCollection`) that replace `setItemCollection`/`bulkSetCollection`'s old single-select "replace membership" semantics — an item can now be added to or removed from any number of lists independently. The Lists page gains move-up/move-down UI backed by new `moveItemInCollection`/`setTagRank` primitives, scoped independently per list. The Group toggle is gone from the dock now that chips show membership directly; the Gantt view's own "Group lanes by" axis is unaffected.

## [1.19.0] — 2026-09-08

### refactor: one row per title again — list membership is a map, not a duplicated row (#274, PR1 of 2)

Since #221, a title in two lists was stored as two independent rows (one per list), and each row's `watched_at`, `notes`, `watched_seasons`, and `sort_order` diverged independently — mark something watched under one list and it stayed unwatched under another. This collapses that back to one row per title (`[tmdb_id, media_type]` global uniqueness again) and replaces the scalar `queue_tag` field with `queue_tags?: Record<string, { rank?: number; at: string; deleted?: true }>` — a per-list membership map with its own per-key merge across devices, since a plain union (like the existing `watched_seasons` merge) can't express *removal*: untagging on one device would otherwise get silently resurrected by a stale copy on another that hasn't synced.

This is the atomic model swap only — migration, merge rewrite, and the minimum UI adaptation to keep every screen working, no new multi-select UX (that's a follow-on PR2). The IndexedDB migration (v5→v6) collapses any existing duplicate rows for the same title: tags union (each row's old `sort_order` becomes that tag's `rank`), watched-anywhere wins (this rule is migration-only — the ongoing sync merge stays plain last-write-wins, or Unwatch would stop propagating), `watched_seasons` unions, `notes` concatenate (deduped, truncated with a marker past the existing length cap) rather than picking a winner and silently dropping what someone typed, and a title's membership tombstones correctly rather than resurrecting if one of its list-copies was already removed. `APP_STATE_VERSION` bumped 2→3, so a device that hasn't upgraded yet fails loudly on sync (its old shape's push would otherwise get silently misread) rather than silently corrupting the new shape — the trade-off being that two of the same account's devices on different app versions won't sync with each other until both upgrade.

Promoting a personal list to a shared collection (or adding items to an existing one) is now additive, not a move — the personal copy stays exactly where it was, since under one-row-per-title there's nothing membership-shaped left to remove. Caught two live-only regressions this surfaced: the promotion confirmation dialog's copy still said the titles would "leave this queue" (they don't anymore), and the promoted list's own local color entry was being deleted on promotion under the old move-semantics reasoning, silently losing its custom color even though the list still visibly exists. Also fixed a real correctness gap the initial design missed: since identity is global again, an `addItem()` collision now means "already in the queue somewhere," not "already in this exact list" — `add-actions.ts`/`import-actions.ts`/`share-token-actions.ts` previously treated that as an already-satisfied no-op, which would have silently dropped the requested list assignment; they now additively tag the existing row instead.

### fix: e2e seed helper still used the pre-#274 field shape

`e2e/helpers.ts`'s `seedItem` built its test item with the old scalar `queue_tag`, which `addItem()` now silently ignores — caught by the existing `invite-revoke` E2E test timing out waiting for a "Share" button that never appeared, since the seeded item was actually untagged. Fixed to build the `queue_tags` map instead.

## [1.18.0] — 2026-09-05

### feat: minimal failure observability for sync and collaborative-collection crypto (#254)

75 `catch {}` blocks across the app degrade gracefully and silently — the right call for UX, but it meant the failures that matter most (this is a distributed, end-to-end-encrypted system where the server is deliberately blind) were completely unknowable: "is sync working for everyone?" had no better answer than "nobody's complained." This adds content-free failure *counters* — no user id, no collection id, no titles, just "this failure class happened" — for the sync/crypto paths named in the issue. Scoped deliberately narrow, per the issue's own "worth deciding first" list: the other ~70 catches are local-only (a `localStorage` write failing under Safari private mode, etc.) and aren't worth a network call.

Counters live in the existing `SHARE_KV` namespace, one key per failure class per UTC day (`failure:<class>:<date>`, 90-day TTL), rather than a new Cloudflare Analytics Engine dataset as first attempted — that approach's `wrangler.toml` binding failed to deploy on this project's Cloudflare Pages build for reasons this environment couldn't diagnose (no dashboard/API access to see the actual rejection), and reusing infrastructure already proven to deploy here beat guessing at a fix blind. KV's read-modify-write isn't atomic, so a burst of simultaneous identical failures could undercount by a few — a non-issue at the volume these classes actually fire (occasional retry-loop exhaustion, not a high-frequency event).

Six failure classes, reported via a new `reportFailure()` helper (fire-and-forget, `keepalive: true`, never throws) to a new unauthenticated `POST /api/failure` endpoint (same-origin-checked, rate-limited, validated against a fixed allowlist — never an arbitrary-string sink):

- `sync_409_exhausted` / `collection_sync_409_exhausted` — personal or collection sync gave up after `MAX_RETRIES` straight version conflicts.
- `collection_key_rotated` — a collection PUT was refused because this client's wrapped key is behind the collection's current generation.
- `collection_dek_mismatch` — **new detection, not just new reporting**: the blob GET's `X-Collection-Dek-Version` header was compared against the caller's own `memberDekVersion` *before* attempting to decrypt. That header has existed since the collections work landed specifically to let a client distinguish "encrypted under a generation I don't hold" from "corrupt" — but nothing ever actually read it. `pullCollectionBlob` (and `fetchCollectionState`/`syncCollectionItems`/`syncCollectionBallots` above it) now take an optional `expectedDekVersion` and throw the existing `CollectionKeyRotatedError` proactively on a mismatch, before wasting a decrypt attempt that was always going to fail.
- `collection_decrypt_failed` — decrypt/gunzip/parse failed on a collection blob whose dek version *did* match what was expected: genuine corruption, not a key-generation lag.
- `backup_item_parse_rejected` — a synced item failed `parseBackupItem`'s validation despite arriving from a source (another of the account's own devices, or a collection) that should only ever produce well-formed payloads. `deserializeAppState` now returns a `rejectedItemCount` alongside `items`; only the sync caller in `sync.ts` acts on it; the plain backup-file-import path (`import-actions.ts`) ignores it, since a hand-edited or years-old export rejecting some items isn't a distributed-system health question.

## [1.17.0] — 2026-09-05

### a11y: audit the seven suppressed warnings on the primary interaction surfaces (#256)

Worked each of the suppressed `a11y_click_events_have_key_events`/`a11y_no_static_element_interactions` pairs in `QueueGridView.svelte`, `QueueListView.svelte`, and `DetailPanel.svelte` per the issue's own framework: is this element missing real keyboard reachability, or is the suppression correct and just undocumented?

- **6 of 8 suppressions already had solid explanatory comments** from earlier work — the drag handles and the card/row "click is a convenience only" wrappers. Nothing to change there.
- **DetailPanel's 2 suppressions (the scrim, the poster lightbox) had none** — both are legitimate (a proper Close button and Escape already cover keyboard dismissal), so they get the same comment treatment now.
- **Keyboard-reachability of drag-and-drop, checked empirically**: `svelte-dnd-action`'s built-in keyboard mode (Tab to the handle, Space to pick up, arrow keys to move, Space to drop) already works — confirmed with a real browser test, not just reading the docs. The existing move-up/move-down buttons are a second, independent path. No fix needed; this was already correct and already documented in the code comments.
- **Tab-order pass on the queue card**: poster → season toggles → drag handle/rank buttons → watched toggle → remove, in that order in the DOM — matches the visual top-to-bottom reading order. No fix needed.
- **Contrast audit found a real, systemic bug**: `text-gray-400` paired with `dark:text-gray-500`/`dark:text-gray-600` — the reverse of the correct pairing — was used for secondary text (section labels, item counts, cast names, instructional copy) across `app.css`'s shared `panel-label` utility (used by 6 components) plus several inline instances in the three audited files. `text-gray-400` on white is 2.54:1 (WCAG AA requires 4.5:1 for normal text); the dark-mode pairing was failing too (`gray-600` on `gray-900` is 2.35:1). Fixed by swapping to `text-gray-500 dark:text-gray-400` — the pairing already used correctly elsewhere in the same files (4.83:1 light, 6.99:1 dark) — everywhere the text conveys real information. Purely decorative fallback glyphs (the missing-poster 🎬 placeholder, the missing-photo 👤 placeholder) are left alone; contrast requirements are for text/icons that convey information, not backdrop decoration.
- **Related but out of scope**: `QueueDock.svelte`'s sort-direction toggle button has the same reversed-pairing bug. Left alone since it's outside the three files this issue names — worth its own small follow-up.

## [1.16.0] — 2026-09-05

### Chore: dependency maintenance — clears 6 of 9 audit findings (#250)

An audit pass found the dependency tree itself lean (nothing unused, nothing to discard) but the maintenance behind it stale. This lands the safe part of that pass:

- **`wrangler` 4.90.0 → 4.129.0** (38 minor versions), which also required bumping **`@cloudflare/workers-types` 4.x → 5.x** — wrangler's own peer dependency on it switched majors partway through that range (`4.107.0` was the last version still declaring a `^4.x` peer; `4.108.0`+ all want `^5.x`). Unlike this issue's other deferred major bumps (`vite`, `typescript`), this one is ambient TypeScript declarations only — no runtime behavior, no build-tool semantics — and `npm run check`/`npm run build` both pass clean against it, so it's landed alongside the wrangler bump rather than deferred with the rest.
- In-range minor bumps picked up via `npm update <pkg>` (package.json ranges unchanged, lockfile only): `svelte`, `svelte-check`, `svelte-eslint-parser`, `eslint`, `eslint-plugin-svelte`, `globals`, `tailwindcss`, `@tailwindcss/vite`, `typescript-eslint`, `@sveltejs/kit`, `@playwright/test`.

`npm audit` goes from 9 findings to 3 — all three are the same low-severity `cookie`/`@sveltejs/kit` advisory the issue flagged as upstream-blocked (current SvelteKit is already the latest release; the vulnerable version range extends through it). Left alone per the issue's own recommendation: wait for upstream, don't force an override, and specifically **do not** run `npm audit fix --force` — it resolves by installing `@sveltejs/kit@0.0.30`, a five-major-version downgrade to a 2021 release.

`vite` (6→8), `typescript` (5→7), `@sveltejs/vite-plugin-svelte` (6→7), `vitest`/`@vitest/coverage-v8` (4→5), and `jsdom` (29→30) are untouched, per the issue's own call to treat those as separate work.

## [1.15.0] — 2026-09-05

### Chore: remove four dead `storage.ts` exports, adopt the fifth (#249)

`readString`, `readArray`, and `readDate` had zero references anywhere in the codebase — not in production code, not in tests — and are deleted. `readDate` looked like a plausible fit for `sq:dismiss-cancel`'s per-provider dismissal dates, but that key stores a `Record<string, string>` of dates under one key, not a single date under its own key, so `readDate`'s shape doesn't actually apply there; the existing inline `new Date(d).getTime()` in `progress.ts`'s `cancelCandidates()` stays as is. `getLoadError` in `services.svelte.ts` is deleted the same way — no caller, ever.

`readBoolean` gets adopted instead of deleted: `app-state.ts`, `settings/+page.svelte`, and `app/+page.svelte` each had their own `localStorage.getItem('sq:cancel-alerts') === 'true'`/`readRaw(...) === 'true'` one-liner for the same key. All three now call `readBoolean('sq:cancel-alerts', false)`, which is behaviorally identical (`JSON.parse` accepts bare `"true"`/`"false"` as valid JSON) but goes through the same validated read path as every other typed preference. The issue also flagged `sq:hints-disabled` as a second overlap candidate, but that key and everything that read it were already removed in #242 — nothing to adopt there.

## [1.14.0] — 2026-09-05

### Perf: lazy-load posters everywhere else, and stop re-walking seasons inside runtime sort (#246)

Follow-up to the partial pass in #246/v1.12.0, which only covered the Add page. `loading="lazy" decoding="async"` is now on every remaining poster `<img>` — the Grid, List, and Gantt queue views, all three density levels of `SharedListSection`, and the public share page — so opening a large queue no longer fires every poster request at once, eagerly, before anything's scrolled into view. The detail panel's own poster and backdrop are deliberately left eager, since they're on-screen the moment the panel opens.

Separately, `remainingRuntime()` — which allocates a `Set` and walks the item's seasons — was being called twice per comparison inside the "sort by runtime" comparator in both `app/+page.svelte` and `SharedListSection.svelte`, for a value that doesn't change during the sort. Both now compute it once per item into a `Map` before sorting (the same decorate-sort-undecorate shape already used for the Group Ranking sort, #229), cutting roughly 2·N·log N calls down to N. Not a fix for a user-visible stall — the honest scale is single-digit milliseconds — just a couple of lines matching a pattern already established elsewhere.

## [1.13.0] — 2026-09-03

### Fix: invite path made you click "Create account" twice (follow-up to #265)

The invite CTA correctly said "Create account" and landed on the Sync section as of #265 — but Settings still opened on its default choose-account-vs-sign-in screen, which for this specific arrival has nothing left to disambiguate: the visitor already told the app what they want by clicking a button that said exactly that. Settings now peeks (not consumes) the pending-invite stash at mount and jumps straight to the signup form when one's found, skipping the redundant middle screen. The actual consuming read still happens later, unchanged, to drive the post-signup redirect back to the invite — peeking must never be what clears that stash, or the redirect would find nothing there. A "Back" link still reaches the normal choose screen for anyone who decides they actually want to sign in to an existing account instead.

### Feature: desktop-only hero backdrop in the detail panel (#133)

`backdrop_path` — TMDB's wide 16:9 image, distinct from the poster — is now fetched, stored, and threaded through sync/export alongside every other TMDB-derived field, and rendered as a banner above the poster+meta row in the detail panel's desktop drawer. Mobile's bottom sheet is untouched (this was tried once before, in v0.4.0, and reverted for eating the mobile layout's tight vertical space — the `sm:`-only gate here is specifically to not repeat that). Existing items pick up a backdrop the next time Settings → Refresh Data runs; no migration needed, same as every other optional field of this kind.

## [1.12.0] — 2026-09-03

### Fix: invite CTA button overlapped its own label, and said the wrong thing (#264, #265)

Two compounding bugs on the exact screen a new user sees first when a friend invites them to a shared list. `Button.svelte`'s link branch rendered as `display: inline` by browser default, which silently drops `width`/vertical-margin and makes vertical padding overflow instead of expanding the line box — the button overlapped the label above it and ignored `w-full` (#264). Separately, the invite page's "Create an account" CTA linked to `/settings#sync`, but no such anchor existed, so visitors landed at the top of Settings — three sections above Sync — and were greeted by a button that said "Enable sync" instead of anything matching what they'd just been told (#265). Fixed the component's display mode (fixes all 4 affected buttons at once), added the missing anchor with an explicit scroll (this page is `ssr=false`, so the native anchor-scroll has nothing to jump to at first paint), and renamed the button to "Create account" to match the form it already leads into.

Also, from a scoped accessibility pass over the same two pages: fixed two `text-gray-400` instances missing their `dark:` pairing (too low contrast in light mode) — the sync-status email line and the invite-expiry line, both now `text-gray-500 dark:text-gray-400` like their neighbors.

### Perf: lazy-load posters on the Add page (#246)

`loading="lazy" decoding="async"` on the search-result grid and suggestions-dropdown posters — the first images a new user's own search populates. Part of the broader "nothing in the app lazy-loads images" finding in #246; the rest (queue views, runtime-sort comparator) is unscoped follow-up.

## [1.11.0] — 2026-09-02

### Fix: search suggestions dropdown had no keyboard navigation (#255)

The Add page's search suggestions declared full combobox/listbox ARIA semantics without implementing the keyboard behavior that comes with them — a screen reader would announce an expanded combobox with options, then leave a keyboard user with no way to reach any of them. `ArrowDown`/`ArrowUp` now move a highlight through the list (wrapping at either end), `Enter` picks the highlighted option and otherwise falls through to a normal search submit, and `Escape` closes the dropdown. `aria-activedescendant` and per-option `aria-selected` now track the real highlight instead of a hardcoded `false`. The existing mouse/click path (and its 150ms blur delay) is unchanged.

## [1.10.0] — 2026-09-02

### Fix: invite revocation was unreachable from the UI (#248)

Revoking an invite link was fully built server-side — endpoint, schema, resolution guard, rejection message — but nothing in the app ever called it, so a leaked or misdirected invite link had no kill switch. The Lists page now lists a shared list's outstanding invites (owner-only), each with a two-tap Revoke, using the same arm/confirm pattern as remove-member and delete-list. Added an E2E test (#253) covering the real path end to end: mint an invite through the UI, revoke it through the UI, then confirm the link is actually dead server-side, not just hidden from the owner's own screen.

## [1.9.0] — 2026-09-02

### Allow the same title queued under multiple lists (#221)

A title can now live in more than one list at once — queue it untagged and add it to as many named lists as you like, instead of the first placement blocking every other one. This is also what makes importing a shared list that overlaps one of your own lists actually add the title, instead of silently skipping it. Behind the scenes: the queue's uniqueness moved from global to per-list (an IndexedDB schema migration), and the sync engine's merge logic was reworked specifically so that an ordinary list move on one device never gets mistaken for a new duplicate on another.

### chore: E2E test infrastructure (#253, scoped)

Added Playwright and one test — two browser contexts on the same synced account, confirming an item added on one shows up on the other — as a regression tripwire for the sync-merge work above. Not part of the required PR checks yet; runs on demand via a manual GitHub Actions workflow until it's proven stable.

## [1.8.0] — 2026-09-02

### Invite-flow copy rewrite (#242, final piece)

Third and final piece of the onboarding redesign. Opening an invite link now leads with an outcome-specific reason to sign up ("Create your account to see {list}") instead of generic "set up sync" copy, with the encryption/privacy explanation tucked into a "Why do I need an account?" disclosure instead of always competing with the button for attention. Landing in an empty personal queue via an invite (or a read-only share link) now leads into the same setup screen the front door does, instead of a bare "search to get started" link.

This closes out #242 — all three pieces (setup screen, hint de-floating, invite-flow copy) have shipped.

## [1.7.0] — 2026-09-02

### Onboarding hints move in-flow (#242, fixes #239)

Second of three pieces from the onboarding redesign — the five floating "hint" pills (nav tabs, Lists, sharing, ranking, sync) are gone, replaced with permanent or state-driven copy living right where each one is relevant: a small dot on the Queue tab for tab-switching gestures, in-flow captions under the queue grid and above a shared list's ballot, a permanent line explaining Read-only vs. Share, and a permanent sync line at the foot of the queue. Nothing to dismiss or time out — most of them just stop being relevant once you've done the thing they were pointing at. Settings' "Show onboarding tips" toggle is gone with them.

## [1.6.0] — 2026-09-02

### Onboarding: combined setup screen (#242)

First of three pieces from the onboarding redesign — replaces the two-step Budget-then-Add first-run flow with a single screen: how much you watch (a slider with a live "~N hours, about N films" preview), what you're paying for (service chips), then the existing search to add your first title. Landing's CTA now reads "Start a queue — No account. Stays in your browser."

Subscribed-services data now actually does something: cancellation alerts only flag a service you've marked as subscribed (not just any thin queue), the Gantt view labels each lane Keep/Start/Cancel, and "What to Subscribe to Next" stops suggesting something you already pay for.

## [1.5.0] — 2026-09-02

### Fix: shared-list full-page view was a frozen duplicate, missing 8 features (#243)

Clicking into a shared list from the Lists page landed on `/lists/[id]`, a separately-maintained copy of the same UI that lives in `SharedListSection` — it had drifted out of sync with every shared-list feature shipped since it was written (notes, item detail view, remove item, ballot drag-reorder, filters, sort, grid/list/compact view modes, the ranking hint). It's now a thin host around `SharedListSection`'s existing `inline` mode, so it inherits everything automatically and can't drift again. Also ported the one feature the old page had and `SharedListSection` didn't — small avatars showing who's watched each item — so both surfaces have it.

### chore: collapse repeated logic scaffolding (#244)

Three independent cleanups, no behavior change: the five IndexedDB item-mutation functions in `db.ts` (mark watched, note, tag, progress, refreshed metadata) shared the same ~22 lines of get→mutate→put boilerplate, now a single helper; the three server routes that fetch a title's providers/runtime from TMDB and assemble the same ~11-field bundle now share one `hydrateMedia()` step instead of independently re-implementing it (each new TMDB field previously had to be added by hand in three places); and the `tmdb_id`+`media_type` identity key the collections/sync merge system runs on, previously defined six times across the codebase, now has one definition.

## [1.4.0] — 2026-09-01

### Drag-and-drop reordering for Rank sort and shared-list ballots (#231)

The personal queue's "Rank" sort and a shared list's ballot panel now support dragging a title into place via a small handle, alongside the existing move up/down buttons — those stay as the accessible fallback, since a screen reader or keyboard-only user shouldn't have to depend on how well a third-party drag library's own keyboard mode works.

### Shared list color synced across devices and members (#237)

A shared list's color used to live only in per-device localStorage — a color picked on one device, or by one member, never reached anyone else's view of the same list. It's now stored on the collection itself and read by everyone; changing it is owner-only, same as renaming a list.

### chore: extract repeated Tailwind class strings app-wide (#194)

Presentational patterns (section headings, body text, dividers, panel labels, input/textarea chrome) collapsed into shared Tailwind utility classes; the app-wide primary-action button became a real component. Purely internal — nothing here should look different.

### Remove redundant per-item "Added by" text on shared list cards (#240)

Follow-up to #236 — once a title's border color (and the ranking panel's legend) already show who added it, repeating that as text on every card was just noise. A hover tooltip on the card keeps it discoverable.

## [1.3.1] — 2026-08-31

### Notes on a title (#155)

Add a free-text note to any item from its detail panel — a small 📝 badge shows on the card wherever one's saved. On a shared list, it's one note for the whole list, editable by the list's owner only (enforced in the UI, not the server — the same trust boundary every other item-level edit on a shared list already has, since the blob is end-to-end encrypted).

### Shared list color: attribution border and bounding border (#236)

The per-item colored border in a shared list now shows who added the title, not which list it's in — every item previously got the same color, which was redundant with the list's own boxed border. Full attribution (email) moved to a legend near the ranking UI and the detail view instead of being spelled out on every row. Separately, the list's own color now colors its bounding border instead of a small dot next to the title.

### Cloudflare Web Analytics beacon allowed through CSP (#233)

The site's Content-Security-Policy was blocking Cloudflare's own Web Analytics beacon script — a pre-existing, unrelated account setting colliding with this app's deliberately strict script-src. Allowed explicitly rather than turned off.

### Gantt bars animate (#46)

Bar widths now transition when the monthly budget changes, plus a subtle draw-in on first render.

## [1.3.0] — 2026-08-30

### IMDb links for cast and director names (#180)

Follow-up to #142, which only linked the title itself. Cast members and a movie's director are now clickable, opening their IMDb person page in a new tab — resolved lazily per click through a new small proxy endpoint, not batch-fetched for every name on every result.

### Search finds titles filed under an alternate name (#200)

Searching "nausica" never returned *Nausicaä of the Valley of the Wind* — it's filed on TMDB under its disowned English dub title, "Warriors of the Wind," and the match only happens through an alternate title, which TMDB's own relevance ranking buried on page 2 despite far higher popularity than anything on page 1. Search now reaches into page 2 when page 1 doesn't already have enough results, ranking those extras by popularity.

### Onboarding hints for sync and ranked voting (#191)

Two features that shipped with no onboarding at all — sync and ranked-choice voting on shared lists (#210) — now get the same brief, dismiss-once nudge the app already uses for Lists and Sharing. A new global "Show onboarding tips" toggle in Settings turns all of them off at once.

## [1.2.0] — 2026-08-30

### Shared lists' Rank sort actually sorts by rank (#229)

Selecting Rank in a shared list's filter menu silently fell through to date-added order — the sort had no branch for it, despite the list's own Group Ranking sitting right above the same picker. Rank now orders by that tally's score, with unranked titles trailing in date-added order.

### Search by actor or director (#62)

The Add page only ever matched titles — searching a name like "Denzel Washington" or "Greta Gerwig" returned nothing. Search now also checks TMDB's person index alongside titles; a confident match surfaces their titles in their own "Titles with {name}" section, hydrated through the same provider/runtime pipeline as any other result.

### Live search suggestions (#63)

A debounced autocomplete dropdown now appears as you type in the Add page's search box, instead of waiting for Enter — a cheap, title/poster/year-only lookup, not the full hydrated search.

## [1.1.0] — 2026-08-30

### Detail panel showed date-added instead of release year (#224)

`WatchlistItem` never carried a release year — only the Add/search page's result type computed one, and it was dropped when a title was added to the queue. The detail panel's year fallback then reached for `added_at`, which read as "everything's from 2026" for older titles in shared lists. Items now carry a real `year`, threaded through at add-time and validated for sync/collection round-trips; the `added_at` fallback is gone. Items already in a queue won't show a year until re-added or (in a future pass) backfilled via "Refresh provider data."

### Shared-list links show the actual list in previews (#219)

Pasting an invite link or a shared-list link into a chat app showed generic "Queuest" branding instead of the list itself. Invite links (`/lists/join/[token]`) now preview the real list name and who sent it; `/lists/[id]` shows a generic-but-relevant "Shared list on Queuest" preview instead, since its contents are end-to-end encrypted and there's no way to resolve a name for an arbitrary id without an account.

### Subscribed services get their own onboarding moment (#227)

Subscribed Services already sat before "Add titles" in the onboarding sequence but read as an incidental section rather than a deliberate step. It now explains why it's worth setting up first — so Suggest and the "not subscribed" indicators are useful from the very first title added, instead of being a surprise later.

## [1.0.0] — 2026-08-28

### Ranked-choice voting on shared lists (#210)

Members can rank up to 5 titles per shared list — a "Rankings" panel shows your own ballot (add, remove, reorder) alongside the group's combined pick order, aggregated by Borda count (5 points for a 1st choice down to 1 for 5th, summed across everyone who's ranked). A rank toggle sits on every shared-item card, in the detail panel, and on the `/lists/[id]` page. Ranking is independent of watched status, and a title removed from the list just drops quietly out of the tally rather than needing anyone to clean up their ballot.

## [0.9.9] — 2026-08-28

### Shared-import duplicates say where they already are (#212)

Importing a shared list silently skipped titles already queued under a different list, reporting only a bare count. Skips now name the list — "2 in Horror October, 1 in your Queue" instead of "3 already in queue."

### Custom "Rank" sort for the main queue (#216)

A new sort mode alongside Recent/A–Z/Runtime: drag-free move up/down controls for arranging your queue in whatever order you want. Persists locally and syncs across devices like everything else in the queue. Suppressed when grouped by collection, since reordering across alphabetical sections isn't a defined operation.

## [0.9.8] — 2026-08-28

### Shared-list posters load again (#213)

`/lists/[id]` and the Queue shared-list section were building poster URLs without a size segment — `${TMDB_IMG}${poster_path}` instead of `${TMDB_IMG}/w92${poster_path}` — so every thumbnail 404'd. Fixed in both places.

### Owners can remove titles from a shared list (#214)

Queue's shared-list section had no way to remove a title short of leaving the whole list. Owners now get a remove control (two-tap arm/confirm, matching the pattern used elsewhere) in every view — grid, list, compact, and the detail panel. This is UI-only gating: the server can't see inside an encrypted blob to tell a removal from any other write, so real enforcement would need the blob itself to be readable server-side, which would defeat the point of encrypting it.

### Invite links survive the "set up sync first" detour (#215)

A logged-out visitor opening an invite link got sent to Settings to turn on sync, which lost the invite token and DEK entirely — neither survives that trip since the fragment never reaches the server to begin with. The invite is now stashed in sessionStorage before the redirect and picked back up once sync finishes, so accepting the invite continues automatically instead of leaving the visitor to find the original link again.

## [0.9.7] — 2026-08-20

### Renaming or deleting a list no longer leaves a phantom behind (#207)

Both actions wrote the color change to localStorage, then refreshed component state by re-spreading the *already-stale* in-memory copy instead of re-reading it — so the old name lingered as an empty phantom list until a reload forced a fresh read. Fixed to read back from `getQueueColors()` after the write, same as everywhere else in the file already does.

### Promoting a list to shared keeps its color (#209)

Promotion deletes the personal color entry (needed so the old name doesn't linger the same way #207 did), but never carried the color to the shared side — the new shared list always got a fresh color hashed from its id. Now captured before deletion and seeded into the shared list's color instead.

### Shared-list links say "lists", not "collections" (#208)

The Collections → Lists rename (v0.9.4) skipped API routes and internal types on purpose — nobody sees those. It should have caught invite links, which people actually paste and send to each other: `/collections/join/[token]` is now `/lists/join/[token]`, and `/collections/[id]` is `/lists/[id]`. Old links still work — both are 301 redirects, not deletions, so anything already shared keeps resolving.

## [0.9.6] — 2026-08-20

### Shared lists get grid/list view parity with the personal queue

A shared list's section in Queue always rendered as its own compact-card style, regardless of whether the personal queue was in Grid or List mode — a visibly different UI bolted onto the side of the real one. Grid mode now renders shared items as poster cards and List mode as rows, mirroring `QueueGridView`/`QueueListView`'s markup directly (duplicated rather than reused: those components key busy-state, selection, and flip animation off `WatchlistItem`'s numeric local `id`, and a `CollectionItem`'s identity is `tmdb_id`+`media_type` — retrofitting a second identity scheme into them was the riskier path). Clicking a shared item now opens the same detail panel personal items use, given a synthetic negative id (never persisted) so the panel's internal id-keyed state can't collide with real queue items. Season-level toggling and select-mode still aren't offered for shared items — neither is wired up yet. Lanes/Gantt view, which has no shared-list analog, keeps the original compact-card fallback.

### Shared lists reachable from the filter picker (#205)

Shared lists lived only in a collapsed section below the *entire* personal queue — reaching one meant scrolling past everything you own first, with no way to say "just show me this shared list" the way you already could for a personal one. The filter picker's List section now lists shared lists as peers of personal ones (`shared:<id>` form, the same convention the detail panel and bulk-assign pickers already use). Picking one fills the main view — the same slot the personal queue occupies — with its own title-count/remaining-time summary, instead of appearing as a section you have to visit separately. The below-queue browse section is unchanged for the "All" state and now quietly excludes whichever list is already filling the main view, so it doesn't show up twice on screen.

Three non-obvious pieces this needed: the stale-filter-clearing effect only ever validated a filter against personal collection names, so a `shared:` filter would have been wiped the instant it was set — it now skips shared filters entirely rather than trying to validate them against a list that loads asynchronously after mount. Select mode has no shared-list analog (bulk actions operate on personal `WatchlistItem`s by local id), so it force-exits and the Select button hides under a shared filter. And switching between two different shared filters reuses the same component instance unless keyed, which would otherwise keep silently serving the previous list's already-loaded items — wrapped in `{#key}` to force a remount per collection id.

### "+ Add to Queue" gets a direct-to-list caret

Adding a title to a specific list meant adding it untagged first, then opening the detail panel or bulk-select just to assign it — an extra round trip for something the list-assignment picker already made a one-step action everywhere else. A small caret next to "+ Add to Queue" opens a popover — Queue, then personal Lists, then Shared — so a search result can land directly in a list without the detour, while the single-tap default stays exactly as fast as it was. Landing an item in a shared list from here does the local add, then immediately hands it to the same shared-collection push `promoteCollection` and the Queue picker use, so a failure partway through leaves the title sitting in the personal queue rather than losing it.

The split button and its popover are their own component (`AddToListButton.svelte`, self-contained — owns its open/closed state and document-click dismissal) so the same interaction could be dropped into the Import panel's three flows too, not just single-item search adds, without quadruplicating the markup.

### Import panel: instructions paired with the input that handles them

The Letterboxd and IMDb instructions lived in their own section, separated by a divider from a generic "Upload CSV" section below that actually handled both — reading how to export and finding the matching input meant scrolling past unrelated content. File upload now sits directly under the Letterboxd instructions and link-paste directly under IMDb's, each with its own "Found N titles" readout and its own Add button (two buttons where there used to be one shared button, deliberately — each import source is a self-contained flow now, not two entry points feeding one shared result). All three import flows (Letterboxd, IMDb, paste-a-list) get the same "Add To" caret as search results, including bulk pushes to a shared list: every newly-added row from an import is collected and pushed to the shared collection in one call at the end, not one round trip per title. The heading changed from "Import from Letterboxd, IMDb, or a backup" to **"Import from list or Queuest Backup"**, and the paste-a-list copy now says plainly that Markdown/Obsidian syntax (bullets, numbers, checkboxes, wiki-links) is stripped automatically — the parser already did this, the copy just never said so.

## [0.9.5] — 2026-08-20

### Nav-switching hint moved to the Add page

The one-time "Alt+←→ / swipe to switch tabs" nudge showed on the Queue page once it had items — but by then, the user had already navigated there by tapping the nav link once, with no idea the gesture existed. Moved to the Add page, triggered right after the first successful add: the moment right before someone would naturally want to go check their Queue, which is exactly when telling them they can swipe there actually lands.

### README brought current

Hadn't caught up with anything from #145 onward — the entire collaborative Lists feature (shared lists, per-member wrapped keys, invite links, QR codes, activity badges, key rotation on member removal) was undocumented, "Collections" was renamed to "Lists" nowhere in the doc, and the "Encrypted share links" feature description was for the old filtered-multi-provider `/share` page that no longer exists. Rewrote the relevant sections: a new "Watch something together" step in How It Works, corrected Features bullets (Shared lists, Read-only links, bulk-assign, list colors throughout), a Known Limitations note that shared lists need accounts on both sides, and the Crypto stack row now mentions RSA-OAEP alongside AES-GCM/PBKDF2. Screenshots weren't regenerated — `docs/screenshots/landing-hero.png` still shows the old "Collections" copy.

### Logo click reaches the landing page again (#196)

The landing page redirected to `/app` whenever a `sq:welcomed` flag was set — correct for a typed URL or bookmark, but the logo link shares that same `/` target and inherited the redirect, so clicking it just bounced straight back out. Fixed with SvelteKit's `afterNavigate`, which reports *how* a navigation happened: `'enter'` is a genuine cold load, an in-app link click is `'link'`. Only a cold load redirects now. The redirect condition itself moved into a small tested function (`lib/landing.ts`) — the bug was exactly the kind that's easy to reintroduce silently in a `.svelte` lifecycle hook, and this repo has no component-testing harness to catch that at the markup layer otherwise.

The old `?preview` escape hatch is renamed **`?landing`** — clearer about what it does now that it has a real purpose again (previewing the page while welcomed) rather than being the only way in at all.

### Landing-page CTAs adapt to returning visitors

Now that the landing page is reachable again, a welcomed visitor saw "Start your queue" / "Get started" everywhere — onboarding language aimed at someone with no queue yet. All three CTAs (hero, bottom section, footer) now swap to **"Back to Queue"**, linking straight to `/app`, when the same welcomed flag is set.

### Two more onboarding nudges

- **Group into a list** — once someone has a handful of titles queued and hasn't made a list yet, a one-time tip on the Queue page points at Select-to-assign or the Lists page. Deliberately not shown alongside the nav-switching hint above — two unrelated tips stacked on the same moment defeats the point of either.
- **Read-only vs. Share** — the first time someone has a personal list with sync on, a tip on the Lists page spells out the distinction the two adjacently-labeled buttons don't make obvious on their own: *"Read-only sends the list as-is — Share lets others collaborate on it with you."* Only shown with sync on, since Share isn't an available option without it.

Both follow the same one-time, auto-dismissing, localStorage-gated pattern as the existing nav-switching hint, and their dismiss keys are registered in `app-state.ts`'s synced/local key partition (now 17 keys, guarded by an existing test that scans the source tree for any `sq:` key not accounted for).

### QR code for read-only links

The **QR code** option that invite links already had — generated on demand, same toggle-to-show/hide button — is now available on read-only links too, right next to Copy. Same underlying `toQrSvg`, same "only load the encoder if someone actually asks for a code" behavior.

### Read-only link for your whole queue

Sharing without an account required a list first — real friction for the most natural first share, "check out my queue," which happens before anyone's bothered organizing anything. A new **"Or share your whole queue as a read-only link"** action on the Lists page generates one unfiltered snapshot of everything, same mechanism (Copy, QR code, 30-day expiry) as the per-list links, titled with the account's own queue name since no single list is selected. Deliberately no filter UI — the old standalone `/share` page's status/type/provider filters are gone on purpose; one unfiltered snapshot is a much smaller surface than that page was.

Moved below the list rows, right before the divider into Shared Lists, and styled as a distinct dashed-border box rather than a thin underlined text link — both to stop it competing with Create for first attention and to put real distance between it and the nearest list row's own tap targets on mobile.

### List rows breathe: two lines instead of one

Each list's name, count, color swatch, and four action buttons (Share, Read-only link, Rename, Delete) were packed into a single horizontal line — the reason names were truncating to "Trilogy …" in a 375px-wide row, and exactly the kind of cramped adjacent-button spacing that causes mis-taps on mobile. Split into two lines within the same card: color + full name + count on top, actions on their own row below with `flex-wrap` so they drop to a third line rather than overflow on narrow screens. The color control itself moved from a plain decorative dot into the actual color-picker swatch — one interactive control living with the name, instead of a redundant static dot up top and a separate bigger clickable swatch buried in the actions row.

Shared Lists got the same two-line treatment: name (+ activity badge) with the ownership label ("You own this" / "Member") right-justified on the same line, actions on their own row below.

### Color and rename for shared lists

Shared lists previously had no color at all, and no way to change the name an owner picked at creation. Both now work the same way personal lists do:

- **Color** — auto-assigned per list on first view (same hashing scheme as personal lists) and changeable from the same swatch-on-the-name-line control. Deliberately its own local, per-device storage bucket, not the personal-list color map keyed by name — reusing that one keyed by a shared list's `id` briefly leaked ids in as phantom empty personal lists (the *first* version of this shipped that bug; fixed before it left this branch). Not synced across devices yet, and not visible to other collaborators — it's your own view, like the personal-list palette used to be before sync existed for it.
- **Rename** — owner-only, enforced server-side (`PATCH /api/collections/[id]`) since the name is plaintext every member and an invite's unauthenticated preview can see, not a personal preference. Same inline edit-in-place UX as personal lists.

## [0.9.4] — 2026-08-20

### Bulk assign to a collection (#113)

Selection mode for the queue: a **Select** toggle in Grid and List views turns each card/row into a checkbox, and a bulk action bar appears with Assign to collection, Clear collection, Mark watched/unwatched, and Remove (with the same confirm-before-destructive pattern as other delete actions in the app). Filing fifty titles into a collection one at a time was real friction — this is that gone. Not wired into the Gantt/timeline view, which doesn't have an obvious multi-select affordance; switching to it exits selection mode.

### QR code for invite links (#147)

Collection invite links in Settings now have a **QR code** option alongside Copy — generated entirely client-side from the same URL, DEK-in-fragment included, so scanning lands on the identical confirm-before-joining screen as the copied link. Useful for the "we're both here right now" case. First runtime dependency the app has ever taken on (`qrcode`, MIT, zero transitive deps of its own).

### "What's new" activity badges on shared collections (#148)

Reopening Settings now shows a small **"N new"** badge on any shared collection with activity since you last opened it — titles added or watch marks flipped by other members. Opening the collection shows the same signal per-item, then clears the badge for next time. Purely client-side: a per-account, per-device "last viewed" watermark compared against timestamps the sync engine already carries, no server changes.

### Read-only links replace the standalone Share page

The old **`/share`** page — a full nav-level route with its own filter UI (status, type, per-collection, per-provider) — was easy to mistake for the new collaborative Collections "Share" action, and disproportionately large for what it does: mint a disposable, no-account-needed snapshot link. It's now a **"Read-only link"** action on each personal list, right next to "Share": one click, no filters (the list is the filter), with copy text explicit about the difference — *"no account needed... their view won't update... for an ongoing, two-way list instead, use Share."* The recipient-facing `/share/[token]` page, the underlying `/api/share` endpoint, and the encrypted-snapshot mechanism are all unchanged — only the creation surface moved.

### Collections move out of Settings, and become Lists

Decided mid-sprint, after the above landed and it became clear Settings had quietly grown into two different things: account/app preferences, and the app's most interactive surface (create/rename/color/share/invite/QR/remove-member, two live decrypt-and-diff badges) buried three sections down. Personal collections and Shared Collections both move to a new **`/lists`** route, with its own **Lists** nav item — same interactive footing as Queue, not a Settings subsection. Also renamed **Collections → Lists** everywhere it's user-visible (headings, buttons, tooltips, the detail panel's list picker, the Gantt grouping toggle, the landing page card) to stop it colliding with the "Share" language Collections itself uses. This is presentation-only — `collection` stays the name for the underlying data model, API routes, and types (`CollectionItem`, `/api/collections/*`, the D1 schema); renaming those would touch the crypto/sync layer for no user-facing benefit. Nav is now Budget · Add · Queue · Lists · Settings.

### "My Queue" name moves into Export Watchlist

Its only remaining real use was the exported backup file's embedded queue name — the other use, naming a multi-list share bundle, went away when read-only links became single-list-scoped above, and nothing else in the app ever displayed it. Rather than keep a whole Settings section open for one field with a now-inaccurate description ("appears when you share your list with others" — it doesn't, sharing is per-list now), the name field moved into Export Watchlist, editable right before Download. That section's copy also now says plainly that shared lists aren't included in the export — they live only in the cloud, via sync, and never touch local IndexedDB.

## [0.9.3] — 2026-08-20

### Shared collections are viewable and usable (#145)

v0.9.2 let a collection be promoted to shared, but nothing could see what was in it afterward — Settings said "Members coming soon in queue view," and promoting a collection meant its titles vanished from the only place that rendered them. This closes that gap:

- **New `/collections/[id]` view.** Poster, title, runtime, who added it, and a per-account "Mark watched" toggle with small avatar badges showing who's watched it — reading and writing the same `watch` map the collection blob already stores.
- **`Open` on every shared collection in Settings** links straight there.
- **The Info panel now actually lists members**, with email and role. It previously rendered a remove-confirmation dialog with no way to trigger it — `removingMember` was set nowhere in the component, so member removal was unreachable dead code since v0.9.0. Owners can now remove a member from the list directly, which drives the existing key-rotation flow.

### Fixed

- Watching-status round-trips correctly through the version-precondition PUT/409 cycle (`toggleCollectionWatched`), touching only the toggling account's own entry in the per-member watch map — verified in dev that marking watched, then unwatched, doesn't disturb another member's mark.

## [0.9.2] — 2026-08-20

### Shared collections start by promoting a personal one (#145)

v0.9.0 shipped shared collections with their own "New shared collection…" form, which left Settings with two unrelated sections both called Collections — the naming collision #145 flagged and asked to resolve. Promotion is now the only way a shared collection comes into existence:

- **`Share` on any personal collection** promotes it. A confirmation names the collection, counts the titles, and says plainly what the move costs: the titles leave this queue, live online from then on, and are **gone for good if you lose both your passphrase and your recovery code**. Shared collections are server-held and reachable only through this account's keys, so that is worth saying out loud rather than burying.
- **The titles genuinely move.** They are seeded into the collection blob and then tombstoned locally, so the shared copy is the single source of truth and each member's progress lives in the per-account `watch` map instead of a personal `watched_at`. A watched title carries across as the promoter's own watch mark, and every item records who added it.
- **The blob is written before anything is deleted.** A failure at any step — network, auth, a rejected push — leaves the personal collection exactly as it was; the tests cover that path specifically.
- **The standalone create form is gone**, and the promoted name no longer lingers in the personal list: an empty collection exists only as a palette entry, so promotion clears that too. Without it the same name showed in both sections, which is the duplication this change exists to end.

### Fixed

- **Invite-link errors surface next to the invite.** They were being written into the create form's error state, so a failed invite rendered its message in a different section of the page — and became invisible entirely once that form was removed.

## [0.9.1] — 2026-08-20

### Fixed

- **`npm run lint` is green again on main.** The v0.9.0 Settings markup (#197) was assembled with scripted edits whose output did not match Prettier, and the PR was merged over the resulting red CI check by mistake. Formatting only — no behavior change.

## [0.9.0] — 2026-08-20

### Shared Collections: complete Settings UI (#189)

The full settings management for end-to-end encrypted collaborative collections:
- **Create collections:** New form in Settings, server generates collection ID
- **Generate invite links:** Secure design with DEK in URL fragment, never in request body
- **Invite members:** Single-use tokens with preview (unauthenticated), expiry, and revocation
- **List members:** Shows role (owner/member) and public keys (required for key rotation)
- **Remove members:** Atomic rotation on removal — new DEK generation, blob re-encryption, per-member key wrapping, invite revocation in one batch
- **Role-based access:** Reads ungated (read-only fallback), creates gated on entitlement

All operations backed by server-side authorization (membership-based, indistinguishable 404 for non-members), collection blob versioning with jittered exponential backoff on conflicts, and per-account watch merge to prevent one member's mark from clobbering another's.

Verified end-to-end: create → invite → join → remove/rotate flow works locally. All 488 tests passing.
## [0.8.5] — 2026-08-20

### Corrected inaccurate privacy claims

Encrypted sync (#79) shipped in v0.8.0, but the landing page and README still described a product with no accounts and no server. Four places said so outright and were plainly wrong for anyone who had turned sync on:

- The landing page's "Private by design" card claimed *"No account, no login… Nothing personal ever touches our servers."*
- The README's Data & Privacy section led with *"No user accounts"* and *"never leaves your device unless you export it."*
- The README's "Your data, your device" step said *"no account, no server, no tracking."*
- The Stack table described storage as *"IndexedDB (client-side, no server DB)"*.

All four now describe what actually happens: no account is required and the app works fully signed-out, but sync is an opt-in account whose data is encrypted client-side before it is sent, leaving the server holding ciphertext it cannot read. That property is a stronger claim than the one it replaces, and it has the advantage of being true. (#192)

### Landing page and README refresh

- **The landing page now mentions sync and Collections at all** — both shipped features were entirely absent, and sync in particular is the app's clearest differentiator. Two new feature cards ("Group it into Collections", "Sync, without us reading it"), and the hero's trust line gains *End-to-end encrypted*. Collaborative Collections (#145) is deliberately not advertised — it hasn't shipped. (#192)
- **README Features restructured** from a flat 19-item list into five groups, so the things that distinguish this app lead instead of sitting level with dark mode. Adds end-to-end encrypted sync, recovery codes, Collections, Gantt group-by-collection, and IMDb links. (#192)

### Landing page maintenance

Scoped down from the original #131 after establishing that `.design-sync/design-reference.md` was one-time scaffolding rather than a governing spec — the current visual style is the approved one, so the "drift from the reference" findings were dropped and only genuine maintenance issues were fixed. All changes below are visually identical except where noted.

- **The product mock is data-driven.** Its three tabs hand-wrote their own near-identical lanes, rows, and cards — two list rows and two cards were near-copies *within the mock itself*, and had already drifted from each other. All three tabs now render from two shared arrays, so List and Grid can't disagree about the same title. (Using the real `QueueGridView`/`QueueListView`/`QueueGanttView` components was considered and rejected: they need real `WatchlistItem`s, live handlers, and TMDB image loads, none of which belong on a marketing page.) (#131)
- **The mock no longer hardcodes the monthly budget.** `40h / mo` appeared twice in the landing markup and again as a literal default in two route files. New shared `DEFAULT_BUDGET_HOURS` constant, so the marketing copy can't silently disagree with the app. (#131)
- **`.mock-float` no longer warns on every build** — it was applied through a ternary the compiler couldn't see statically, so Svelte reported it as an unused selector. Now a `class:` directive. (#131)
- **The two file inputs in the import panel share one class string** instead of a 274-character string copied verbatim in two places. (#131)
- **The Budget page's number inputs match the ones in the queue's budget callout** — the two were near-copies differing in three utilities, giving the same control two looks. The queue page's geometry wins (`w-14`, `px-2 py-1.5`, `bg-white`); the Budget page keeps its neutral resting ring, since the orange ring belongs to the callout's theming rather than to the control. This one is a deliberate visual change. (#131)

### UI cleanup

- **Removed the redundant "About Queuest" button from Settings** — clicking the logo already takes you to the landing page, making the About button unnecessary. GitHub link and feedback button remain.

### Bug fixes

- **The landing page returned 500 in local development.** `adapter-cloudflare` installs a throwing getter on every `platform.env` key for prerenderable routes, and `/` is prerendered — so *reading* `SHARE_KV` threw rather than returning undefined. The existing guard covered the build's static-generation pass (`building`) but not `vite dev`, where `building` is false and the same getters are installed. Production was unaffected, which is why it went unnoticed. Found while trying to view the landing page work above.

---

## [0.8.4] — 2026-08-20

### Features

- **Gantt lanes can group by collection, not just provider** — a new "Group lanes by" control in the queue dock (Timeline view) switches the Gantt view's axis between provider (the default — what the budget feature is built around) and collection. Collection lanes take their color from the user's chosen collection color rather than a provider brand hue, via a new `hexToHue()` conversion, and render a color swatch dot in place of a provider logo in the lane header. An "Uncategorized" terminal lane, pinned last, mirrors the existing "Not Streaming" lane in provider mode. Closes out the `#59` Collections epic. (#112)

### UI cleanup

- **Removed the redundant per-card Collection chip from Grid and List** — every card already carries a colored left-border strip indicating its collection; the colored text chip next to the media-type icon said the same thing a second time, crowding the row. The border stays as the sole per-card indicator. (#185)

---

## [0.8.3] — 2026-08-20

### Bug fixes

- **GitHub repo rename cleanup** — the feedback button's `REPO` constant and the Settings → About link still pointed at the old `zenfinity/streamq` slug after the repo was renamed to `queuest`; a fresh fine-grained PAT scoped to the new repo could fail against the stale path. Updated both, plus two stale issue links in the README. `src/lib/db.ts`'s `DB_NAME` (the client-side IndexedDB database name already live in every user's browser) was deliberately left alone. (#39)
- **Inline queue dock (lg+) overflowed the nav bar** — the dock's outer wrapper carried a `pt-2` meant for its floating (mobile) placement, but was applied to the inline nav placement too, on top of a parent that already vertically centers it (`self-center`). Pushed the dock to 49px tall inside a fixed 40px nav. Only apply the padding in the floating case. (#183)

### UI cleanup

- **Removed the redundant Collection chip in the detail panel** — the colored chip duplicated what the dropdown right next to it already showed. Dropdown alone remains. (#182)
- **Filtering the queue to one collection now names it** — the summary line above the queue now reads e.g. "Weekend Watch · 2 titles · ~2h 40m remaining" instead of just the count, matching the level of detail already shown per-section when grouping by collection. (#182)

---

## [0.8.2] — 2026-08-19

### Bug fixes

- **Duplicate service chips on Apple TV+ titles** (e.g. Ted Lasso showing both Amazon Prime Video and Apple TV) — JustWatch/TMDB sometimes lists Apple TV+ native content under a plain, non-"Channel"-suffixed "Amazon Prime Video" entry that the existing bundle-name filter can't catch by name alone. `augmentProviders()` now strips it (and its tier variants, e.g. "with Ads") using the same network-id disambiguation already used for the Disney+/Hulu pair. Also fixed a bug in the same function where the final fallback branch used the raw, unfiltered provider list instead of the one with bundle-name filtering already applied. (#179)

### Features

- **IMDb link on the detail panel** — a title's TMDB `external_ids` (fetched alongside the existing per-title request, no extra API call) now surfaces a "View on IMDb ↗" link. Cast/crew person-level linking is a larger follow-up (new endpoint, lazy resolution, caching) tracked separately. (#142)

### Testing & tooling

- **Vitest now supports component and rune-store tests** — added `jsdom`, the Svelte plugin (via the shared Vite config), and `@vitest/coverage-v8`; widened `include` to pick up `.svelte.test.ts`; added a `test:coverage` script. `.svelte` files can now actually be imported and mounted in a test for the first time. (#128)
- **Test-quality pass** across the suite: fixed a test whose name claimed prototype-pollution safety but never exercised it (added real `__proto__`/`constructor`/`prototype`-key tests to both `share-schema.test.ts` and `app-state.test.ts`); fixed two `toggleSeasonProgress` tests that asserted "and reloads" without checking anything reloaded; replaced a couple of wall-clock-dependent, loosely-`toContain`-asserted date tests in `progress.test.ts` with `vi.setSystemTime` and exact string matches; added missing edge-case coverage (movie theatrical/streaming-estimate branches, the `cancelCandidates` malformed-dismissed-date fail-open path, `patchProviders` persistence, truncated-buffer rejection in `crypto.ts`, share-schema clamping/validation edge cases); deduplicated three copy-pasted `makeItem` test fixtures into `src/lib/test-fixtures.ts`. (#129)

### Docs

- **README** — added Import, Collections (renamed from "Named queues" to match current terminology), the queue dock, cancellation alerts, and guided onboarding to the Features list; corrected the stale "importing watchlists is planned" line (import shipped in v0.5.2). **CHANGELOG** — backfilled the missing 0.4.2 entry; corrected the v0.5.3 entry's claim that the extracted `*-actions.ts` modules were wired in and tested at that point (they weren't — #92/#94 did that separately). Removed the stale `docs/screenshots/README.md` placeholder now that the real screenshots have long since been added. (#132)

---

## [0.8.1] — 2026-08-19

### Bug fixes

- **Sync sign-up failed on first attempt** — production D1 never had the `0001_sync_schema.sql`/`0002_recovery_auth.sql` migrations applied, so the `users` table (and everything else sync needs) didn't exist server-side. Applied both migrations to production. Also hardened `signUp()`: if account creation succeeds but the follow-up recovery-code request fails, the error now says so explicitly and points at signing in, instead of a generic message that invited a retry into a confusing 409 against the account that was just created. (#175)
- **`Alt+←/→` tab-nav shortcut didn't work on the Add tab** — the search input there had `autofocus`, and the shortcut deliberately skips firing while focus is in a text field (so it doesn't fight the OS/Firefox's own Option+Arrow word-jump). Removing `autofocus` was enough — Queue and Share never had this problem because neither auto-focuses a field. (#174)

### Collections UX

- **"Change…" in the detail panel replaced with a dropdown** — select an existing collection, "None", or "Manage collections…" (jumps to Settings). The old free-text "type a new name" flow was also the last place in the app that could create a new collection, and separately had a bug where clicking Change… would just close the whole panel; both are gone with this rework rather than debugged, since the dropdown has no open/close picker state left to interact badly with the panel's outside-click handling. (#176)
- **Collections can now be created from Settings** — a "+ New collection" field creates an empty collection (0 items) that immediately shows up in the detail panel dropdown, restoring the creation path removed above. Collections aren't a stored entity of their own; an empty one exists via a color-palette entry until an item is tagged with it. The Collections section also has a stable anchor (`/settings#collections`) so the dropdown's "Manage collections…" lands in the right place. (#177)

---

## [0.8.0] — 2026-08-13

### Sync epic — key custody, recovery, and settings UI (#79 milestone complete)

- **Key custody and recovery** — a printed high-entropy recovery code (120 bits, Crockford base32, grouped for readability) stands in for a forgotten passphrase. It's a second wrapped copy of the same DEK (`wrapped_dek`, `method='recovery'`), generated and shown once immediately after signup, before the DEK is ever imported as a non-extractable CryptoKey. New `recovery_auth` table (migration `0002`, additive only — passphrase signin is untouched) plus four routes: `POST /api/auth/recovery-code` (store it), `POST /api/auth/recover` (the actual recovery signin — a fully independent credential check, same constant-time-compare/dummy-hash pattern as normal signin), `PUT /api/auth/passphrase` (required to finish recovery — the old passphrase no longer works once a code has been used), and `DELETE /api/account` (removes the sync blob, both wrapped-DEK rows, the recovery credential, and the user row; never touches local IndexedDB). (#102)
- **Sync settings UI** — a new Sync section in Settings, next to Export Watchlist: enable/sign-in/recover/sign-out flows, the mandatory "save your recovery code" screen, a status indicator (synced/syncing/offline/error) with last-synced time and a manual "Sync now", and account deletion in the Danger Zone using the same arm/confirm pattern as "Reset everything." Ships labeled "Free during beta" from day one. This is the point sync goes from built-but-inert to actually usable — #100/#101 (server API and client engine) had no UI to enable them until now. (#103)

---

## [0.7.2] — 2026-08-13

### Accessibility

- **Cards and rows no longer nest interactive elements inside `role="button"`** — the Grid/List queue-item wrappers were `role="button"` divs containing four more real `<button>`s, which meant a screen reader announced the whole card as one button and swallowed the title, runtime, providers, and release chip inside it. Each card/row already has a real focusable trigger (the poster/title button) doing the same "open detail" action, so the wrapper just needed its role/tabindex/aria-label/keydown handling removed. (#130)
- **Keyboard-closable overlays** — new `use:trapFocus` action (`src/lib/focus-trap.ts`) provides Escape-to-close, a Tab focus trap, and focus return to whatever triggered the overlay. Wired into the detail panel, its poster lightbox, and the Settings feedback modal — the only three overlay components left after #119's earlier DetailPanel consolidation. (#130)
- **Toggles no longer convey state by color alone** — `aria-pressed` on subscribed-service and Share filter pills, `role="switch" aria-checked` on the Watched toggle, `aria-expanded`/`aria-controls` on the filter popover button. (#130)
- **17 unlabeled form controls** now have `aria-label` — Settings' queue name/rename/color/passphrase/feedback fields, the import panel's restore/CSV/URL/paste-list fields, and the Budget hrs/weeks number inputs, which previously had no placeholder either. (#130)
- **A real `h1` on every route** — added as visually-hidden (`sr-only`) so there's no visual change; most routes previously started at `h2`, and `/app` had no heading at all. (#130)
- **Gantt bars now show a focus ring** — `focus:outline-none` had no replacement; keyboard users tabbing through the timeline saw nothing. (#130)

### Bug fixes

- **Collection "Change…" did nothing** — the detail panel's per-item reset effect tracked `item.id`, but Svelte reruns an effect whenever a *prop* it reads is reassigned, including to a new object with an unchanged id — exactly what happens after every successful collection change. Fixed by tracking the last-seen id explicitly. Also hardened all three collection-change call sites with try/finally, so a failed request can no longer leave every collection button in the panel permanently disabled. (#171)
- **Anchor-scroll to `#suggest` didn't work** — `/budget` is `ssr = false`, so the section didn't exist in the DOM yet when the browser's native fragment-scroll fired at initial load. New reusable `scrollToHashTarget()` (`src/lib/scroll-to-hash.ts`) is called once the section's data has actually loaded. (#161)

### Feature polish

- **Budget-aware framing for Suggest** — each ranked provider now shows "≈N months of your budget" alongside the existing runtime total. (#160)
- **`Alt+←/→` keyboard shortcut** — the desktop equivalent of #162's swipe navigation, same order and boundary behavior, sharing one `stepTab()` helper with the swipe handler. (#168)
- **One-time onboarding hint** pointing at swipe/keyboard tab navigation, shown once the queue actually has something in it; text adapts to touch vs. desktop and persists its own dismissal. (#169)
- **Collection group headers show a remaining-time total** — e.g. "Sci-Fi 3 · 4h 12m" — next to the existing item count, in both Grid and List. (#170)

---

## [0.7.1] — 2026-08-12

### UI polish

- **Swipe navigation** — a horizontal swipe on the page body now moves between Budget/Add/Queue/Share, in nav order. Guarded against false positives (minimum travel distance, vertical-drag rejection, a time limit, and explicit ignores for the detail panel's horizontally-scrolling cast list and the floating filter dock) and inert on `/settings`, `/search`, and the landing page. The existing folder-tab curve now animates (`transition: d`) between tabs on every navigation, click or swipe, to sell "the tab is moving." (#162)
- **Favicon Q centered** — was positioned by text baseline (`y='60'` in a 100-height viewBox), which sat visibly low in the browser tab; now uses `dominant-baseline='central'`. (#166)

---

## [0.7] — 2026-08-12

### Sync epic — server & client (#100, #101)

- **Encrypted blob API** (`GET`/`PUT /api/sync/blob`), following `api/share`'s opaque-bytes precedent but adding what a share link doesn't need: ownership, an update path, and concurrency control. A single `INSERT ... ON CONFLICT DO UPDATE ... WHERE version = ? RETURNING version` does the whole compare-and-swap in one round trip — a version mismatch returns no row, which is the 409 signal for the client to re-fetch, re-merge, and retry. 2 MB cap, per-user KV-backed rate limiting, and an entitlement seam on `PUT` only (`GET` always stays open — a lapsed subscription must never look indistinguishable from data loss).
- **Client sync engine** (`src/lib/sync.ts`) — the DEK is held as a non-extractable `CryptoKey` (structured-cloned into IndexedDB, raw bytes never touch JS after import). Merge is keyed by `[tmdb_id, media_type]`, field-group rather than whole-item last-write-wins: whichever side has the newer `updated_at` wins every field except `watched_seasons`, which unions — so device A marking something watched and device B updating its own copy of the same title don't clobber each other. Push/pull cycle re-GETs, re-merges, and re-PUTs on a 409, bounded to 5 attempts; clock skew is corrected from the PUT response's `Date` header. Triggers (app load, `visibilitychange`, debounced-after-mutation) are wired but inert until a passphrase-derived DEK actually exists — there's no user-facing toggle yet (that's the still-open Sync settings UI issue).

### UI

- **Clear (×) button** on the `/add` search box and the IMDb-export-link field in the import panel; Chrome's native `type="search"` cancel button is suppressed so the two don't visually stack. (#163)

---

## [0.6.1] — 2026-08-12

### Sync epic — client track (#97, #99, #98)

- **Soft-delete tombstones** — `removeItem` now writes a `deleted_at` timestamp instead of hard-deleting, so deletions can propagate through sync instead of being silently undone by a device that hasn't seen them yet. `getAll()` filters tombstones automatically; `getAllIncludingDeleted()` and a 90-day `gcTombstones()` horizon were added for the sync engine. Found and fixed a real bug along the way: Settings' collection rename/delete flows did `getAll()` → mutate → `replaceAll()`, which — now that `getAll()` excludes tombstones — would have silently wiped them on every rename.
- **Canonical app-state snapshot module** (`src/lib/app-state.ts`) — collapses the "full app state" payload shape, previously defined separately for export and restore, into one module owning both. `SYNCED_KEYS`/`LOCAL_KEYS` make the sync-vs-device-local `localStorage` key partition explicit and tested (a new test greps the whole source tree for `sq:` literals and fails if one exists in neither set). Payload version bumped to 2 with an actual version check.
- **Auth: email + passphrase-derived session** — one passphrase splits into an `authKey` (sent to the server, which stores only a hash) and a DEK-wrapping key, reusing the app's existing PBKDF2+AES-GCM primitives; the server never holds anything that can decrypt user data. New `/api/auth/{signup,signin,signout}` routes and KV-backed sessions.

### Navigation

- **Folder-tab nav restyle** — the top nav's active-tab indicator is now a smooth, continuous curve rising into a short "hill" under the active tab (rather than a straight underline that got erased/faked behind a filled box), with the tab's own background merging into the page canvas below it. Went through three follow-up polish passes: air above the peak, tighter hug to the tab text, wider tab padding, and a rounder bezel. (#143)

---

## [0.6] — 2026-08-12

### Sync epic groundwork (#93, #95)

- **IndexedDB v3** — a real `oldVersion`-based upgrade ladder, `updated_at` stamped on user-driven mutations (deliberately *not* the background provider-refresh path, which would otherwise let the most-recently-refreshed device win every future conflict), and a new `meta` store.
- **D1 binding + sync schema** — `wrangler.toml` D1 binding and `migrations/0001_sync_schema.sql` (`users`, `sync_blobs` with an optimistic-concurrency `version` column, `wrapped_dek`). Infrastructure only at this point — nothing reads or writes D1 yet.

### Collections (#110, #111)

- **Filter by collection** — a new Collection section in the queue dock's filter popover: All / each collection with its color dot / Uncategorized.
- **Group by collection** — Grid and List can show section headers (name, color, count) instead of a flat list, toggled from the same popover.

### Maintenance

- **Dependency vulnerabilities** — patch-bumped `@sveltejs/kit`, `svelte`, `vite`, `postcss` within existing semver ranges (13 → 9 known vulnerabilities). (#141)
- **Lint cleanup** — `svelte/no-navigation-without-resolve`, `svelte/prefer-svelte-reactivity`, and `@typescript-eslint/no-explicit-any` all driven to zero project-wide. (#137, #138, #139, #140)
- Found and fixed two real bugs along the way: `setSubscribedIds()` silently no-op'd on in-place `Set` mutations after the SvelteSet migration, and three pages (`/`, `/settings`, `/share`) had page-option exports sitting after `</script>` instead of inside `<script module>`, which Svelte silently renders as visible page text instead of applying.

---

## [0.5.5] — 2026-08-11

### Collections

- **Named collections for grouping queue items** — assign items to a collection from the detail panel, with autocomplete from existing names; collections get an auto-assigned or user-picked color shown as a chip on Grid and List cards. Settings gained a full lifecycle: rename, recolor, and delete (with an armed confirmation, matching the reset-everything pattern) a collection across every item that carries it. (#106, #107, #108, #109)

### Bug fixes

- **`db.ts` writes hung forever when the id didn't exist** — `setWatched`, `updateShowProgress`, and `patchProviders` all read `get.result` without checking it existed first; a missing id left the IndexedDB transaction promise unresolved rather than rejecting. All three now guard and reject. (#114)
- **Silent failures in export, reset, and add-all-to-queue** — export and reset both swallowed errors with no UI feedback; add-all-to-queue stopped at the first failed item instead of reporting all of them. Export/reset now surface an error message; add-all collects every failure and reports them together, `title: error` per line. Services-loading failures (subscribed-provider fetch) are now exposed via `getLoadError()` and shown on the Share page's provider filter. (#115)
- **API routes returning 500 instead of 400 on bad input** — the feedback route checked `.trim()` before confirming `title` was a string; four routes (`feedback`, `import-fetch`, `import-search`, `refresh-providers`) didn't guard against malformed JSON bodies throwing past their validation. All four now validate ordering correctly and catch JSON parse errors as 400s. `refresh-providers` also no longer overwrites good provider data with blanks when a single item's refresh fails — it omits that item instead of returning an empty record for it. (#116)
- **Corrupted localStorage silently broke state** — budget prefs, queue colors, and dismissed-cancellation dates all trusted `JSON.parse` output without checking its shape; a hand-edited or partially-written value could hand `NaN`, `undefined`, or the wrong type to code that assumed a valid one. New typed-read helpers (`readString`, `readNumber`, `readBoolean`, `readRecord`, `readArray`, `readDate` in `lib/storage.ts`) validate the parsed shape and fall back cleanly; budget prefs load all-or-nothing rather than mixing a valid and a corrupt field. (#117)
- **Import parser bugs** — `parseTextList` stripped the trailing year off titles that were entirely a year (e.g. "1917"), leaving nothing; `parseImdbCSV` silently treated every row as a movie when the `Title Type` column was missing rather than skipping detection. Both fixed, with 31 new parser tests covering the edge cases. Text-list parsing is now debounced (300ms) instead of reparsing on every keystroke, and both file and pasted-text imports are capped at 100 KB to prevent the UI from freezing on oversized input. (#118)

### Production readiness

- **Missing production assets** — added a favicon (SVG data-URI), `manifest.json` (PWA metadata), and `robots.txt`; `PUBLIC_ORIGIN` is now read for Open Graph tag construction. A custom `+error.svelte` replaces SvelteKit's default error page with one that matches the app's theme. `/settings` and `/share` are now `ssr = false` (client-only, matching their localStorage/IndexedDB dependence); `/` (landing) is now prerendered. `hooks.server.ts` adds a CSP fallback for routes the Cloudflare `_headers` file doesn't reach, and the CSP itself now includes `form-action` and allows `https://api.themoviedb.org`. (#125)

### Code quality

- **Silent `catch {}` blocks documented** — all 18 empty catch blocks (mostly best-effort localStorage/clipboard writes where failure is genuinely fine) now carry a one-line comment explaining why swallowing the error is safe, rather than reading as an oversight. (#136)
- **Lint and type-check cleanup** — the sprint's own new code (four API test files, `+error.svelte`, `settings-actions.ts`) initially shipped with `any`-typed mocks and a couple of type mismatches that failed `svelte-check` in CI; replaced with real `Request` objects and the actual `ReleaseInfo`/`CastMember`/`SeasonSummary` types, cutting `no-explicit-any` lint warnings from 87 to 29 project-wide.

### Testing

- **58 new tests**: 27 for the four hardened API routes, 31 for the import-parser edge cases (year-only titles, missing CSV columns). 198 tests total, all passing.

---

## [0.5.4] — 2026-07-25

### Documentation & licensing

- **README corrected**: license section said MIT — the repo is AGPL-3.0. Added the `license` field to `package.json`, fixed the `preview`/`.dev.vars` setup instructions (previously pointed at `.env.local`, which `wrangler pages dev` never reads), corrected the budget-is-configurable-in-Settings claim (it's at `/budget`) in both the README and the in-app copy, and updated stale repo-slug links. (#126)

### Infrastructure & repo hygiene

- **ESLint + Prettier + `lint`/`format` scripts**, wired to match the existing hand-formatted style (tabs, single quotes, no trailing commas, 100-char width). `tsconfig.json` gained `noUnusedLocals`/`noUnusedParameters`. `.gitignore` cleaned up; `.claude/launch.json`'s hardcoded path removed from tracking. (#124)
- **Deleted dead code**: the orphaned `/services` and `/import` routes (both superseded by earlier work), the fully-unwired `welcome.svelte.ts` module, the unrendered `backdrop_path` field, the always-null `current_season`/`current_episode` fields, and several smaller unused exports/params surfaced by the new strict TS flags. (#123)

### Bug fixes

- **Backup restore, reset, and view-whitelist defects**: restoring a backup could silently drop data on certain shapes, "Reset everything" left stale entries in a couple of lists, and a filter's allowed-view whitelist didn't match its actual options. (#96)

### Testing & maintainability

- **Wired the remaining actions modules** into their components — `settings`, `add`, `share-create`, `share-token`, and `import` now all follow the same dependency-injected, unit-tested pattern as `queue-actions.ts`, closing the gap left by v0.5.3's initial extraction pass. Along the way, fixed a real bug where CSV-import-from-URL was fetching and then discarding the response body, always returning an empty result. (#92, #94)
- **`app/+page.svelte` decomposed** from 1102 to 505 lines: extracted `QueueGanttView`, `QueueListView`, and `QueueGridView` into `$lib/components/`, each landed as its own commit. `resolvedHue` centralized into `$lib/colors.ts`. (#119, #120)
- **`tmdb.ts` test coverage** added (17 tests): Disney+/Hulu provider disambiguation, tier/bundle filtering, and movie/TV release-date branching via mocked `fetch` + `vi.setSystemTime`. `add/page-server.test.ts` no longer mocks the pure `augmentProviders`. (#127)
- **Duplicated helpers consolidated**: `hms()` (5 copies) and a provider-aggregation loop (4 copies, inconsistently keyed by name vs. id — now uniformly by `provider_id`) moved into `lib/progress.ts`; the budget-prefs triple-write, the `res.ok`-throw pattern, `ConstraintError`-as-success checks, and base64url encoding each consolidated into shared helpers. (#121)
- **API routes**: the same-origin guard and error-response shape were inconsistent across all six routes (a mix of thrown SvelteKit error pages, bare-string responses, and a success-shaped body on failure) — settled on one `{ error: string }` JSON contract everywhere, added the guard to the one route that lacked it, and replaced `refresh-providers`' silent truncation of over-limit batches with a rejection, matching `import-search`. (#122)

---

## [0.5.3] — 2026-07-22

### Security

- **Share payload validation** — runtime schema validators for all untrusted input (share links, `.queuest` backup files). Payloads are rebuilt field-by-field from an allowlist, clamping strings (title ≤500, overview ≤5000, paths validated), numbers (runtime ≤100k), and array lengths (items ≤500, seasons ≤100 per title). Prevents oversized payloads from breaking queue views or budget math, and closes off prototype-pollution vectors. (#70)

### Bug fixes & cleanup

- **CORS console spam eliminated** — removed the doomed `extractLogoHue()` call that tried to extract logo colors from TMDB's CDN (which never sends CORS headers). Lane colors now rely entirely on the existing `providerHue()` brand-hue table + hash fallback, which was already working as the extraction always failed. (#81)

### Onboarding & UX

- **Guided new-user flow** — "Get Started" from the landing page now routes through `/budget?onboarding=1` (with introductory copy and a curated list of major streaming services fetched from TMDB) → `/add?onboarding=1` (with a callout to the Import section for users who already have a watchlist elsewhere). Returning users navigating directly to `/budget` or `/add` see the normal UI without onboarding scaffolding. (#80)

### Testing & maintainability

- **Extracted testable business logic** — refactored 5 route/component files (`settings`, `add`, `ImportPanel`, `share`, `share/[token]`) to follow the `queue-actions.ts` pattern: plain, dependency-injected async functions in `$lib/*-actions.ts`. At the time of this release the new modules were not yet wired into their components and the test suite predated them — that wiring landed separately in #92 and #94.

---

## [0.5.2] — 2026-07-22

### Bug fixes

- **Card/List click opens detail panel**: root cause finally found — a global click-outside-closes-popups listener was resetting `detailItem` back to null on the very same click that opened it, for any click except directly on the poster image. Fixed with `stopPropagation`; List view rows are now fully clickable too (previously only the title text was wired up). (#64)
- **Subscribed filter** no longer includes titles with no streaming provider at all — it now only shows items actually on a subscribed service. The option grays out when zero services are selected. (#83)
- **iOS zoom-on-focus**: the Add page search input was under the 16px font-size threshold that triggers Safari's auto-zoom on focus, hiding the right side of the app. (#82)

### Navigation & UI

- **Responsive filter dock**: inline in the nav (right-justified) at `lg:` and above, floating pill at the bottom below that — same component and state either way. (#84)
- **Sort direction + Clear**: an ascending/descending arrow next to the active sort option, and a Clear action that resets sort back to Recent. (#85)
- **Add page**: "Search" is now a subheading matching the Budget page's style; Import (CSV/URL/text-list/backup restore) is now a collapsible section on the same page instead of a separate link, sharing its logic with the standalone `/import` route via a new `ImportPanel` component. (#86)
- **Redundant page headers removed** — "Budget" and "Settings" duplicated what the nav already showed. "What to Subscribe to Next" and "Share Your Queue" are now subheadings instead of large titles. (#87, #88)

### Security

- **`/api/share` hardening**: same-origin guard on POST, a minimum-payload-size check (anything under 28 bytes can't be a valid encrypted blob), and `nosniff`/`Content-Disposition: attachment` on GET responses. (#68)

### Resilience

- **Add page**: a TMDB outage no longer crashes the whole page — shows an inline error with Retry instead, and a loading skeleton distinguishes "searching" from "no results found." (#48)
- **Queue page**: IndexedDB failures on toggle/remove/season-progress now show a dismissable error instead of failing silently — and no longer leave the button stuck in a disabled "busy" state forever. (#48)

### Infrastructure

- **Vitest test harness**: 41 initial tests covering `progress.ts`, `crypto.ts` (including the PBKDF2 legacy-iteration fallback), and `db.ts` (watchlist CRUD + subscribed services). (#47)

---

## [0.5.1] — 2026-07-02

### Security

- **SSRF fix** on the import-fetch proxy: allowlist limited to Criterion, Letterboxd, and IMDb; 2 MB response cap; 10 s timeout. (#65)
- **Same-origin enforcement** on all POST API routes via `Sec-Fetch-Site` header; cross-origin requests are rejected with 403. (#66)
- **Feedback endpoint hardening**: 200-char title cap, 5 000-char body cap, generic error message returned to client. (#67)
- **Security headers** via `_headers`: `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, HSTS (1 year + subdomains), `Permissions-Policy` (camera/mic/geo off). (#69)
- **PBKDF2 strengthened** to 600 000 iterations; existing `.queuest` exports encrypted at 200 000 iterations are transparently migrated on next import. (#74)

### Bug fixes

- **Clipped dropdown** on queue grid cards: removed `overflow-hidden` from the card wrapper so season/release popups are no longer cut off. (#52)
- Attempted fixes for the green subscribed-service chip stroke (#51) and card-tap-opens-detail-panel (#64) — **neither actually resolved on review; both remain open.**

### Onboarding & UX

- **Budget callout**: shown once on first visit when no monthly budget is set; inputs for hrs/week × weeks/month with Save and Skip options. (#54)
- **Save before leaving**: browser-native "leave site?" dialog appears when the queue has items and the user tries to close or navigate away. (#55)
- **Landing page always accessible**: `/?preview` bypasses the returning-visitor redirect so the landing page can be revisited; Settings → About links there. (#56)

### Navigation

- **Search renamed to Add**: nav link, route (`/add`), and page title updated; `/search` issues a 301 redirect to `/add` preserving the `?q=` param. (#57)
- **Floating filter dock**: a pill dock fixed at the bottom of the Queue page replaces the old toolbar dropdowns — Card/List/Timeline view switcher, an inclusive Watched toggle (mixes watched items in with a teal badge instead of an exclusive tab), and a Filter button opening a Sort-by/Services popover. A summary line above content reads "N titles · ~Xh remaining." Reworked from an initial inline-nav-controls attempt after design review. (#58)
- **Add Titles / Import / Share row removed** from the Queue page toolbar — Share is now its own nav page (`/share`); an Import link was added to the Add page header.
- Service filter labels corrected to **All / Subscribed / Not Subscribed**.

### Accessibility & motion

- **`prefers-reduced-motion` support**: new `motion.svelte.ts` store gates scroll-reveal and float animations on the landing page and zeroes the `animate:flip` duration on queue grid cards when reduced motion is active. (#45)

### Infrastructure

- **Build fix**: upgraded `@sveltejs/kit` `0.0.30` → `2.69.0` and `@sveltejs/adapter-cloudflare` `0.0.1` → `7.2.9`; both were ancient stubs that caused `svelte-kit sync` to fail on Cloudflare Pages. Moved `_headers` to the project root as required by adapter 7.x.

---

## [0.5.0] — 2026-06-21

### Services & subscription awareness

- **Subscribed services** — new Services page lets users mark which streaming services they currently subscribe to. State is stored in IndexedDB alongside queue data and shared reactively across the app via a singleton Svelte store. (#36)
- **Service-aware queue filter** — Filter dropdown gains "Subscribed only" and "Not Subscribed" toggles that filter all three views (Grid, List, Gantt) by whether each title is available on a subscribed service. (#37)
- **Share pre-filtering by subscribed services** — the Share modal pre-selects the user's subscribed providers as the default filter when generating a share link.

### Landing page

- **Standalone landing page at `/`** — welcome content moved from a modal to a full marketing page at the root route. Returning visitors are redirected directly to `/app`. (#38)
- **Landing page redesign** — hero with interactive product mock (Grid / List / Gantt tab switcher), ambient parallax glow, scroll-reveal animations, Features 4-up, "How it works" 3-step section, and bottom CTA card. App nav links hidden on the landing page.

### Navigation

- **Search in top nav** — "Search" added as the leftmost nav link, surfacing the add-titles flow as a first-class destination. (#53)

### Design

- **Design reference** — `.design-sync/design-reference.md` added as a canonical record of the app's visual language: semantic color roles, typography scale, border radius, component class patterns, layout conventions, z-index stack, and transitions.

---

## [0.4.2] — 2026-05-31

### Bug fixes

- **Release popup clipped inside card** — the season-release date popup was cut off by its container's `overflow-hidden`. Removed it from the grid card wrapper (the poster already clips independently via its own `overflow-hidden`) and replaced it on the list container with `first:`/`last:` rounded corners per row, so the popup can escape without losing the rounded-rect visual.

---

## [0.4.1] — 2026-05-31

### Bug fixes

- **Episode count for upcoming/current seasons** — the orange chip row in the detail panel now shows episode count (e.g. "8 eps") alongside the release date, consistent with watchable season rows. Only shown when TMDB has the count.

### Docs

- **Welcome modal** — added "Share your queue" as a fourth feature point covering encrypted share links and pre-share filtering.
- **README** — added previously undocumented features: Rent/Buy indicator, Kanopy/Hoopla library fallback links, named queues with per-queue color coding, and 30-day share link expiration.

---

## [0.4.0] — 2026-05-31

### Detail panel

- **Detail panel on search page** — tapping a poster in search now opens the same detail panel as the queue page, with an "Add to Queue" footer instead of watched/remove actions.
- **Compact title bar** — replaced the tall blurred backdrop header with a slim title bar + close button, recovering significant vertical space on mobile.
- **Runtime lollipop in detail panel** — the same provider-colored sparkline shown in grid/list cards now appears in the detail panel's runtime row.
- **Tap-to-expand poster lightbox** — tapping the poster in the detail panel zooms it to a full-screen overlay (`w500` resolution); tap anywhere to close.
- **Episode count per season** — the seasons section in the detail panel now shows episode count alongside each season chip (e.g. "S1 · 8 eps").

### Release chip fixes

- **Mid-season vs. premiere distinction** — shows actively releasing new episodes (where `last_episode_to_air` and `next_episode_to_air` share the same season number) now show "S1 new episode Jun 5" or "S1 airing now" instead of "S1 premieres". (#28)

### Mobile sizing

- **xs breakpoint (375px)** — added a custom Tailwind breakpoint at 375px for a proper three-tier responsive system: base / `xs:` iPhone mini+ / `sm:` tablet+. (#28)
- **`overflow-x: clip` replaces `overflow-x: hidden`** — `hidden` creates a scroll container that iOS Safari can still pan into; `clip` is a true hard clip with no scroll container. Combined with `max-width: 100vw` on `html`/`body`. (#28)
- **Viewport meta reset on resize** — iOS Safari misreports viewport width during keyboard and file-picker animations, causing `sm:` breakpoints to fire on narrow screens. A global resize listener re-stamps the viewport meta to correct it. (#28)
- **Tighter nav and spacing** — nav height, logo/link text, main padding, footer, and empty-state sizes all reduce at the base tier and expand at `xs:`/`sm:`. (#28)

### Export / Import

- **Complete state capture** — export now includes `weeklyHours`, `weeksPerMonth`, `queueColors`, `sort`, and `view` preferences in addition to theme and queue name. A fresh import is now a full restore. (#28)
- **Queue name restored on import** — was missing from the export payload. (#28)
- **"Shared Queues" rename** — the section formerly called "Imported Queues" in Settings is renamed to avoid confusion with the file import feature. (#28)

---

## [0.3.0] — 2026-05-29

### Sharing

- **Encrypted share links** — share a filtered subset of your queue as a short URL. The decryption key lives only in the URL fragment; the server stores only the encrypted blob and can never read plaintext. Links expire after 30 days. (#13, #14)
- **Share filters** — choose what to include before generating a link: To Watch / Watched / Both, Movies / TV / All, per-provider toggles, and (when 2+ named queues exist) a queue picker. (#14, #25)
- **Queue tags preserved on import** — each shared item now carries its original queue tag. Recipients' items land in the correct queue rather than all being lumped into "Shared List". Old share links without per-item tags fall back gracefully. (#25)
- **Queue name in share header** — when sharing a single named queue, its name becomes the share title. (#25)

### Season chips

- **Orange upcoming-season chip** — unreleased seasons appear as an outlined orange chip in the same row as watchable season chips. Clicking the chip opens a popup with the full premiere date. (#20, #21)
- **Unreleased seasons are not checkable** — seasons at or beyond `next_season`, and seasons TMDB lists with zero episodes (announced but not yet airing), are hidden from the regular chip row and replaced by the orange chip. Fixes Severance, Dune: Prophecy, and similar shows. (#22, #24)
- **✓ replaces S on watched seasons** — `S2` becomes `✓2` when marked watched. Same character count keeps chip width stable; unambiguous for colorblind users. (#22)
- **Consistent chip height** — all three chip states (watched/teal, unwatched/gray, upcoming/orange) now use `inline-flex items-center` so height is driven by padding rather than per-character font metrics. The orange chip's wrapper div is also removed as a flex item. (#23, #24)
- **Backfill seasons on Refresh Providers** — items added before per-season data was stored had `seasons: []`. Settings → Refresh Providers now writes seasons and runtime back to IndexedDB, fixing missing chips without requiring titles to be re-added. (#21)

### Bug fixes

- **Share page "Add to my queue"** — Svelte 5 `$state` wraps array elements in Proxy objects that IndexedDB's structured clone algorithm cannot serialize (`DataCloneError`). Fixed by mapping providers to plain objects before storing. (#15, #16, #17, #21)
- **Runtime sort accuracy** — list view was sorting by total `runtime_minutes` while displaying remaining runtime after watched seasons. Sort now uses `effectiveRuntime` so order matches what's shown. (#19)
- **Disney+/Hulu provider disambiguation** — FX originals (e.g. The Bear) no longer show Disney+ instead of Hulu. Provider resolution now uses TMDB network/company metadata to determine which of the pair is the canonical home. (#12)
- **Season chips clipped in grid view** — `overflow-hidden` on the outer card div was clipping the chip row when a neighboring card was shorter. Moved to just the poster container. (#21)

### Polish

- **Flat SVG cog icon** — the mobile nav gear was a 3D emoji (renders as colored on iOS/Android); replaced with a monochrome Heroicons-style SVG consistent with the rest of the app. (#18)
- **Settings → Danger Zone** — two-step "Reset everything" clears the IndexedDB queue and all preferences, then redirects to `/` with the welcome screen. First click arms a confirmation banner; Cancel disarms safely. (#25)
- **IDB connection caching** — the `IDBDatabase` promise is cached at module level so all `addItem` calls reuse one connection. (#16)

---

## [0.2.0] — 2026-05-12

### Features

- **Provider polish** — Disney+ inferred from TMDB-native metadata (networks/production companies) since JustWatch removed their catalogue; bundle deduplication removes tier variants (Peacock Premium Plus) and bundle-only entries (Apple TV Amazon Channel). (#9, #12)
- **Release dates** — surfaces theatrical windows, estimated streaming dates, and next-season premieres on every card across Grid, List, Gantt, and Search. (#9)
- **Gantt improvements** — bar widths and labels use remaining runtime (accounting for watched seasons); lanes sort by the active filter (Recent, A–Z, Runtime). (#9)
- **Settings** — compound budget input (hrs/week × weeks/month); Refresh provider data button; in-app feedback (files GitHub issues); version badge. (#9)
- **Suggest** — ranked by total remaining runtime instead of title count. (#9)

---

## [0.1.0] — 2026-05-11

### Features

- **Grid, List, and Gantt views** — runtime sparklines, provider swimlanes, and draggable lane ordering. (#3, #6)
- **Local-only storage** — watchlist lives in IndexedDB; encrypted `.queuest` backup/restore via AES-GCM + PBKDF2. (#2)
- **Season tracking** — per-season chip toggles with progress tracking. (#6)
- **Light/dark mode** — full theme system with flash-prevention; persisted in localStorage. (#6)
- **Welcome modal** — first-visit onboarding; re-accessible from Settings. (#6)
- **Runtime estimates** — fetches movie runtime and TV total hours from TMDB on add. (#1)
