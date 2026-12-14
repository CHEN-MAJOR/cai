import type { ConversationSummary } from "@cai/shared";
import { flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { searchConversations } from "../services/api";
import { useConversationSearch } from "./useConversationSearch";

vi.mock("../services/api", () => ({
  searchConversations: vi.fn()
}));

function conversation(id: string, title: string): ConversationSummary {
  return {
    id,
    title,
    isFavorite: false,
    isArchived: false,
    groupId: null,
    aiProvider: null,
    aiModel: null,
    knowledgeBaseId: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

function page(items: ConversationSummary[], hasMore = false, nextOffset: number | null = null) {
  return {
    conversations: items,
    hasMore,
    nextOffset,
    total: items.length,
    filter: "active" as const,
    groupId: null,
    groupCounts: {},
    ungroupedCount: items.length
  };
}

describe("useConversationSearch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(searchConversations).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces server search and stores the first page", async () => {
    vi.mocked(searchConversations).mockResolvedValue(page([conversation("a", "Alpha")]));
    const search = useConversationSearch(() => ({ filter: "active", groupId: null }));

    search.searchQuery.value = "alpha";
    await vi.advanceTimersByTimeAsync(350);
    await flushPromises();

    expect(searchConversations).toHaveBeenCalledOnce();
    expect(search.serverSearchResults.value?.map((item) => item.id)).toEqual(["a"]);
    expect(search.isServerSearchActive.value).toBe(true);
  });

  it("clears results when the query is too short", async () => {
    vi.mocked(searchConversations).mockResolvedValue(page([conversation("a", "Alpha")]));
    const search = useConversationSearch(() => ({ filter: "active", groupId: null }));
    search.searchQuery.value = "alpha";
    await vi.advanceTimersByTimeAsync(350);
    await flushPromises();

    search.searchQuery.value = "a";
    await flushPromises();

    expect(search.serverSearchResults.value).toBeNull();
    expect(search.serverSearchTotal.value).toBe(0);
  });

  it("loads more results and removes deleted ids", async () => {
    vi.mocked(searchConversations)
      .mockResolvedValueOnce(page([conversation("a", "Alpha")], true, 1))
      .mockResolvedValueOnce(page([conversation("a", "Alpha"), conversation("b", "Beta")]));
    const search = useConversationSearch(() => ({ filter: "active", groupId: null }));
    search.searchQuery.value = "alpha";
    await vi.advanceTimersByTimeAsync(350);
    await flushPromises();

    await search.loadMore();
    expect(search.serverSearchResults.value).toHaveLength(2);

    search.removeByIds(["a"]);
    expect(search.serverSearchResults.value?.map((item) => item.id)).toEqual(["b"]);
    expect(search.serverSearchTotal.value).toBe(1);
  });
});
