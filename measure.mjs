// Records document.title and the <title> element while the current page re-renders from the server:
// a Server Action that calls refresh() (--trigger save, the default) or router.refresh()
// (--trigger refresh). Each run clicks the button once and waits until the page shows the new
// content and has a title again.
//
//   node measure.mjs [--origin http://localhost:3160] [--path /] [--trigger save|refresh]
//                    [--runs 10] [--hold-metadata-ms 0] [--network none|slow-4g|3g]
//                    [--json results/run.json]
//
// --hold-metadata-ms N holds back one row of each response the router reads (Server Action
// responses and RSC requests, prefetches excluded): the row that the <Suspense name="Next.Metadata">
// boundary waits for, which carries the page's <title>. The row is delivered N ms late; every other
// row is passed on as soon as it arrives. This is what a slow link or a busy server does when that
// row lands in a later network chunk than the rest of the response. With 0 (the default) the
// response is passed through untouched: same bytes, same chunks.
//
// --network applies Chrome network throttling through the DevTools protocol, with no change to the
// response: slow-4g is 562.5 ms latency, 180000 B/s down, 84375 B/s up; 3g is 2000 ms latency,
// 50000 B/s down and up.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values } = parseArgs({
  options: {
    origin: { type: "string", default: "http://localhost:3160" },
    path: { type: "string", default: "/" },
    trigger: { type: "string", default: "save" },
    runs: { type: "string", default: "10" },
    "hold-metadata-ms": { type: "string", default: "0" },
    network: { type: "string", default: "none" },
    json: { type: "string" },
  },
});

const NETWORK = {
  none: null,
  "slow-4g": { latency: 562.5, downloadThroughput: 180000, uploadThroughput: 84375 },
  "3g": { latency: 2000, downloadThroughput: 50000, uploadThroughput: 50000 },
};

const url = new URL(values.path, values.origin).href;
const runCount = Number(values.runs);
const holdMetadataMs = Number(values["hold-metadata-ms"]);
const network = values.network;
if (!(network in NETWORK)) throw new Error(`Unknown --network ${network}`);
const TRIGGERS = { save: "Save", refresh: "Refresh" };
const trigger = values.trigger;
if (!(trigger in TRIGGERS)) throw new Error(`Unknown --trigger ${trigger}`);

