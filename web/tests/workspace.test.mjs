import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

let viteServer;
let workspace;

test.before(async () => {
  viteServer = await createServer({
    logLevel: "error",
    server: { middlewareMode: true, hmr: false },
  });
  workspace = await viteServer.ssrLoadModule("/src/Workspace.tsx");
});

test.after(async () => {
  await viteServer?.close();
});

const tabIds = ["chat", "workflow", "knowledge", "challenge"];
const titles = {
  chat: "Chat",
  workflow: "Workflow",
  knowledge: "Knowledge graph",
  challenge: "Stress test",
};

function fakeApi({ throwOnLoad = false } = {}) {
  const calls = [];
  return {
    calls,
    api: {
      width: 1200,
      height: 752,
      fromJSON(data, options) {
        calls.push({ name: "fromJSON", data, options });
        if (throwOnLoad) throw new Error("invalid layout");
      },
      clear() {
        calls.push({ name: "clear" });
      },
      addPanel(options) {
        calls.push({ name: "addPanel", options });
      },
      getPanel(id) {
        return id === "chat"
          ? {
              api: {
                setActive() {
                  calls.push({ name: "setActive", id });
                },
              },
            }
          : undefined;
      },
    },
  };
}

test("reset reuses existing mounted panels through fromJSON and restores the default layout", () => {
  const { api, calls } = fakeApi();
  workspace.reset(api);

  assert.deepEqual(
    calls.map((call) => call.name),
    ["fromJSON", "setActive"],
    "reset must not clear or re-add existing panels",
  );
  const { data, options } = calls[0];
  assert.deepEqual(options, { reuseExistingPanels: true });

  assert.equal(data.grid.orientation, "HORIZONTAL");
  assert.equal(data.grid.width, 1200);
  assert.equal(data.grid.height, 752);
  assert.equal(data.grid.root.type, "branch");
  assert.equal(data.grid.root.data.length, 1);
  const [leaf] = data.grid.root.data;
  assert.equal(leaf.type, "leaf");
  assert.deepEqual(leaf.data.views, tabIds);
  assert.equal(leaf.data.activeView, "chat");
  assert.equal(data.activeGroup, leaf.data.id);
  assert.equal(leaf.size, 1200);

  assert.deepEqual(Object.keys(data.panels), tabIds);
  for (const id of tabIds) {
    assert.deepEqual(data.panels[id], {
      id,
      contentComponent: "panel",
      title: titles[id],
      renderer: "onlyWhenVisible",
      minimumHeight: 150,
      minimumWidth: 240,
    });
  }
  assert.deepEqual(calls[1], { name: "setActive", id: "chat" });
});

test("reset falls back to clear and addPanel only when layout restoration throws", () => {
  const { api, calls } = fakeApi({ throwOnLoad: true });
  workspace.reset(api);

  assert.deepEqual(
    calls.map((call) => call.name),
    [
      "fromJSON",
      "clear",
      "addPanel",
      "addPanel",
      "addPanel",
      "addPanel",
      "setActive",
    ],
    "invalid-layout recovery should clear and re-add panels",
  );
  const added = calls.filter((call) => call.name === "addPanel");
  assert.deepEqual(
    added.map((call) => call.options),
    tabIds.map((id) => ({
      id,
      component: "panel",
      title: titles[id],
      renderer: "onlyWhenVisible",
      minimumWidth: 240,
      minimumHeight: 150,
    })),
  );
  assert.deepEqual(calls.at(-1), { name: "setActive", id: "chat" });
});

test("reset clamps missing layout dimensions to at least one pixel", () => {
  const { api, calls } = fakeApi();
  api.width = 0;
  api.height = Number.NaN;
  workspace.reset(api);

  const { data } = calls[0];
  assert.equal(data.grid.width, 1);
  assert.equal(data.grid.height, 1);
  assert.equal(data.grid.root.data[0].size, 1);
  assert.equal(data.grid.root.size, 1);
});
