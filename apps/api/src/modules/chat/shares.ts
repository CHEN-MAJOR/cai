import { createHash } from "node:crypto";

export function hashShareToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function buildSharedMessagePath<
  T extends { id: string; parentMessageId: string | null; variantIndex: number; createdAt: Date }
>(messages: T[]): T[] {
  if (!messages.length) return [];
  if (!messages.some((message) => message.parentMessageId)) return messages;
  const byId = new Map(messages.map((message) => [message.id, message]));
  const children = new Map<string, T[]>();
  for (const message of messages) {
    const key = message.parentMessageId ?? "__root__";
    const group = children.get(key) ?? [];
    group.push(message);
    children.set(key, group);
  }
  for (const group of children.values()) {
    group.sort(
      (left, right) => left.variantIndex - right.variantIndex || left.createdAt.getTime() - right.createdAt.getTime()
    );
  }
  const roots = messages.filter((message) => !message.parentMessageId || !byId.has(message.parentMessageId));
  if (!roots.length) return messages;
  const buildPath = (root: T) => {
    const path: T[] = [];
    const seen = new Set<string>();
    let current: T | undefined = root;
    while (current) {
      if (seen.has(current.id)) break;
      seen.add(current.id);
      path.push(current);
      const options = children.get(current.id);
      current = options?.at(-1);
    }
    return path;
  };
  return roots.map(buildPath).reduce((best, path) => {
    if (!best.length) return path;
    if (!path.length) return best;
    return path[path.length - 1]!.createdAt.getTime() >= best[best.length - 1]!.createdAt.getTime() ? path : best;
  }, [] as T[]);
}
