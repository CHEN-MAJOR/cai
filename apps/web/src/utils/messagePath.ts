import type { ChatMessage } from "@cai/shared";

export function parentKey(id: string | null | undefined) {
  return id ?? "__root__";
}

export function buildActivePath(
  all: ChatMessage[],
  selections: Record<string, string>
): ChatMessage[] {
  if (!all.length) return [];
  if (!all.some((item) => item.parentMessageId)) return all;

  const byId = new Map(all.map((message) => [message.id, message]));
  const children = new Map<string, ChatMessage[]>();
  for (const message of all) {
    const key = parentKey(message.parentMessageId);
    const group = children.get(key) ?? [];
    group.push(message);
    children.set(key, group);
  }
  for (const group of children.values()) {
    group.sort((left, right) => left.variantIndex - right.variantIndex || left.createdAt.localeCompare(right.createdAt));
  }

  const roots = all.filter(
    (message) => !message.parentMessageId || !byId.has(message.parentMessageId)
  );
  if (!roots.length) return all;

  const buildPath = (root: ChatMessage) => {
    const path: ChatMessage[] = [];
    const seen = new Set<string>();
    let current: ChatMessage | undefined = root;
    while (current) {
      if (seen.has(current.id)) break;
      seen.add(current.id);
      path.push(current);
      const currentId: string = current.id;
      const options = children.get(parentKey(currentId));
      if (!options?.length) break;
      current = options.find((item) => item.id === selections[parentKey(currentId)]) ?? options.at(-1);
    }
    return path;
  };

  return roots
    .map(buildPath)
    .reduce((best, path) => {
      if (!best.length) return path;
      if (!path.length) return best;
      return path[path.length - 1]!.createdAt >= best[best.length - 1]!.createdAt ? path : best;
    }, [] as ChatMessage[]);
}
