import type { KnowledgeCitation } from "@cai/shared";
import { prisma } from "../../lib/prisma.js";
import { cosineSimilarity, embedQuery, getEmbeddingConfig } from "./embedding.js";

const MAX_CHUNKS = 5000;

export async function retrieveKnowledge(
  knowledgeBaseId: string,
  query: string,
  limit = 5
): Promise<KnowledgeCitation[]> {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return [];

  const chunks = await prisma.knowledgeChunk.findMany({
    where: { knowledgeBaseId },
    select: {
      documentId: true,
      content: true,
      embedding: true,
      document: { select: { name: true } }
    },
    orderBy: { createdAt: "asc" },
    take: MAX_CHUNKS
  });

  if (!chunks.length) return [];

  const tokens = tokenize(normalizedQuery);
  if (!tokens.length) return [];

  const normalizedChunks = chunks.map((chunk) => ({
    ...chunk,
    lower: chunk.content.toLowerCase(),
    vector: toVector(chunk.embedding)
  }));

  const documentFrequency = new Map<string, number>();
  for (const token of tokens) {
    let count = 0;
    for (const chunk of normalizedChunks) {
      if (chunk.lower.includes(token)) count += 1;
    }
    documentFrequency.set(token, count);
  }

  const keywordScores = normalizedChunks.map((chunk) => {
    let score = 0;
    for (const token of tokens) {
      const occurrences = countOccurrences(chunk.lower, token);
      if (!occurrences) continue;
      const df = documentFrequency.get(token) ?? 0;
      const idf = Math.log((normalizedChunks.length + 1) / (df + 1)) + 1;
      const weight = token.length > 1 ? 2 : 0.5;
      score += occurrences * idf * weight;
    }

    if (normalizedQuery.length > 1 && chunk.lower.includes(normalizedQuery)) {
      score += 6;
    }

    return score / (1 + Math.log10(1 + chunk.content.length / 800));
  });

  const config = getEmbeddingConfig();
  let semanticScores: number[] | null = null;
  if (config && config.maxChunks > 0 && normalizedChunks.some((chunk) => chunk.vector)) {
    const queryVector = await embedQuery(normalizedQuery).catch(() => null);
    if (queryVector) {
      semanticScores = normalizedChunks.map((chunk) =>
        chunk.vector ? Math.max(0, cosineSimilarity(queryVector, chunk.vector)) : 0
      );
    }
  }

  const maxKeyword = Math.max(1, ...keywordScores);
  const maxSemantic = semanticScores ? Math.max(1, ...semanticScores) : 1;

  return normalizedChunks
    .map((chunk, index) => ({
      ...chunk,
      score: semanticScores
        ? 0.65 * (semanticScores[index] / maxSemantic) +
          0.35 * (keywordScores[index] / maxKeyword)
        : keywordScores[index]
    }))
    .filter((chunk) => chunk.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, limit)
    .map((chunk, index) => ({
      index: index + 1,
      documentId: chunk.documentId,
      documentName: chunk.document.name,
      snippet: chunk.content.slice(0, 700),
      score: Math.round(chunk.score * 100) / 100
    }));
}

function tokenize(query: string) {
  const tokens = new Set<string>();

  for (const word of query.match(/[a-z0-9_]{2,}/g) ?? []) {
    tokens.add(word);
  }

  const chinese = query.replace(/[^\u4e00-\u9fff]/g, "");
  for (let index = 0; index < chinese.length - 1; index += 1) {
    tokens.add(chinese.slice(index, index + 2));
  }
  if (chinese.length === 1) tokens.add(chinese);
  if (chinese.length > 2 && chinese.length <= 8) tokens.add(chinese);

  return [...tokens];
}

function countOccurrences(text: string, token: string) {
  if (!token) return 0;
  let count = 0;
  let index = text.indexOf(token);
  while (index !== -1) {
    count += 1;
    index = text.indexOf(token, index + token.length);
  }
  return count;
}

function toVector(value: unknown): number[] | null {
  if (!Array.isArray(value) || !value.length) return null;
  return value.every((item) => typeof item === "number")
    ? value as number[]
    : null;
}
