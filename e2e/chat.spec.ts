import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const guestId = `e2e-guest-${Date.now()}`;

test.beforeEach(async ({ page }) => {
  await page.addInitScript((id) => {
    window.localStorage.setItem("cai-client-id", id);
  }, guestId);
});

test.afterEach(async ({ request }) => {
  const ids = new Set<string>();
  for (const filter of ["active", "favorites", "archived"]) {
    const response = await request.get(`http://127.0.0.1:4100/api/conversations?filter=${filter}&limit=100`, {
      headers: { "x-user-id": guestId }
    });
    if (!response.ok()) continue;
    const payload = (await response.json()) as { conversations: Array<{ id: string }> };
    for (const conversation of payload.conversations) ids.add(conversation.id);
  }
  for (const id of ids) {
    await request.delete(`http://127.0.0.1:4100/api/conversations/${id}`, {
      headers: { "x-user-id": guestId }
    });
  }
});

test("guest can chat and reload conversation history", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: /开启新对话/ })).toBeVisible();

  const composer = page.getByLabel("消息内容");
  await composer.fill("E2E 历史与分页测试");
  await composer.press("Enter");

  await expect(page.locator(".message-row.user").getByText("E2E 历史与分页测试")).toBeVisible();
  await expect(page.getByText(/mock 模型返回的流式内容/)).toBeVisible({ timeout: 30_000 });

  await page.reload();
  await expect(page.locator(".message-row.user").getByText("E2E 历史与分页测试")).toBeVisible();
  await expect(page.getByText(/mock 模型返回的流式内容/)).toBeVisible();

  const downloadPromise = page.waitForEvent("download");
  await page.locator('.header-settings[title="导出 Markdown"]').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.md$/);
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  const markdown = await readFile(downloadPath!, "utf8");
  expect(markdown).toContain("E2E 历史与分页测试");
  expect(markdown).toContain("mock 模型返回的流式内容");
});

test("conversation filters query the server across favorite and archive views", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByLabel("消息内容");
  await composer.fill("E2E 收藏归档筛选测试");
  await composer.press("Enter");
  await expect(page.getByText(/mock 模型返回的流式内容/)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".conversation-item")).toHaveCount(1);

  const filters = page.locator(".conversation-filters");
  const patchConversation = page.waitForResponse(
    (response) => response.request().method() === "PATCH" && /\/api\/conversations\//.test(response.url())
  );
  const listConversations = (filter: string) =>
    page.waitForResponse(
      (response) => response.request().method() === "GET" && response.url().includes(`filter=${filter}`)
    );

  await page.locator(".conversation-item").first().getByTitle("收藏", { exact: true }).click();
  await patchConversation;
  await Promise.all([listConversations("favorites"), filters.getByRole("button", { name: "收藏" }).click()]);
  await expect(page.locator(".conversation-item")).toHaveCount(1);

  const archiveConversation = page.waitForResponse(
    (response) => response.request().method() === "PATCH" && /\/api\/conversations\//.test(response.url())
  );
  await page.locator(".conversation-item").first().getByTitle("归档", { exact: true }).click();
  await archiveConversation;
  await expect(page.locator(".conversation-item")).toHaveCount(0);

  await Promise.all([listConversations("archived"), filters.getByRole("button", { name: "归档" }).click()]);
  await expect(page.locator(".conversation-item")).toHaveCount(1);

  await Promise.all([listConversations("active"), filters.getByRole("button", { name: "最近" }).click()]);
  await expect(page.locator(".conversation-item")).toHaveCount(0);
  await expect(page.locator(".no-conversations")).toBeVisible();
});

