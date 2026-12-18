// Run from the repository root. See docs/block-toggle-performance.md for setup.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const groups = Number(process.env.GROUPS_COUNT || 20);
assert.ok(Number.isInteger(groups) && groups >= 2, "Use at least two groups");
const reportOnly = process.argv.includes("--report-only");
const tabsDir = process.env.TABS_DIR;

async function load(page, name, file) {
  await page.evaluate(async ([name, source]) => {
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    window[name] = (await import(url)).default;
    URL.revokeObjectURL(url);
    await window[name].onload({ extensionAPI });
  }, [name, fs.readFileSync(file, "utf8")]);
}

function fixture(count) {
  document.body.innerHTML = `
    <div class="roam-app"><div class="roam-main">
      <div class="rm-topbar"><div class="rm-topbar__left-spacer"></div></div>
      <div class="roam-body-main"><div class="rm-article-wrapper">
        <div class="roam-article"><div class="rm-block-children rm-level-0"></div></div>
      </div></div>
    </div></div>`;
  window.outline = document.querySelector(".rm-level-0");
  window.block = (uid, text, children = "") => `
    <div class="roam-block-container" data-block-uid="${uid}">
      <div class="rm-block-main"><div class="controls"><span class="block-expand"></span></div>
        <div class="rm-block-text">${text}</div></div>
      ${children ? `<div class="rm-block-children">${children}</div>` : ""}
    </div>`;
  window.attr = (uid, children) => block(uid, '<span class="rm-attr-ref">Field::</span>', children);
  // Each group has 18 attributes, seven of them nested, and 23 leaf blocks.
  const group = i => block("g" + i, "Group", Array.from({ length: 11 }, (_, j) => {
    const id = i + "-" + j;
    const leaf = block("v" + id, "Value");
    return attr("a" + id, leaf + (j < 7 ? attr("n" + id, block("w" + id, "Other")) : "") +
      (j < 5 ? block("x" + id, "Extra") : ""));
  }).join(""));
  outline.innerHTML = Array.from({ length: count }, (_, i) => group(i)).join("");
  window.row = uid => outline.querySelector(`[data-block-uid="${uid}"]`);
  window.watches = new Map();
  window.saved = new Map();
  window.writes = 0;
  const pane = (id, uid) => ({ id, activeUid: uid, tabs: [{ uid, title: "Example" }] });
  saved.set("Tabs", { version: 2, panes: [pane("native", "Page00000"), pane("side", "Other0000")],
    focusedPaneId: "native", nativePaneId: "native" });
  window.extensionAPI = {
    settings: { get: key => saved.get(key), set: (key, value) => saved.set(key, value), panel: { create() {} } },
    ui: { commandPalette: { addCommand() {}, removeCommand() {} } },
  };
  window.reset = () => { window.stats = { attributes: 0, summaries: 0, other: 0, measurements: 0, ranges: 0 }; };
  reset();
  const range = document.createRange.bind(document);
  document.createRange = () => { stats.ranges++; return range(); };
  const rect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () {
    if (this.classList.contains("rc-attribute-row")) stats.measurements++;
    return rect.call(this);
  };
  window.Blueprint = { Core: new Proxy({}, { get: () => () => null }), Select: { Omnibar: () => null, MultiSelect: () => null } };
  window.roamAlphaAPI = {
    graph: { type: "offline", name: "Example" },
    ui: { mainWindow: {}, getFocusedBlock: () => null, components: {
      renderPage({ el }) { el.innerHTML = group(count); }, unmountNode() {},
    } },
    data: {
      block: { create() { window.writes++; } },
      pull(pattern, [, uid]) {
        if (pattern.includes("harc/")) {
          stats.attributes++;
          return { ":block/string": uid === "link" ? "[[Link]]::" : "Field::" };
        }
        if (pattern.includes("block/children")) {
          stats.summaries++;
          return { ":block/uid": uid, ":block/children": [{ ":block/uid": "child" }] };
        }
        stats.other++;
        return { ":node/title": uid };
      },
      addPullWatch(_, key, cb) { watches.set(key, cb); },
      removePullWatch(_, key, cb) { if (watches.get(key) === cb) watches.delete(key); },
    },
  };
  const children = new WeakMap();
  // Let the mutation observer queue its frame callback before the test's probe.
  window.nextFrame = async () => {
    await Promise.resolve();
    await new Promise(requestAnimationFrame);
  };
  window.toggle = target => {
    const caret = target.querySelector(".block-expand");
    caret.onclick = () => {
      if (target.classList.toggle("rm-block--closed")) {
        const list = target.querySelector(":scope > .rm-block-children");
        children.set(target, list);
        list.remove();
      } else {
        target.append(children.get(target));
      }
    };
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      const EventType = type.startsWith("pointer") ? PointerEvent : MouseEvent;
      caret.dispatchEvent(new EventType(type, { bubbles: true, cancelable: true }));
    }
  };
}

