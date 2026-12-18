# Keep block toggles responsive in large outlines

Under review

Prepared by Codex (Astra) · Updated 2026-12-18

## Overview

Expanding a small branch in a large outline can make subsequent clicks wait while Attribute Columns rediscovers rows throughout the document. Limit that work to the changed part of the outline. Preserve the existing rules for row labels, nested widths, folded counts and sidebar copies.

## The problem

The original report described lag with Attribute Columns and Tabs and Panels enabled. In an isolated Chromium test with 1,000 open rows, one collapse or expansion caused **2,000 attribute reads and 2,000 row measurements**. The same work occurred with Tabs absent. With only Tabs installed the caret clicks caused no graph reads. A change in a secondary split view also made Attribute Columns reread the entire native outline, even though it does not format that view.

These are browser fixture counts with a stubbed graph. Native rendering, real graph queries and other extensions can add latency. There is no evidence here that changing Tabs would fix the duplicate work.

## Proposed solution

Use the existing mutation records to identify changed blocks. Reconcile a changed branch once, inheriting its place in the surrounding outline. Keep enough per-row layout information to update shared widths when the deepest visible level changes. Ignore our own decoration writes and activity in unrelated UI. Keep a full rebuild for initial load, settings and outline replacement. Reuse one live text range for label checks during each refresh so removing a branch does not require updating thousands of ranges.

For a small toggle, apply the column classes before the next paint. This avoids showing newly expanded rows in a vertical outline for a fraction of a second. Keep the timer for editor changes and larger updates so a bulk expansion can paint before the extension starts inspecting every new row.

## Alternatives considered

A longer timer delays the visible update and still does the same work. Suppressing the second pass alone halves the reads but still charges every toggle for the entire document. A persistent cache of graph pulls would require invalidating saved text, proxy flags and derived relationships. Keeping those reads local to a refresh avoids that additional source of stale data.

## Scope and limitations

This change targets repeated interactions in existing main and right sidebar outlines. Opening thousands of new rows still requires inspecting them. It adds no graph writes, new split-view support, settings, runtime dependencies or changes to Tabs.

## How implementation will proceed

First reproduce the redundant work with counters. Then isolate the observer and update changed branches. Check behavior under editing, folding, resizing and pane replacement. Finally verify that small toggles receive their classes before paint and bulk changes stay on the timer.

## Risks and unresolved questions

A local update can miss an ancestor width change, a removed watch, or a second copy of the same block. Exercise all three. Keep structural fallbacks for changes outside an identifiable branch. Updating shared widths can still trigger substantial work across one outline. A change to graph metadata with no corresponding DOM change or watch notification may be reflected only on the next relevant refresh. Real graph and theme costs remain unmeasured.

## What success looks like

In a settled outline a single attribute with one plain child should require only its own attribute lookup on each toggle. Unrelated tabs and split content should cause none. Changing the deepest level must still realign the outline. Folded counts, keyboard access to the trailing bullet and cleanup must survive repeated changes.

---

## Implementation specification

### Current state