test("bulk conversation management archives and deletes multiple conversations", async ({ page, request }) => {
  for (const title of ["批量管理 A", "批量管理 B", "批量管理 C"]) {
    const created = await request.post("http://127.0.0.1:4100/api/conversations", {
      headers: { "x-user-id": guestId },
      data: { title }
    });
    expect(created.ok()).toBeTruthy();
  }

  await page.goto("/");
  await expect(page.locator(".conversation-item")).toHaveCount(3);

  await page.locator('.section-heading [title="批量管理会话"]').click();
  await expect(page.locator(".conversation-checkbox")).toHaveCount(3);
  await page.locator(".bulk-head").getByRole("button", { name: "全选" }).click();
  await expect(page.locator(".bulk-head")).toContainText("已选 3 个");

  const archiveResponse = page.waitForResponse(
    (response) => response.request().method() === "PATCH" && response.url().endsWith("/api/conversations/bulk")
  );
  await page.locator(".bulk-actions").getByRole("button", { name: "归档", exact: true }).click();
  await archiveResponse;
  await expect(page.locator(".conversation-item")).toHaveCount(0);

  await page.locator(".conversation-filters").getByRole("button", { name: "归档" }).click();
  await expect(page.locator(".conversation-item")).toHaveCount(3);

  await page.locator('.section-heading [title="批量管理会话"]').click();
  await page.locator(".bulk-head").getByRole("button", { name: "全选" }).click();
  await page.locator(".bulk-actions").getByRole("button", { name: "删除", exact: true }).click();
  const dialog = page.locator(".delete-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("删除 3 个对话");

  const deleteResponse = page.waitForResponse(
    (response) => response.request().method() === "DELETE" && response.url().endsWith("/api/conversations/bulk")
  );
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await deleteResponse;
  await expect(page.locator(".conversation-item")).toHaveCount(0);
  await expect(page.locator(".no-conversations")).toBeVisible();
});

test("conversation search matches message content and shows empty state", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByLabel("消息内容");
  await composer.fill("E2E 搜索关键字 needle-e2e-message");
  await composer.press("Enter");
  await expect(page.getByText(/mock 模型返回的流式内容/)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".conversation-item")).toHaveCount(1);

  const search = page.getByLabel("搜索对话或消息");
  await search.fill("needle-e2e-message");
  await expect(page.locator(".conversation-item")).toHaveCount(1);
  const snippet = page.locator(".conversation-snippet").first();
  await expect(snippet).toContainText("needle-e2e-message");
  await expect(snippet.locator("span.match")).toHaveText("needle-e2e-message");

  await search.fill("no-such-conversation-content");
  await expect(page.locator(".no-results")).toBeVisible();
});

test("command palette searches all conversations on the server", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByLabel("消息内容");
  await composer.fill("E2E 命令面板会话");
  await composer.press("Enter");
  await expect(page.locator(".message-row.assistant")).toHaveCount(1, { timeout: 30_000 });

  await composer.fill("palette-needle 只在消息中的关键词");
  await composer.press("Enter");
  await expect(page.locator(".message-row.assistant")).toHaveCount(2, { timeout: 30_000 });

  await page.keyboard.press("Control+K");
  const palette = page.locator(".command-palette");
  await expect(palette).toBeVisible();
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      response.url().includes("/api/conversations?") &&
      response.url().includes("q=palette-needle")
  );
  await palette.getByRole("combobox").fill("palette-needle");
  await responsePromise;

  const option = palette.locator(".command-palette-option").filter({ hasText: "E2E 命令面板会话" });
  await expect(option).toBeVisible();
  await expect(option.locator("small")).toContainText("palette-needle");

  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
});

test("conversation share link is read-only and revocable", async ({ page, browser }) => {
  await page.goto("/");
  const composer = page.getByLabel("消息内容");
  await composer.fill("E2E 分享测试消息");
  await composer.press("Enter");
  await expect(page.locator(".message-row.assistant")).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByText(/mock 模型返回的流式内容/)).toBeVisible();

  await page.locator('button[title="分享对话"]').click();
  const dialog = page.locator(".share-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("当前未分享");

  await dialog.getByRole("button", { name: "创建分享链接" }).click();
  const linkInput = dialog.getByRole("textbox", { name: "分享链接" });
  await expect(linkInput).toBeVisible();
  const shareUrl = await linkInput.inputValue();
  expect(shareUrl).toContain("/share/");
  await expect(dialog.locator(".share-notice")).toContainText("分享链接已创建");

  const anonymous = await browser.newContext();
  const shared = await anonymous.newPage();
  await shared.goto(shareUrl);
  await expect(shared.locator(".shared-article h1")).toContainText("E2E 分享测试消息");
  await expect(shared.locator(".shared-badge")).toContainText("只读分享");
  await expect(shared.getByText(/mock 模型返回的流式内容/)).toBeVisible();

  await dialog.getByRole("button", { name: "关闭分享", exact: true }).click();
  await expect(dialog.locator(".share-confirm")).toContainText("确认关闭分享");
  await dialog.getByRole("button", { name: "确认关闭" }).click();
  await expect(dialog.locator(".share-notice")).toContainText("分享已关闭");

  await shared.reload();
  await expect(shared.getByText("无法打开分享")).toBeVisible();
  await anonymous.close();
});

