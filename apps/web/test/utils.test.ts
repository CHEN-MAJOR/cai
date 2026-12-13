import assert from "node:assert/strict";
import test from "node:test";
import type { ChatMessage } from "@cai/shared";
import { buildActivePath } from "../src/utils/messagePath.js";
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

function chatMessage(id: string, parentMessageId: string | null, createdAt: string, variantIndex = 0): ChatMessage {
  return {
    id,
    conversationId: "conversation",
    role: "USER",
    content: id,
    reasoningContent: "",
    aiProvider: null,
    aiModel: null,
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
    citations: [],
    webCitations: [],
    toolCalls: [],
    parentMessageId,
    variantIndex,
    attachments: [],
    createdAt
  };
}

test("message path keeps legacy unlinked messages in order", () => {
  const messages = [
    chatMessage("a", null, "2026-01-01T00:00:00.000Z"),
    chatMessage("b", null, "2026-01-01T00:00:01.000Z")
  ];
  assert.deepEqual(
    buildActivePath(messages, {}).map((message) => message.id),
    ["a", "b"]
  );
});

test("message path follows the latest branch and respects selections", () => {
  const messages = [
    chatMessage("a", null, "2026-01-01T00:00:00.000Z"),
    chatMessage("b", "a", "2026-01-01T00:00:01.000Z", 0),
    chatMessage("c", "a", "2026-01-01T00:00:02.000Z", 1),
    chatMessage("d", "b", "2026-01-01T00:00:03.000Z")
  ];
  assert.deepEqual(
    buildActivePath(messages, {}).map((message) => message.id),
    ["a", "c"]
  );
  assert.deepEqual(
    buildActivePath(messages, { a: "b" }).map((message) => message.id),
    ["a", "b", "d"]
  );
});

test("message path starts from the earliest loaded message on a paginated tail", () => {
  const messages = [
    chatMessage("b", "a", "2026-01-01T00:00:01.000Z"),
    chatMessage("d", "b", "2026-01-01T00:00:03.000Z")
  ];
  assert.deepEqual(
    buildActivePath(messages, {}).map((message) => message.id),
    ["b", "d"]
  );
});

test("message path picks the branch with the latest visible message", () => {
  const messages = [
    chatMessage("a", null, "2026-01-01T00:00:00.000Z"),
    chatMessage("b", "a", "2026-01-01T00:00:01.000Z"),
    chatMessage("x", null, "2026-01-01T00:00:05.000Z"),
    chatMessage("y", "x", "2026-01-01T00:00:06.000Z")
  ];
  assert.deepEqual(
    buildActivePath(messages, {}).map((message) => message.id),
    ["x", "y"]
  );
});
