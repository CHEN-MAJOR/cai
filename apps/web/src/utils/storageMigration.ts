const LEGACY_PREFIX = ["chat", "ai-"].join("");
const CURRENT_PREFIX = "cai-";

const STORAGE_SUFFIXES = [
  "client-id",
  "auth-token",
  "theme",
  "density",
  "accent",
  "motion",
  "visual-mood",
  "soft-intensity",
  "particles-enabled",
  "particle-intensity",
  "custom-visual-presets",
  "active-visual-preset",
  "draft",
  "model-selection",
  "temperature",
  "max-tokens"
];

/**
 * 一次性迁移旧品牌前缀下的浏览器数据。
 * 保留访客 ID、登录 token、草稿和界面偏好，迁移完成后删除旧 key。
 */
export function migrateLegacyStorage() {
  if (typeof window === "undefined") return;

  try {
    for (const suffix of STORAGE_SUFFIXES) {
      const legacyKey = `${LEGACY_PREFIX}${suffix}`;
      const currentKey = `${CURRENT_PREFIX}${suffix}`;
      const legacyValue = window.localStorage.getItem(legacyKey);
      if (legacyValue === null) continue;

      if (window.localStorage.getItem(currentKey) === null) {
        window.localStorage.setItem(currentKey, legacyValue);
      }
      window.localStorage.removeItem(legacyKey);
    }
  } catch {
    // Ignore storage failures; the app can still run with fresh local state.
  }
}