// Runs in the page before any of its scripts.
function recorder({ holdMetadataMs }) {
  const events = [];
  const responses = [];
  const fetches = [];
  window.__repro = { events, responses, fetches };

  const ids = new WeakMap();
  let nextId = 1;
  const idOf = (node) => {
    if (!node) return 0;
    if (!ids.has(node)) ids.set(node, nextId++);
    return ids.get(node);
  };
  // Keys of the React fibers above the <title>, nearest first.
  const fiberKeys = (node) => {
    if (!node) return [];
    const prop = Object.keys(node).find((key) => key.startsWith("__reactFiber$"));
    const keys = [];
    for (let fiber = prop ? node[prop] : null; fiber; fiber = fiber.return) {
      if (typeof fiber.key === "string") keys.push(fiber.key);
    }
    return keys;
  };

  let last = {};
  const sample = (source) => {
    const titleElement = document.querySelector("title");
    const status = document.getElementById("status");
    const renderedAt = document.getElementById("rendered-at");
    const current = {
      title: document.title,
      titleNode: idOf(titleElement),
      titleCount: document.querySelectorAll("title").length,
      content: `${status ? status.textContent : ""}|${renderedAt ? renderedAt.textContent : ""}`,
    };
    if (
      current.title !== last.title ||
      current.titleNode !== last.titleNode ||
      current.titleCount !== last.titleCount ||
      current.content !== last.content
    ) {
      const event = { t: performance.now(), source, ...current };
      if (current.titleNode !== last.titleNode) event.titleFiberKeys = fiberKeys(titleElement);
      events.push(event);
      last = current;
    }
  };
  window.__repro.sample = sample;
  window.__repro.titleKeys = () => fiberKeys(document.querySelector("title"));
  new MutationObserver(() => sample("dom")).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  document.addEventListener(
    "click",
    (event) => {
      const button = event.target instanceof Element ? event.target.closest("button") : null;
      if (button) events.push({ t: performance.now(), source: "click", label: button.textContent });
    },
    true,
  );

  // Splits a Flight response into rows, with the framing rules of React's Flight client
  // (startReadingFromStream in react-server-dom-webpack-client.browser.production.js).
  const lengthPrefixedTags = new Set([84, 65, 79, 111, 98, 85, 83, 115, 76, 108, 71, 103, 77, 109, 86]);
  const createRowSplitter = () => {
    let state = 0; // 0 row id, 1 tag, 2 length, 3 until newline, 4 fixed length
    let remaining = 0;
    let isText = true;
    let parts = [];
    const join = (arrays) => {
      const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
      let offset = 0;
      for (const a of arrays) {
        out.set(a, offset);
        offset += a.length;
      }
      return out;
    };
    return (chunk) => {
      const rows = [];
      let i = 0;
      let rowStart = 0;
      const emit = () => {
        parts.push(chunk.subarray(rowStart, i));
        rows.push({ bytes: join(parts), isText });
        parts = [];
        rowStart = i;
        state = 0;
      };
      while (i < chunk.length || (state === 4 && remaining === 0)) {
        if (state === 0) {
          if (chunk[i++] === 58) state = 1;
        } else if (state === 1) {
          const tag = chunk[i];
          if (lengthPrefixedTags.has(tag)) {
            state = 2;
            remaining = 0;
            isText = false;
            i++;
          } else {
            state = 3;
            isText = true;
            if ((tag > 64 && tag < 91) || tag === 35 || tag === 114 || tag === 120) i++;
          }
        } else if (state === 2) {
          const digit = chunk[i++];
          if (digit === 44) state = 4;
          else remaining = (remaining << 4) | (digit > 96 ? digit - 87 : digit - 48);
        } else if (state === 3) {
          const newline = chunk.indexOf(10, i);
          if (newline === -1) {
            i = chunk.length;
            break;
          }
          i = newline + 1;
          emit();
        } else {
          const take = Math.min(remaining, chunk.length - i);
          i += take;
          remaining -= take;
          if (remaining === 0) emit();
          else break;
        }
      }
      if (rowStart < chunk.length) parts.push(chunk.subarray(rowStart));
      return rows;
    };
  };

  const decoder = new TextDecoder();
  // Streamed metadata renders as <Suspense name="Next.Metadata">{lazy row}</Suspense> in the head of
  // the response. This finds the id of that row, so the row held back is exactly the one the
  // boundary waits for (other rows can contain a <title> too, such as the default not-found page).
  const metadataReference = /"name":"Next\.Metadata","children":"\$L([0-9a-f]+)"/;
  const realFetch = window.fetch;
  window.fetch = async function (input, init) {
    const headers = new Headers(init && init.headers);
    const isAction = headers.has("next-action");
    const isNavigation = headers.get("rsc") === "1" && !headers.has("next-router-prefetch");
    const call = {
      t: performance.now(),
      method: (init && init.method) || "GET",
      url: String(input instanceof Request ? input.url : input),
      action: isAction,
      rsc: headers.get("rsc"),
      prefetch: headers.get("next-router-prefetch"),
    };
    fetches.push(call);
    const response = await realFetch.call(this, input, init);
    call.headersAt = performance.now();
    if (!(isAction || isNavigation) || !response.body) return response;

    const record = {
      kind: isAction ? "action" : "rsc",
      headersAt: performance.now(),
      chunks: [],
      rows: [],
      metadataRow: null,
      done: false,
    };
    responses.push(record);
    const split = createRowSplitter();
    const reader = response.body.getReader();
    const body = new ReadableStream({
      async start(controller) {
        let metadataRowId = null;
        const held = [];
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = record.chunks.length;
            record.chunks.push({ t: performance.now(), bytes: value.byteLength });
            if (holdMetadataMs <= 0) controller.enqueue(value);
            for (const row of split(value)) {
              const text = row.isText ? decoder.decode(row.bytes) : "";
              const id = text.slice(0, text.indexOf(":"));
              const reference = metadataReference.exec(text);
              if (reference) metadataRowId = reference[1];
              const isMetadata = metadataRowId !== null && id === metadataRowId;
              record.rows.push({ chunk, bytes: row.bytes.length, text });
              if (isMetadata) record.metadataRow = { id, chunk, row: record.rows.length - 1, text: text.trim() };
              if (holdMetadataMs <= 0) continue;
              if (!isMetadata) {
                controller.enqueue(row.bytes);
                continue;
              }
              record.metadataRow.heldAt = performance.now();
              const { promise, resolve } = Promise.withResolvers();
              setTimeout(() => {
                controller.enqueue(row.bytes);
                record.metadataRow.releasedAt = performance.now();
                resolve();
              }, holdMetadataMs);
              held.push(promise);
            }
          }
          await Promise.all(held);
          record.closedAt = performance.now();
          controller.close();
        } catch (error) {
          controller.error(error);
        } finally {
          record.done = true;
        }
      },
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}

const round = (n) => (n === null || n === undefined ? n : Math.round(n));
const median = (numbers) => {
  if (numbers.length === 0) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const browser = await chromium.launch();
const result = { url, trigger, runs: runCount, holdMetadataMs, network, browser: browser.version(), results: [] };
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  if (NETWORK[network]) {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, ...NETWORK[network] });
  }
  await page.addInitScript(recorder, { holdMetadataMs });
  await page.goto(url);
  // Wait for hydration, so the click runs the action through the router, not a native form post.
  await page.waitForFunction(() => {
    const button = document.querySelector("button");
    return button && Object.keys(button).some((key) => key.startsWith("__reactProps$"));
  });
  await page.evaluate(() => window.__repro.sample("ready"));
  result.nextVersion = await page.evaluate(() => window.next?.version ?? null);

  for (let n = 1; n <= runCount; n++) {
    const before = await page.evaluate(() => ({
      events: window.__repro.events.length,
      responses: window.__repro.responses.length,
      fetches: window.__repro.fetches.length,
      content: `${document.getElementById("status")?.textContent ?? ""}|${document.getElementById("rendered-at")?.textContent ?? ""}`,
    }));
    await page.getByRole("button", { name: TRIGGERS[trigger], exact: true }).click();
    await page.waitForFunction(
      ({ content, responses }) =>
        `${document.getElementById("status")?.textContent ?? ""}|${document.getElementById("rendered-at")?.textContent ?? ""}` !==
          content &&
        document.title !== "" &&
        !document.querySelector("button").disabled &&
        window.__repro.responses.length > responses &&
        window.__repro.responses.slice(responses).every((response) => response.done),
      before,
      { timeout: 30_000 },
    );
    const { events, response, nodeBefore, titleKeys, fetches } = await page.evaluate((before) => {
      const previous = window.__repro.events.slice(0, before.events);
      return {
        events: window.__repro.events.slice(before.events),
        response: window.__repro.responses[before.responses],
        fetches: window.__repro.fetches.slice(before.fetches),
        nodeBefore: previous.length ? previous[previous.length - 1].titleNode : 0,
        titleKeys: window.__repro.titleKeys(),
      };
    }, before);

    const click = events.find((event) => event.source === "click");
    const t0 = click.t;
    const commit = events.find((event) => event.content !== undefined && event.content !== before.content);
    const blankStart = events.find((event) => event.title === "");
    const blankEnd = blankStart && events.find((event) => event.t > blankStart.t && event.title !== "");
    const last = events.filter((event) => event.title !== undefined).at(-1);
    result.results.push({
      run: n,
      responseKind: response.kind,
      contentCommitMs: round(commit.t - t0),
      titleAtContentCommit: commit.title,
      blankFromMs: blankStart ? round(blankStart.t - t0) : null,
      blankUntilMs: blankEnd ? round(blankEnd.t - t0) : null,
      blankMs: blankStart && blankEnd ? round(blankEnd.t - blankStart.t) : 0,
      titleNodeBefore: nodeBefore,
      titleNodeAfter: last.titleNode,
      titleReplaced: last.titleNode !== nodeBefore,
      maxTitleElements: Math.max(...events.filter((e) => e.titleCount !== undefined).map((e) => e.titleCount)),
      titleFiberKeysAfter: titleKeys,
      // The key of the Metadata element above the <title>: the request id plus "m".
      metadataKeyAfter: titleKeys.find((key) => key.length > 2 && key.endsWith("m")) ?? null,
      responseHeadersMs: round(response.headersAt - t0),
      responseClosedMs: round(response.closedAt - t0),
      responseChunks: response.chunks.map((chunk) => ({ ms: round(chunk.t - t0), bytes: chunk.bytes })),
      fetches: fetches.map((call) => ({ ...call, t: round(call.t - t0), headersAt: round(call.headersAt - t0) })),
      responseRows: response.rows.length,
      rows: response.rows,
      metadataRow: response.metadataRow && {
        chunk: response.metadataRow.chunk,
        row: response.metadataRow.row,
        heldAtMs: round(response.metadataRow.heldAt && response.metadataRow.heldAt - t0),
        releasedAtMs: round(response.metadataRow.releasedAt && response.metadataRow.releasedAt - t0),
        text: response.metadataRow.text,
      },
      events: events.map((event) => ({ ...event, t: round(event.t - t0) })),
    });
  }
} finally {
  await browser.close();
}

