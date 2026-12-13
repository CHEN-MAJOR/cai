import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import MarkdownContent from "./MarkdownContent.vue";

describe("MarkdownContent", () => {
  it("renders headings, emphasis and highlighted code", () => {
    const wrapper = mount(MarkdownContent, {
      props: {
        content: "# 标题\n\n**粗体**\n\n```js\nconsole.log(1)\n```"
      }
    });

    expect(wrapper.find("h1").text()).toBe("标题");
    expect(wrapper.find("strong").text()).toBe("粗体");
    expect(wrapper.find(".md-code-block code").text()).toContain("console.log(1)");
    expect(wrapper.find(".md-code-block code").classes()).toContain("hljs");
  });

  it("renders task checkboxes and falls back to auto highlighting", () => {
    const wrapper = mount(MarkdownContent, {
      props: {
        content: "- [x] 已完成\n\n```unknown\nplain text\n```"
      }
    });

    expect(wrapper.find(".md-task-checkbox").exists()).toBe(true);
    expect(wrapper.find(".md-code-block code").text()).toContain("plain text");
  });

  it("copies code from the code block button", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText }
    });
    const wrapper = mount(MarkdownContent, {
      props: { content: "```js\nconsole.log(1)\n```" }
    });

    await wrapper.find("button[data-code-index]").trigger("click");
    await flushPromises();

    expect(writeText).toHaveBeenCalledWith("console.log(1)");
    expect(wrapper.text()).toContain("已复制");
  });

  it("sanitizes script tags", () => {
    const wrapper = mount(MarkdownContent, {
      props: { content: "安全内容\n\n<script>window.__xss = true</script>" }
    });

    expect(wrapper.find("script").exists()).toBe(false);
    expect(wrapper.text()).toContain("安全内容");
  });
});
