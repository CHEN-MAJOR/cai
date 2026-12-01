import assert from "node:assert/strict";
import test from "node:test";
import { migrateLegacyStorage } from "../src/utils/storageMigration.js";
import {
  BUILT_IN_VISUAL_PRESETS,
  createVisualPresetId,
  loadCustomVisualPresets,
  normalizeVisualPresetName,
  removeCustomVisualPreset,
  saveCustomVisualPreset
} from "../src/utils/visualPresets.js";

function createStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
    removeItem(key: string) {
      values.delete(key);
    },
    has(key: string) {
      return values.has(key);
    }
  };
}

test("built-in visual presets have unique ids", () => {
  const ids = new Set(BUILT_IN_VISUAL_PRESETS.map((preset) => preset.id));
  assert.equal(ids.size, BUILT_IN_VISUAL_PRESETS.length);
  assert.ok(BUILT_IN_VISUAL_PRESETS.length > 0);
});

test("visual preset helpers normalize and persist custom presets", () => {
  const storage = createStorage();
  const saved = saveCustomVisualPreset(
    {
      name: "  测试方案  ",
      theme: "dark",
      density: "comfortable",
      accent: "blue",
      motionLevel: "full",
      visualMood: "cyber",
      softIntensity: 50,
      particlesEnabled: true,
      particleIntensity: 40
    },
    storage
  );

  assert.equal(saved.ok, true);
  const loaded = loadCustomVisualPresets(storage);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].name, "测试方案");

  const removed = removeCustomVisualPreset(loaded[0].id, storage);
  assert.equal(removed.ok, true);
  assert.equal(loadCustomVisualPresets(storage).length, 0);
});

test("visual preset ids and names are deterministic and bounded", () => {
  assert.equal(createVisualPresetId("same"), createVisualPresetId("same"));
  assert.notEqual(createVisualPresetId("a"), createVisualPresetId("b"));
  assert.equal(normalizeVisualPresetName("  "), null);
  assert.equal(Array.from(normalizeVisualPresetName("x".repeat(40)) ?? "").length, 20);
});

test("legacy browser keys migrate to the new prefix without overwriting", () => {
  const legacyPrefix = ["chat", "ai-"].join("");
  const storage = createStorage({
    [`${legacyPrefix}client-id`]: "guest-id",
    [`${legacyPrefix}theme`]: "dark",
    [`${legacyPrefix}draft`]: "old draft",
    "cai-theme": "light"
  });
  const previousWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { localStorage: storage };

  try {
    migrateLegacyStorage();

    assert.equal(storage.getItem("cai-client-id"), "guest-id");
    assert.equal(storage.getItem("cai-theme"), "light");
    assert.equal(storage.getItem("cai-draft"), "old draft");
    assert.equal(storage.has(`${legacyPrefix}client-id`), false);
    assert.equal(storage.has(`${legacyPrefix}theme`), false);
    assert.equal(storage.has(`${legacyPrefix}draft`), false);
  } finally {
    if (previousWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = previousWindow;
    }
  }
});
