# Next.js: the title goes blank after `refresh()` until the metadata row arrives

Minimal reproduction for a Next.js App Router issue. After a Server Action that calls `refresh()` from `next/cache`, or after `router.refresh()`, Next.js removes the page's `<title>` element and inserts a new one, although the title has not changed. When the row of the response that carries the page metadata reaches the browser after the rest of the response, `document.title` is `""` from the commit that shows the new content until that row arrives.

## Versions tested

- `next` 16.4.6 (the latest stable release on 2026-11-26), `react` and `react-dom` 19.3.1.
- `next` 16.5.0-canary.67: same result.
- `next` 16.4.6 without `cacheComponents`: same result.
- Production build (`next build`, then `next start`), Chromium 159.0.8154.6 through Playwright 1.65.1, Node.js 26.8.2, macOS on Apple silicon.

## The app

| File | What it does |
| --- | --- |
| `app/page.tsx` | Static metadata: `export const metadata = { title: "Static title" }`. One part of the page renders per request (`await connection()` inside `<Suspense>`), as any page that reads the session does. |
| `app/actions.ts` | A Server Action that calls `refresh()` and returns a status message. |
| `app/save-form.tsx` | A form that runs the action through `useActionState` and shows the message. |
| `app/refresh-button.tsx` | A button that calls `router.refresh()`. |
| `next.config.ts` | `cacheComponents: true` and `partialPrefetching: true`, as the Next.js docs recommend for new apps. |
| `measure.mjs` | The measurement script described below. |

## Steps

```bash
npm install
npx playwright install chromium
npm run build
npm run start -- -p 3160
```

Then, in a second terminal:

```bash
# Server Action with refresh(), response delivered as the server sent it
node measure.mjs

# The same, with the metadata row delivered 600 ms after the rest of the response
node measure.mjs --hold-metadata-ms 600

# router.refresh() instead of the Server Action
node measure.mjs --trigger refresh --hold-metadata-ms 600
```

`measure.mjs` opens `http://localhost:3160` unless you pass `--origin`. `--runs` sets the number of clicks (10 by default) and `--json <file>` writes every recorded event and every response row.

To see the `<title>` swap by hand, open http://localhost:3160 in Chrome, paste this into the console, and click "Save" or "Refresh":

```js
let last = document.querySelector("title");
new MutationObserver(() => {
  const now = document.querySelector("title");
  console.log(Math.round(performance.now()), JSON.stringify(document.title), now === last ? "same <title> element" : "new <title> element");
  last = now;
}).observe(document.head, { childList: true, subtree: true, characterData: true });
```

Every click logs `"Static title" new <title> element`. On localhost the whole response arrives in one network chunk, so the empty title lasts no measurable time. It shows once the metadata row arrives later than the rest, which `--hold-metadata-ms` arranges.

## Current and expected behavior

Expected: `document.title` reads "Static title" before, during, and after every save and refresh, because the title never changes, and the `<title>` element stays in the document.

Current:

1. Every save and every refresh replaces the `<title>` element: 10 of 10 runs, with and without a delay. The React element above it is keyed with the request id plus `m`, and the request id is new for every request.
2. When the metadata row arrives after the rest of the response, the commit that shows the new content also removes the old `<title>`. The new one appears only when the metadata row is decoded. With the row 600 ms late, `document.title` was `""` for 599 to 601 ms in every run.

## How `measure.mjs` measures

- Playwright opens the page in Chromium and waits for hydration. Before any page script runs, an init script installs:
  - a `MutationObserver` on the document that records `document.title`, which `<title>` element is in the document, and the page content (the status message and the per-request timestamp), each with `performance.now()`;
  - a wrapper around `window.fetch` that sees Server Action responses and RSC requests (prefetches excluded). Without `--hold-metadata-ms` it passes the response through untouched and only logs when each network chunk arrives. With it, the wrapper splits the body into Flight rows, using the framing rules of React's Flight client, finds the row that `<Suspense name="Next.Metadata">` refers to in the head of the response, and delivers that row N ms later. Every other row is passed on unchanged as soon as it arrives.