test("oauth login buttons use official provider icons", async ({ page }) => {
  await page.goto("/");
  await page.locator(".profile-card").click();
  const dialog = page.locator(".account-dialog");
  await expect(dialog).toBeVisible();

  const github = dialog.getByRole("button", { name: "使用 GitHub 登录" });
  await expect(github).toBeVisible();
  await expect(github.locator('.oauth-provider-icon[data-provider="github"] svg path')).toHaveCount(1);

  const google = dialog.getByRole("button", { name: "使用 Google 登录" });
  await expect(google).toBeVisible();
  await expect(google.locator('.oauth-provider-icon[data-provider="google"] svg path')).toHaveCount(4);
});

test("design system exposes shared tokens and modal widths", async ({ page }) => {
  await page.goto("/");
  const tokens = await page.evaluate(() => {
    const styles = getComputedStyle(document.documentElement);
    return {
      radius: styles.getPropertyValue("--radius-lg").trim(),
      space: styles.getPropertyValue("--space-4").trim(),
      control: styles.getPropertyValue("--control-lg").trim(),
      text: styles.getPropertyValue("--text-base").trim(),
      font: styles.getPropertyValue("--font-ui").trim()
    };
  });
  expect(tokens.radius).toBe("12px");
  expect(tokens.space).toBe("16px");
  expect(tokens.control).toBe("42px");
  expect(tokens.text).toBe("14px");
  expect(tokens.font).toContain("system-ui");

  await page.locator(".profile-card").click();
  await expect(page.locator(".account-dialog")).toBeVisible();
  const box = await page.locator(".account-dialog").boundingBox();
  expect(box).not.toBeNull();
  expect(Math.round(box!.width)).toBe(480);
});

test("registered user can export data and delete the account", async ({ page, request }) => {
  const email = `e2e-account-${Date.now()}@example.com`;
  const password = "Cai-E2e-Pass-2026";

  await page.goto("/");
  await page.locator(".profile-card").click();
  const dialog = page.locator(".account-dialog");
  await expect(dialog).toBeVisible();
  const tabs = dialog.locator(".account-tabs button");
  await expect(tabs).toHaveCount(2);
  await tabs.nth(1).click();

  await dialog.getByLabel("昵称").fill("E2E 账号");
  await dialog.getByLabel("邮箱").fill(email);
  const passwordInputs = dialog.locator('input[autocomplete="new-password"]');
  await passwordInputs.nth(0).fill(password);
  await passwordInputs.nth(1).fill(password);
  await dialog.getByRole("button", { name: "注册并开始同步" }).click();

  await expect(dialog).toBeHidden();
  await expect(page.locator(".profile-card")).toContainText("E2E 账号");

  await page.locator(".profile-card").click();
  await expect(dialog).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "导出数据" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toContain("cai-export");

  await dialog.getByRole("button", { name: "注销账号" }).click();
  await dialog.locator(".account-delete-form input[autocomplete='current-password']").fill(password);
  await dialog.locator(".account-delete-form input[autocomplete='off']").fill("DELETE");
  await dialog.getByRole("button", { name: "永久注销" }).click();

  await expect(dialog).toBeHidden();
  await expect(page.locator(".profile-card")).toContainText("本地访客");

  const login = await request.post("http://127.0.0.1:4100/api/auth/login", {
    data: { email, password }
  });
  expect(login.status()).toBe(401);
});
