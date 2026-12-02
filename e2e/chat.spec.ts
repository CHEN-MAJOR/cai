import { expect, test } from "@playwright/test";

const guestId = `e2e-guest-${Date.now()}`;

test.beforeEach(async ({ page }) => {
  await page.addInitScript((id) => {
    window.localStorage.setItem("cai-client-id", id);
  }, guestId);
});

test.afterEach(async ({ request }) => {
  const response = await request.get("http://127.0.0.1:4000/api/conversations", {
    headers: { "x-user-id": guestId }
  });
  if (!response.ok()) return;
  const payload = await response.json() as { conversations: Array<{ id: string }> };
  for (const conversation of payload.conversations) {
    await request.delete(`http://127.0.0.1:4000/api/conversations/${conversation.id}`, {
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