- Each run clicks the button once, then waits until the content has changed, the title is set again, and the response has ended.
- For each run it prints when the content committed (ms after the click), the title at that commit, how long the title was empty, whether the `<title>` element was replaced, the React key above the new `<title>`, and how many network chunks the response took.
- `--network slow-4g` (562.5 ms latency, 180000 B/s down) and `--network 3g` (2000 ms latency, 50000 B/s) apply Chrome network throttling through the DevTools protocol instead, with no change to the response.

Holding one row back emulates the metadata row reaching the browser in a later network chunk than the rest, as it can on a busy server or a slow link. In the app this was found in, an accessibility scan in CI found the title missing for about 250 ms right after a save rendered its result ([trace notes](https://github.com/eddiejaoude/StackDash/issues/179#issuecomment-6671233874)).

## Measurements

Production build, `next start`, 2026-11-26. "Content commit" is the median time from the click to the commit that shows the new content.

| Next.js | Config | Trigger | Metadata row | Runs | Title empty at content commit | Empty title, ms (min, median, max) | `<title>` element replaced | Content commit, ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 16.4.6 | Cache Components | Server Action `refresh()` | as sent | 10 | 0 of 10 | none | 10 of 10 | 17 |
| 16.4.6 | Cache Components | `router.refresh()` | as sent | 10 | 0 of 10 | none | 10 of 10 | 16.5 |
| 16.4.6 | Cache Components | Server Action `refresh()` | 600 ms late | 10 | 10 of 10 | 599, 600.5, 601 | 10 of 10 | 16 |
| 16.4.6 | Cache Components | `router.refresh()` | 600 ms late | 10 | 10 of 10 | 599, 600, 601 | 10 of 10 | 17 |
| 16.4.6 | Cache Components, slow-4g | Server Action `refresh()` | as sent | 5 | 0 of 5 | none | 5 of 5 | 597 |
| 16.4.6 | Cache Components, slow-4g | `router.refresh()` | as sent | 5 | 0 of 5 | none | 5 of 5 | 592 |
| 16.4.6 | Cache Components, 3g | Server Action `refresh()` | as sent | 3 | 0 of 3 | none | 3 of 3 | 2064 |
| 16.4.6 | no Cache Components | Server Action `refresh()` | as sent | 5 | 0 of 5 | none | 5 of 5 | 17 |
| 16.4.6 | no Cache Components | Server Action `refresh()` | 600 ms late | 5 | 5 of 5 | 600, 601, 601 | 5 of 5 | 15 |
| 16.4.6 | no Cache Components | `router.refresh()` | 600 ms late | 5 | 5 of 5 | 600, 601, 602 | 5 of 5 | 15 |
| 16.5.0-canary.67 | Cache Components | Server Action `refresh()` | as sent | 5 | 0 of 5 | none | 5 of 5 | 17 |
| 16.5.0-canary.67 | Cache Components | Server Action `refresh()` | 600 ms late | 5 | 5 of 5 | 599, 600, 601 | 5 of 5 | 16 |
| 16.5.0-canary.67 | Cache Components | `router.refresh()` | 600 ms late | 5 | 5 of 5 | 599, 600, 601 | 5 of 5 | 17 |

"Cache Components" is `cacheComponents: true` with `partialPrefetching: true`. With Chrome throttling the response (3.2 KB for the Server Action, 6.5 KB for `router.refresh()`) arrived in one network chunk, or in two chunks at most 9 ms apart with the metadata row in the same chunk as the last rows of the new content, so the title did not go blank. The `<title>` element was still replaced every time.

## Why it happens

In `node_modules/next/dist` of 16.4.6:

1. `server/app-render/app-render.js:200-201`: `getFlightViewportKey = (requestId) => requestId + 'v'` and `getFlightMetadataKey = (requestId) => requestId + 'm'`. Lines 323-334 build the head as `createElement(Fragment, { key: 'h' }, NonIndex, createElement(Viewport, { key: getFlightViewportKey(requestId) }), createElement(Metadata, { key: getFlightMetadataKey(requestId) }))`. Lines 1482-1488: `generateRenderRequestId` returns a new `nanoid()` for every render. The production server runs the same code from `compiled/next-server/app-page-turbo.runtime.prod.js` (`a(t,{key:l+"v"}),a(c,{key:l+"m"})`).
2. `lib/metadata/metadata.js:97-116`: `MetadataWrapper` renders `<MetadataBoundary><div hidden><Suspense name="Next.Metadata"><Metadata /></Suspense></div><MetadataBlocker /></MetadataBoundary>`. `Metadata` (lines 90-93) is an async component, so with streaming metadata its tags travel in their own Flight row, which the response references as the lazy child of that `Suspense`.
3. `client/components/app-router.js:141-153` and `385-387`: the client renders the head through `Head`, keyed by the head's vary path (unchanged when the same page refreshes), which returns `useDeferredValue(head, resolvedPrefetchRsc)`. The keys inside `head` come from the server and change with every request.
4. With a new key, React unmounts the old `MetadataBoundary` subtree, which removes the hoisted `<title>`, and mounts a new `Suspense` boundary. A newly mounted boundary shows its fallback, here nothing, while its content is pending, even inside a transition. So the commit that shows the action result or the refreshed content has no `<title>` until the metadata row arrives.

The same code on `canary` at [`142162b`](https://github.com/vercel/next.js/tree/142162b801a6fcaf5d7c9f3c576a63b1a2b9f057):

- [`app-render.tsx` L460-L462](https://github.com/vercel/next.js/blob/142162b801a6fcaf5d7c9f3c576a63b1a2b9f057/packages/next/src/server/app-render/app-render.tsx#L460-L462) and [L659-L676](https://github.com/vercel/next.js/blob/142162b801a6fcaf5d7c9f3c576a63b1a2b9f057/packages/next/src/server/app-render/app-render.tsx#L659-L676)
- [`metadata.tsx` L123-L140](https://github.com/vercel/next.js/blob/142162b801a6fcaf5d7c9f3c576a63b1a2b9f057/packages/next/src/lib/metadata/metadata.tsx#L123-L140)
- [`app-router.tsx` L185-L203](https://github.com/vercel/next.js/blob/142162b801a6fcaf5d7c9f3c576a63b1a2b9f057/packages/next/src/client/components/app-router.tsx#L185-L203) and [L498](https://github.com/vercel/next.js/blob/142162b801a6fcaf5d7c9f3c576a63b1a2b9f057/packages/next/src/client/components/app-router.tsx#L498)

## A constant key alone trades the blank title for a delayed update

`experiments/stable-key-hook.cjs` runs 16.4.6 with the Viewport and Metadata keyed by constants. It rewrites the runtime in memory when Node loads it; no file changes.

```bash
NODE_OPTIONS="--require ./experiments/stable-key-hook.cjs" npm run build
NODE_OPTIONS="--require ./experiments/stable-key-hook.cjs" npm run start -- -p 3160
node measure.mjs --runs 5 --hold-metadata-ms 600
```

With the metadata row 600 ms late, from the second click on the `<title>` element was kept and the title never went blank, but the whole update waited for the row: the content committed 615 to 618 ms after the click for the Server Action and 616 to 648 ms for `router.refresh()`. An already visible Suspense boundary that suspends again holds the transition. The first click after the page loaded still replaced the server-rendered `<title>` and left the title empty for 598 ms (Server Action) and 595 ms (`router.refresh()`).

So keeping the title in place needs the previous metadata to stay rendered while the new metadata streams in, not only a stable key.

## Related issues

- [vercel/next.js#96797](https://github.com/vercel/next.js/issues/96797): `document.title` transiently empty between the old and new `<title>` elements on client navigation. Closed automatically for a missing reproduction link.
- [vercel/next.js#102214](https://github.com/vercel/next.js/issues/102214): the freshly mounted `Next.Metadata` boundary restarts React's reveal throttle on non-prefetched navigations.
- [vercel/next.js#83510](https://github.com/vercel/next.js/issues/83510): a duplicate `<title>` after Server Action revalidation, or after a `router.refresh()` during hydration.

Model: anthropic/claude-opus-5-5 | Reasoning effort: not reported by the harness
