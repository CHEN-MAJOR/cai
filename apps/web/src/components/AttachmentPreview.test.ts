import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AttachmentPreview from "./AttachmentPreview.vue";
import { fetchAttachmentBlob, fetchSharedAttachmentBlob } from "../services/api";

vi.mock("../services/api", () => ({
  fetchAttachmentBlob: vi.fn(),
  fetchSharedAttachmentBlob: vi.fn()
}));

describe("AttachmentPreview", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(fetchAttachmentBlob).mockReset();
    vi.mocked(fetchSharedAttachmentBlob).mockReset();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:preview")
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn()
    });
  });

  it("loads a private attachment as a blob URL and revokes it on unmount", async () => {
    vi.mocked(fetchAttachmentBlob).mockResolvedValue(new Blob(["x"], { type: "image/png" }));
    const wrapper = mount(AttachmentPreview, {
      props: { attachment: { id: "a1", name: "a.png" } }
    });

    await flushPromises();

    expect(fetchAttachmentBlob).toHaveBeenCalledWith("a1");
    expect(wrapper.find("img").attributes("src")).toBe("blob:preview");
    expect(wrapper.find("img").attributes("alt")).toBe("a.png");

    wrapper.unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
  });

  it("uses the share endpoint when a share token is provided", async () => {
    vi.mocked(fetchSharedAttachmentBlob).mockResolvedValue(new Blob(["x"], { type: "image/png" }));
    const wrapper = mount(AttachmentPreview, {
      props: { attachment: { id: "a2", name: "share.png" }, shareToken: "token" }
    });

    await flushPromises();

    expect(fetchSharedAttachmentBlob).toHaveBeenCalledWith("token", "a2");
    expect(fetchAttachmentBlob).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});
