import { expect, test } from "@playwright/test";

const guestId = `e2e-guest-${Date.now()}`;

test.beforeEach(async ({ page }) => {
  await page.addInitScript((id) => {
    window.localStorage.setItem("cai-client-id", id);
  }, guestId);
});

test.afterEach(async ({ request }) => {
  const response = await request.get("http://127.0.0.1:4100/api/conversations", {
    headers: { "x-user-id": guestId }
  });
  if (!response.ok()) return;
  const payload = await response.json() as { conversations: Array<{ id: string }> };
  for (const conversation of payload.conversations) {
    await request.delete(`http://127.0.0.1:4100/api/conversations/${conversation.id}`, {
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
