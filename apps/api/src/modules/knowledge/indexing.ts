import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { embedTexts, getEmbeddingConfig } from "./embedding.js";

export async function indexDocument(documentId: string) {
  const document = await prisma.knowledgeDocument.findUnique({
    where: { id: documentId },
    select: { id: true, knowledgeBaseId: true }
  });
  if (!document) return { embedded: 0, model: null };

  const config = getEmbeddingConfig();
  if (!config || config.maxChunks <= 0) {
    await prisma.knowledgeDocument.updateMany({
      where: { id: document.id },
      data: { status: "READY" }
    });
    return { embedded: 0, model: null };
  }

  const chunks = await prisma.knowledgeChunk.findMany({
    where: { documentId: document.id, embeddingModel: null },
    orderBy: { chunkIndex: "asc" },
    take: config.maxChunks,
    select: { id: true, content: true }
  });

  if (!chunks.length) {
    await prisma.knowledgeDocument.updateMany({
      where: { id: document.id },
      data: { status: "READY" }
    });
    return { embedded: 0, model: config.model };
  }

  await prisma.knowledgeDocument.updateMany({
    where: { id: document.id },
    data: { status: "PROCESSING" }
  });

  try {
    const vectors = await embedTexts(chunks.map((chunk) => chunk.content));
    if (vectors.length !== chunks.length) {
      throw new Error("Embedding response count mismatch");
    }

    for (let start = 0; start < chunks.length; start += 20) {
      const batch = chunks.slice(start, start + 20);
      await prisma.$transaction(
        batch.map((chunk, index) =>
          prisma.knowledgeChunk.update({
            where: { id: chunk.id },
            data: {
              embedding: vectors[start + index] as unknown as Prisma.InputJsonValue,
              embeddingModel: config.model
            }
          })
        )
      );
    }

    await prisma.$transaction([
      prisma.knowledgeDocument.updateMany({
        where: { id: document.id },
        data: { status: "READY" }
      }),
      prisma.knowledgeBase.updateMany({
        where: { id: document.knowledgeBaseId },
        data: { updatedAt: new Date() }
      })
    ]);

    return { embedded: chunks.length, model: config.model };
  } catch (error) {
    await prisma.knowledgeDocument.updateMany({
      where: { id: document.id },
      data: { status: "FAILED" }
    });
    throw error;
  }
}
