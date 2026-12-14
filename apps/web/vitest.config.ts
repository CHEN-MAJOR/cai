import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [vue()],
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.ts"],
    restoreMocks: true,
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      include: [
        "src/composables/useComposerAttachments.ts",
        "src/composables/useConversationSearch.ts",
        "src/components/AttachmentPreview.vue",
        "src/components/MarkdownContent.vue"
      ],
      exclude: ["src/**/*.test.ts"],
      thresholds: {
        lines: 70,
        functions: 65,
        branches: 55,
        statements: 70
      }
    }
  }
});