const runs = result.results;
const blanks = runs.filter((run) => run.blankMs > 0).map((run) => run.blankMs);
result.summary = {
  runsWithBlankTitle: `${blanks.length} of ${runs.length}`,
  blankTitleMs: blanks.length ? { min: Math.min(...blanks), median: median(blanks), max: Math.max(...blanks) } : null,
  titleEmptyAtContentCommit: `${runs.filter((run) => run.titleAtContentCommit === "").length} of ${runs.length}`,
  titleElementReplaced: `${runs.filter((run) => run.titleReplaced).length} of ${runs.length}`,
  contentCommitMsMedian: median(runs.map((run) => run.contentCommitMs)),
  metadataRowInFirstNetworkChunk: `${runs.filter((run) => run.metadataRow && run.metadataRow.chunk === 0).length} of ${runs.length}`,
  networkChunksMedian: median(runs.map((run) => run.responseChunks.length)),
};

console.log(
  `${url}: ${trigger === "save" ? "Server Action that calls refresh()" : "router.refresh()"}, next ${result.nextVersion}, Chromium ${result.browser}, network ${network}, metadata row held ${holdMetadataMs} ms, ${runCount} runs`,
);
console.table(
  runs.map((run) => ({
    run: run.run,
    "content commit ms": run.contentCommitMs,
    "title at commit": JSON.stringify(run.titleAtContentCommit),
    "blank ms": run.blankMs,
    "blank from-until ms": run.blankFromMs === null ? "" : `${run.blankFromMs}-${run.blankUntilMs}`,
    "<title> element": `${run.titleNodeBefore} -> ${run.titleNodeAfter}`,
    "key above <title>": run.metadataKeyAfter ?? "none",
    "network chunks": run.responseChunks.length,
    "metadata row in chunk": run.metadataRow ? run.metadataRow.chunk : "none",
  })),
);
console.log(JSON.stringify(result.summary, null, 2));
if (values.json) {
  mkdirSync(dirname(values.json), { recursive: true });
  writeFileSync(values.json, JSON.stringify(result, null, 2));
}
