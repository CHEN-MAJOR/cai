-- AlterTable
ALTER TABLE `KnowledgeChunk` ADD COLUMN `embedding` JSON NULL,
    ADD COLUMN `embeddingModel` VARCHAR(120) NULL;
