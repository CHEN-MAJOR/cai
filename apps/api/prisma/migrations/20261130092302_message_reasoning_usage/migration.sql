-- AlterTable
ALTER TABLE `Message` ADD COLUMN `aiModel` VARCHAR(120) NULL,
    ADD COLUMN `aiProvider` VARCHAR(40) NULL,
    ADD COLUMN `completionTokens` INTEGER NULL,
    ADD COLUMN `promptTokens` INTEGER NULL,
    ADD COLUMN `reasoningContent` LONGTEXT NULL,
    ADD COLUMN `totalTokens` INTEGER NULL;
