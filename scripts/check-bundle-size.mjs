import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const assetsDirectory = path.resolve("apps/web/dist/assets");

const budgets = [
  { label: "main JS", pattern: /^index-.*\.js$/, maxGzipBytes: 60 * 1024 },
  { label: "ChatView JS", pattern: /^ChatView-.*\.js$/, maxGzipBytes: 70 * 1024 },
  { label: "Markdown JS", pattern: /^MarkdownContent-.*\.js$/, maxGzipBytes: 70 * 1024 },
  { label: "main CSS", pattern: /^index-.*\.css$/, maxGzipBytes: 30 * 1024 },
  { label: "ChatView CSS", pattern: /^ChatView-.*\.css$/, maxGzipBytes: 20 * 1024 }
];

if (!fs.existsSync(assetsDirectory)) {
  console.error(`Build output not found: ${assetsDirectory}. Run "npm run build" first.`);
  process.exit(1);
}

const files = fs.readdirSync(assetsDirectory);

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`;
}

let failed = false;

for (const budget of budgets) {
  const matches = files.filter((file) => budget.pattern.test(file));
  if (!matches.length) {
    console.error(`[size] Missing build asset for ${budget.label} (${budget.pattern})`);
    failed = true;
    continue;
  }

  const gzipBytes = matches.reduce((total, file) => {
    const content = fs.readFileSync(path.join(assetsDirectory, file));
    return total + zlib.gzipSync(content).length;
  }, 0);

  const ok = gzipBytes <= budget.maxGzipBytes;
  console.log(
    `[size] ${budget.label.padEnd(12)} ${formatKb(gzipBytes).padStart(10)} / ${formatKb(budget.maxGzipBytes)} ${ok ? "ok" : "OVER BUDGET"}`
  );
  if (!ok) failed = true;
}

if (failed) {
  console.error("[size] Performance budget exceeded.");
  process.exit(1);
}

console.log("[size] All performance budgets passed.");