// Include any second 80 ms pass and layout frames in the observation window.
async function settle(page) {
  await page.evaluate(async () => {
    for (let i = 0; i < 3; i++) {
      await new Promise(resolve => setTimeout(resolve, 110));
      await new Promise(requestAnimationFrame);
    }
  });
}

async function checkUpdates(page) {
  const change = async action => {
    await page.evaluate(action);
    await settle(page);
  };
  await change(() => {
    const leaf = block("leaf", "Value");
    const nested = attr("inner", leaf);
    const link = block("link", '<a href="#link">Link</a>::', leaf);
    const header = block("header", '<span class="rm-attr-ref">roam/meta::</span>', nested);
    const ordinary = block("ordinary", "Text", header);
    outline.innerHTML = attr("outer", ordinary) + link;
    // A second copy of the same label, with an independent width and fold state.
    document.body.insertAdjacentHTML("beforeend", `<div id="right-sidebar">
      <div class="rm-sidebar-window" style="width: 280px"><div class="rm-sidebar-outline">
        <div class="rm-block-children rm-level-0">${link}</div>
      </div></div></div>`);
    window.side = document.querySelector("#right-sidebar [data-block-uid=link]");
  });
  const width = () => page.evaluate(() => row("link").style.getPropertyValue("--rc-row-label-width"));
  const depth = () => page.evaluate(() => row("inner").dataset.rcDepth);
  assert.equal(await depth(), "1");
  assert.match(await width(), /22\.222%/);
  assert.equal(await page.locator("[data-rc-passthrough]").count(), 1);
  assert.equal(await page.locator("#right-sidebar [data-rc-stacked]").count(), 1);
  assert.equal(await page.locator('.roam-main [data-rc-trailing-body-block][role="button"][tabindex="0"]').count(), 1);

  await change(() => {
    reset();
    toggle(row("ordinary"));
    side.closest(".rm-sidebar-window").style.width = "480px";
  });
  assert.match(await width(), /28\.571%/);
  assert.equal(await page.evaluate(() => stats.attributes), 0);
  assert.equal(await page.locator("#right-sidebar [data-rc-stacked]").count(), 0);
  await change(() => toggle(row("ordinary")));
  assert.equal(await depth(), "1");
  assert.match(await width(), /22\.222%/);

  const editing = await page.evaluate(async () => {
    reset();
    const outer = row("outer");
    outer.querySelector(".rm-block-text").outerHTML = '<textarea class="rm-block-input">Field:: inline</textarea>';
    await nextFrame();
    return stats.attributes;
  });
  assert.equal(editing, 0, "opening the editor should stay on the timer");
  await settle(page);
  assert.equal(await depth(), "0");
  await change(() => {
    const input = row("outer").querySelector("textarea");
    input.value = "Field::";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.equal(await depth(), "1");
  await change(() => {
    toggle(row("link"));
    toggle(side);
  });
  assert.equal(await page.evaluate(() => watches.size), 1);
  await change(() => {
    reset();
    const update = watches.values().next().value;
    update(null, { ":block/children": [{ ":block/children": [{}] }] });
  });
  assert.equal(await page.locator('[data-rc-child-count="2"]').count(), 2);
  assert.equal(await page.evaluate(() => stats.attributes), 1);
  await change(() => toggle(row("link")));
  assert.equal(await page.evaluate(() => watches.size), 1);
  await change(() => document.querySelector("#right-sidebar").remove());
  assert.equal(await page.evaluate(() => watches.size), 0);
  assert.equal(await page.evaluate(() => side.classList.contains("rc-attribute-row")), false);

  await change(() => {
    reset();
    row("inner").querySelector(".rm-block-text").textContent = "Plain";
    toggle(row("ordinary"));
    toggle(row("ordinary"));
  });
  assert.equal(await depth(), undefined);
  assert.equal(await page.evaluate(() => stats.attributes), 0);
  assert.equal(await page.evaluate(() => row("inner").querySelector("[data-rc-resizer]")), null);
  await change(() => {
    row("link").querySelector(".rm-block-text").textContent = "Plain";
  });
  assert.equal(await page.locator("[data-rc-trailing-body-block]").count(), 0);
  // The parent and its 64 label/value pairs exceed the 128-block frame limit.
  await change(() => {
    outline.innerHTML = block("bulk", "Group", Array.from({ length: 64 }, (_, i) =>
      attr("b" + i, block("value" + i, "Text"))).join(""));
  });
  for (const expected of [0, 64]) {
    const passes = await page.evaluate(async () => {
      reset();
      toggle(row("bulk"));
      await nextFrame();
      return stats.ranges;
    });
    assert.equal(passes, 0, "bulk changes should stay on the timer");
    await settle(page);
    assert.equal(await page.evaluate(() => stats.ranges), 1);
    assert.equal(await page.locator(".rc-attribute-row").count(), expected);
  }
  await change(() => {
    const label = '<span class="rm-attr-ref">Example::</span>';
    const leaf = block("leaf", "Value");
    outline.innerHTML = block("inline", label + "inline", leaf) +
      block("dot", label + ' #<span data-tag=".wide">.wide</span>', leaf) +
      block("media", label + "<button>Action</button>", leaf) + attr("last", leaf);
  });
  assert.deepEqual(await page.evaluate(() => Array.from(outline.querySelectorAll(".rc-attribute-row"),
    row => row.dataset.blockUid)), ["dot", "last"]);
  await change(() => toggle(row("last")));
  assert.equal(await page.evaluate(() => watches.size), 1);
}

async function checkToggleFrame(page) {
  const closed = await page.evaluate(async () => {
    toggle(row("a0-10"));
    await nextFrame();
    return row("a0-10").dataset.rcSummary;
  });
  assert.equal(closed, "1 folded block");
  await settle(page);
  const reopened = await page.evaluate(async () => {
    toggle(row("a0-10"));
    await nextFrame();
    return row("a0-10").hasAttribute("data-rc-summary");
  });
  assert.equal(reopened, false);
  await settle(page);

  await page.evaluate(() => toggle(row("g0")));
  await settle(page);
  const rows = await page.evaluate(async () => {
    reset();
    toggle(row("g0"));
    await nextFrame();
    return row("g0").querySelectorAll(".rc-attribute-row").length;
  });
  assert.equal(rows, 18, "expanded rows missed the first frame");
  await settle(page);
  assert.equal(await page.evaluate(() => stats.attributes), 18, "timer repeated the frame update");
}

async function run(browser, columns, tabs) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => route.abort());
  await page.evaluate(fixture, groups);
  if (tabs) {
    for (const pkg of ["react", "react-dom"]) {
      const dir = path.dirname(require.resolve(pkg + "/package.json"));
      await page.addScriptTag({ path: path.join(dir, "umd", pkg + ".production.min.js") });
    }
    await page.addStyleTag({ path: path.join(tabsDir, "extension.css") });
    await load(page, "tabs", path.join(tabsDir, "extension.js"));
  }
  if (columns) {
    await page.addStyleTag({ path: "extension.css" });
    await load(page, "columns", process.env.COLUMNS_JS || "extension.js");
  }
  await settle(page);
  console.log({ columns, tabs, groups, initial: await page.evaluate(() => stats) });
  assert.deepEqual(errors, []);
  if (columns && !reportOnly) assert.equal(await page.evaluate(() => stats.attributes), 18 * groups);
  assert.equal(await page.locator(".roam-body-main .rc-attribute-row").count(), columns ? 18 * groups : 0);
  if (tabs) assert.ok(await page.locator(".rt-pane .roam-block-container").count());

  // Browser tasks also include rendering. Report script time separately and keep
  // both measurements out of the assertions, which must hold on slower machines.
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable");
  async function scriptTime() {
    const { metrics } = await session.send("Performance.getMetrics");
    return metrics.find(metric => metric.name === "ScriptDuration").value * 1000;
  }
  await page.evaluate(() => {
    window.longTasks = [];
    new PerformanceObserver(list => longTasks.push(...list.getEntries().map(entry => entry.duration)))
      .observe({ entryTypes: ["longtask"] });
  });
  async function probe(name, action, expected) {
    await page.evaluate(() => { reset(); longTasks.length = 0; });
    const start = await scriptTime();
    await page.evaluate(action);
    await settle(page);
    const elapsed = await scriptTime() - start;
    const stats = await page.evaluate(() => window.stats);
    console.log(name, stats, "Script (ms)", elapsed.toFixed(1), "Long tasks (ms)", await page.evaluate(() => longTasks));
    if (!reportOnly) {
      assert.ok(stats.ranges <= 1, name + " created multiple live ranges");
      assert.equal(stats.attributes, columns ? expected : 0, name);
      assert.ok(stats.measurements <= expected * 2, name + " measured unrelated rows");
      if (!columns || !expected) assert.equal(stats.other + stats.summaries, 0, name);
    }
  }
  for (const action of ["collapse", "expand", "collapse", "expand", "collapse", "expand"]) {
    await probe(action, () => toggle(row("a0-10")), 1);
    assert.equal(await page.locator("[data-rc-folded-summary-block]").count(),
      columns && action === "collapse" ? 1 : 0);
  }
  await probe("close ordinary parent", () => toggle(row("g0")), 0);
  await probe("reopen ordinary parent", () => toggle(row("g0")), 18);
  await probe("caret hover", () => row("g0").querySelector(".block-expand").classList.toggle("rm-caret-hidden"), 0);
  await probe("rapid toggles", () => {
    toggle(row("a0-10"));
    toggle(row("a0-10"));
    toggle(row("a1-10"));
    toggle(row("a1-10"));
  }, 2);
  await probe("topbar", () => document.querySelector(".rm-topbar").classList.toggle("active"), 0);
  if (tabs) await probe("split", () => toggle(document.querySelector(".rt-pane .roam-block-container")), 0);
  if (columns) {
    if (!reportOnly) await checkToggleFrame(page);
    if (!tabs && !reportOnly) await checkUpdates(page);
    const unloadMs = await page.evaluate(async () => {
      reset();
      const pending = row("dot");
      if (pending) {
        toggle(pending);
        await Promise.resolve(); // Let the observer queue both callbacks before unloading.
      }
      const start = performance.now();
      columns.onunload();
      return performance.now() - start;
    });
    console.log("Columns unload (ms)", unloadMs);
    await settle(page);
    assert.equal(await page.evaluate(() => stats.attributes), 0);
    assert.equal(await page.locator(".rc-attribute-row, [data-rc-resizer], [data-rc-trailing-body-block]").count(), 0);
    assert.equal(await page.evaluate(() => watches.size), 0);
  }
  if (tabs) await page.evaluate(() => tabs.onunload());
  assert.equal(await page.evaluate(() => window.writes), 0);
  assert.deepEqual(errors, []);
  await page.close();
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    console.log("Chromium", browser.version());
    await run(browser, false, false);
    await run(browser, true, false);
    if (tabsDir) {
      await run(browser, false, true);
      await run(browser, true, true);
    }
  } finally {
    await browser.close();
  }
})();
