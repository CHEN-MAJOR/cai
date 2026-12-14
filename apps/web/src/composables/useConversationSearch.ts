import type { ConversationSummary } from "@cai/shared";
import { computed, onScopeDispose, ref, watch } from "vue";
import { searchConversations, type ConversationFilter } from "../services/api";

const SEARCH_PAGE_SIZE = 50;
const MIN_SEARCH_LENGTH = 2;
const SEARCH_DEBOUNCE_MS = 350;

export function useConversationSearch(getFilters: () => { filter: ConversationFilter; groupId: string | null }) {
  const searchQuery = ref("");
  const serverSearchResults = ref<ConversationSummary[] | null>(null);
  const serverSearchTotal = ref(0);
  const serverSearchHasMore = ref(false);
  const serverSearchNextOffset = ref<number | null>(null);
  const isSearchingConversations = ref(false);
  const isLoadingMoreSearch = ref(false);

  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let searchRequestId = 0;

  const isServerSearchActive = computed(() => serverSearchResults.value !== null);

  async function runServerSearch(keyword: string, requestId: number) {
    isSearchingConversations.value = true;
    try {
      const filters = getFilters();
      const page = await searchConversations(keyword, {
        offset: 0,
        limit: SEARCH_PAGE_SIZE,
        filter: filters.filter,
        groupId: filters.groupId
      });
      if (requestId !== searchRequestId) return;
      serverSearchResults.value = page.conversations;
      serverSearchTotal.value = page.total;
      serverSearchHasMore.value = page.hasMore;
      serverSearchNextOffset.value = page.nextOffset;
    } catch {
      if (requestId !== searchRequestId) return;
      serverSearchResults.value = null;
      serverSearchTotal.value = 0;
      serverSearchHasMore.value = false;
      serverSearchNextOffset.value = null;
    } finally {
      if (requestId === searchRequestId) isSearchingConversations.value = false;
    }
  }

  function refresh() {
    const keyword = searchQuery.value.trim();
    if (keyword.length < MIN_SEARCH_LENGTH) return;
    if (searchTimer) clearTimeout(searchTimer);
    const requestId = ++searchRequestId;
    void runServerSearch(keyword, requestId);
  }

  watch([searchQuery, () => getFilters().filter, () => getFilters().groupId], ([value]) => {
    if (searchTimer) clearTimeout(searchTimer);
    const keyword = value.trim();
    serverSearchHasMore.value = false;
    serverSearchNextOffset.value = null;
    isLoadingMoreSearch.value = false;

    if (keyword.length < MIN_SEARCH_LENGTH) {
      searchRequestId += 1;
      serverSearchResults.value = null;
      serverSearchTotal.value = 0;
      isSearchingConversations.value = false;
      return;
    }

    const requestId = ++searchRequestId;
    searchTimer = setTimeout(() => void runServerSearch(keyword, requestId), SEARCH_DEBOUNCE_MS);
  });

  async function loadMore() {
    const offset = serverSearchNextOffset.value;
    const keyword = searchQuery.value.trim();
    if (
      offset === null ||
      keyword.length < MIN_SEARCH_LENGTH ||
      isLoadingMoreSearch.value ||
      isSearchingConversations.value
    )
      return;

    const requestId = searchRequestId;
    isLoadingMoreSearch.value = true;
    try {
      const filters = getFilters();
      const page = await searchConversations(keyword, {
        offset,
        limit: SEARCH_PAGE_SIZE,
        filter: filters.filter,
        groupId: filters.groupId
      });
      if (requestId !== searchRequestId) return;
      const knownIds = new Set((serverSearchResults.value ?? []).map((item) => item.id));
      serverSearchResults.value = [
        ...(serverSearchResults.value ?? []),
        ...page.conversations.filter((item) => !knownIds.has(item.id))
      ];
      serverSearchTotal.value = page.total;
      serverSearchHasMore.value = page.hasMore;
      serverSearchNextOffset.value = page.nextOffset;
    } catch {
      // Keep the current result page; the next click can retry.
    } finally {
      if (requestId === searchRequestId) isLoadingMoreSearch.value = false;
    }
  }

  function removeByIds(ids: string[]) {
    if (!serverSearchResults.value || !ids.length) return;
    const removed = new Set(ids);
    serverSearchResults.value = serverSearchResults.value.filter((item) => !removed.has(item.id));
    serverSearchTotal.value = Math.max(0, serverSearchTotal.value - ids.length);
  }

  function clear() {
    searchQuery.value = "";
  }

  onScopeDispose(() => {
    if (searchTimer) clearTimeout(searchTimer);
  });

  return {
    searchQuery,
    serverSearchResults,
    serverSearchTotal,
    serverSearchHasMore,
    serverSearchNextOffset,
    isSearchingConversations,
    isLoadingMoreSearch,
    isServerSearchActive,
    refresh,
    loadMore,
    removeByIds,
    clear
  };
}