Branch `chima/fix-block-expand-collapse-lag` in Roam-Attribute-Columns, inspected against [master at 67c2b9a](https://github.com/harpreetchima/Roam-Attribute-Columns/tree/67c2b9a) on 2026-12-18. No repository-specific agent instructions or earlier performance plan were present. The request authorizes implementation, tests and a PR. Merge and release are separate decisions.

### Architecture and contracts

[extension.js](../extension.js) owns label detection, graph reads, row decorations, watches and geometry. [extension.css](../extension.css) consumes depth, automatic width and stacked state. Preserve the [sidebar and width contract](https://github.com/harpreetchima/Roam-Attribute-Columns/pull/3) and [linked-label parsing](https://github.com/harpreetchima/Roam-Attribute-Columns/pull/5). DOM identity distinguishes visual copies. A graph UID identifies a shared folded watch. Ordinary blocks and pass-through headers consume no label level.

`scheduleRefresh` queues a set of changed roots. A full refresh supersedes pending local work. Descendants inherit context from the nearest retained row. A sweep over tracked rows discards disconnected nodes and recomputes outline maxima, pane membership and folded copies. This still takes time proportional to the number of tracked rows, but it avoids rereading each label or measuring every row. The observer pauses only around synchronous decoration writes and resumes in a `finally` block. Pane width changes still request a full layout.

The 80 ms timer remains the fallback. A change to a native folded class or child outline also requests a frame. That callback checks that every dirty root is a toggle and that its batch fits the limit, counting detached blocks as well as the surviving branches. The estimate can count overlapping branches twice, which conservatively defers the work. Whichever callback runs the update cancels the other. The next layout pass still checks responsive stacking.

### Implementation sequence

1. **P1 — Demonstrate the fault.** Load the unmodified module and stylesheet in Chromium with a synthetic outline. Count graph calls and row measurements after settling. Exercise the same toggles with and without the [Tabs bundle](https://github.com/harpreetchima/roam-tabs-and-panels/tree/e5a9322). Use synthetic data only.
2. **P2 — Bound the update.** After P1, change the observer, refresh and layout paths in `extension.js`. Coalesce overlapping changes, retain unaffected rows and reconcile ownership on removal. Avoid a second pass from class changes. Check that untouched labels receive no pulls and that resizing and real outline changes still work.
3. **P3 — Check correctness and scale.** Add a repeatable browser regression fixture. Verify counts against the base and branch, exercise both panes, test at approximately 20,000 blocks and inspect the final diff. Record results here before opening the PR.
4. **P4 — Avoid a second visible layout on small toggles.** After P3, test the first frame as well as the settled state. Allow a frame callback to run the queued work early for toggle batches of up to 128 blocks, including removed descendants. Preserve the timer for full rebuilds, editor input, larger batches and browsers without frame callbacks. Either callback must consume the batch once. Cancel both when dragging or unloading.

### Verification strategy

Run `node --check extension.js` and `git diff --check`. Use isolated Chromium with mock graph reads and watches. Assert work counts and resulting DOM, since elapsed time varies by machine. Check ordinary ancestors, changed maximum depth, linked labels, folded copies, live editor input, narrow panes, rapid toggles, teardown and absence of graph writes. Browser fixtures cannot establish live Roam interaction times.

Run the [fixture](../tests/block-toggle.cjs) from the repository root. The following setup keeps dependencies outside the checkout. The Tabs comparison uses its local build with React 18, mock Blueprint components and a stub for Roam’s embedded renderer. Omit `TABS_DIR` for the standalone test.

```sh
deps=$(mktemp -d)
npm install --prefix "$deps" --ignore-scripts playwright@1.62.1 react@18.3.1 react-dom@18.3.1
export NODE_PATH="$deps/node_modules"
export CHROMIUM=/usr/bin/chromium
# Optional, point to a built checkout at e5a9322
# export TABS_DIR=/path/to/roam-tabs-and-panels
node --check extension.js
node --check tests/block-toggle.cjs
git diff --check
node tests/block-toggle.cjs
GROUPS_COUNT=500 node tests/block-toggle.cjs
git show 67c2b9a:extension.js > "$deps/before.js"
GROUPS_COUNT=500 COLUMNS_JS="$deps/before.js" node tests/block-toggle.cjs --report-only
```

Without `--report-only`, the old module fails the first work-count assertion. The report mode records the old work without enforcing the new budgets or running the separate editing checks. Use the same group count on both revisions to compare them. Large baseline runs can spend considerable time removing decorations during unload.

### Deployment and recovery

The [Pages workflow](../.github/workflows/deploy.yml) publishes from the default branch. No migration is needed. After a separately authorized release, reload the developer extension and check both panes. To recover, revert the change, reload and confirm that widths and folded counts return with the existing settings.

### Progress and decisions

- 2026-12-18 · P1 reproduced on the base in Chromium. Astra and Neon independently reproduced page-wide work in Attribute Columns, including unnecessary reactions to activity in other panes. Scope the fix to Attribute Columns.
- 2026-12-18 · P2 implemented local refresh, watch routing, width propagation, cleanup and range reuse. A separate baseline diagnostic timed out during teardown after 75 seconds. Reusing a range in isolation brought the unload step to about 0.1 seconds in a repeat. Teardown time was variable and is not an acceptance threshold.
- 2026-12-18 · P3 tested with Node 26.13.1, Playwright 1.62.1 and Chromium 159.0.8154.107 on Linux. The small fixture caught the old duplicate pass on load (720 reads for 360 rows). The large fixture used 500 groups of 42 blocks, 9,000 attribute rows in all. Each row below reports attribute-source reads in the native outline with both extensions loaded.

| Settled action | Base | Proposed |
| --- | ---: | ---: |
| Collapse or expand one attribute with one plain child | 18,000 | 1 |
| Close an ordinary group | 8,982 | 0 |
| Reopen that group | 18,000 | 18 |
| Hover over a caret | 9,000 | 0 |
| Toggle two attributes twice in one batch | 9,000 | 2 |
| Change a topbar class or toggle in the secondary pane | 9,000 | 0 |

The one-row toggle also went from 18,000 row measurements to one. A page-proxy lookup and the folded-summary lookup are separate from the attribute-source counts. The standalone Columns test reproduced the same toggle counts. Tabs alone made no graph reads on those toggles. With both extensions loaded, Chromium reported 414.2, 403.6, 405.6, 418.4, 418.8 and 448.4 ms of script time for three collapse/expand cycles on the base. The first patch (`f926d0d`) measured 3.6, 2.6, 1.9, 1.6, 1.3 and 1.3 ms. The medians were 416.3 ms and 1.75 ms. The numbers are differences in Chromium’s `ScriptDuration` during each probe. They exclude time waiting for the existing 80 ms timer and do not measure click-to-paint latency.

At `f926d0d`, closing the larger group still produced a 248 ms browser task with both extensions running. A separate Chromium trace of the same fixture showed substantial pre-paint and accessibility work even with neither extension loaded. To inspect this separately, capture `devtools.timeline`, `toplevel` and `blink` events around the group probes. Compare `Blink.PrePaint.UpdateTime` and `Blink.Accessibility.UpdateTime` across configurations. No accessibility features were disabled.

The fixture checks both directions of width changes, nested pass-through labels, inline edits, linked labels, class tags, media tails, shared folded watches, sidebar removal, trailing button semantics, no block creation and unloading with queued work.

- 2026-12-18 · Opus independently checked [the first patch](https://github.com/harpreetchima/Roam-Attribute-Columns/commit/f926d0d9c8241ac5c895afe6577d8aef8c8d01dc) using a separate 4,808-block synthetic outline. It reproduced the improvement and found nine unformatted rows in the first frame after a small expansion. Moving every update into that frame delayed the first frame for a roughly 600-block expansion from 125 to 164 ms in the prototype. P4 uses a conservative 128-block cutoff between those cases. The limit is a heuristic and cannot guarantee frame time.
- 2026-12-18 · P4 implemented and tested. The first-frame test failed at `f926d0d` because the folded count was missing. With the new scheduler the count appeared on collapse, cleared on expansion and all 18 rows of a 42-block group had column classes by the frame probe. A 129-block change in either direction and the editor swap stayed on the timer. Standalone and combined Chromium runs passed at 360 and 9,000 rows. Ad hoc checks also passed for missing frame callbacks, mixed edits, interrupted drags, outline replacement and a comparison with full reloads after 14 DOM changes.

In the 21,000-block rerun with Tabs loaded, the P4 single-row script times were 3.4, 2.8, 2.1, 1.6, 1.3 and 1.2 ms (median 1.85 ms). Each toggle read and measured one row. The 42-block group still produced browser tasks of 254 and 259 ms on collapse and expansion respectively. The frame test checks the DOM before paint. It cannot establish when a user sees the pixels.

In a separate rerun of the Opus fixture, small expansions went from nine unformatted rows to zero and from two layouts to one. The roughly 600-block expansion intentionally stayed on the timer and still had 225 unformatted rows in the first frame. Both versions produced the same settled widths, counts and handles after folding and reopening 200 branches. That fixture used synthetic 30 µs reads, a React 17 compatibility shim and approximate styles. The committed test uses React 18 and does not inject graph latency.

The next step is review of [PR #6](https://github.com/harpreetchima/Roam-Attribute-Columns/pull/6). No live graph changes, release or deployment were performed.

### References

- [Animation frame callbacks](https://developer.mozilla.org/en-US/docs/Web/API/Window/requestAnimationFrame) and [live class collections](https://developer.mozilla.org/en-US/docs/Web/API/Element/getElementsByClassName)
- [DOM Standard on live ranges](https://dom.spec.whatwg.org/#live-range) and [browser long tasks](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceLongTaskTiming)
- [Tabs topbar observation](https://github.com/harpreetchima/roam-tabs-and-panels/blob/e5a9322/src/extension.tsx) and [split layout](https://github.com/harpreetchima/roam-tabs-and-panels/blob/e5a9322/src/split/Layout.tsx)
- [MutationObserver observation options](https://developer.mozilla.org/en-US/docs/Web/API/MutationObserver/observe) and [ResizeObserver](https://developer.mozilla.org/en-US/docs/Web/API/ResizeObserver)
