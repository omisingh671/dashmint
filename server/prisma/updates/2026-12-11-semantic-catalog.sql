CREATE TABLE `semantic_profiles` (
    `id` VARCHAR(191) NOT NULL,
    `dataSourceId` VARCHAR(191) NOT NULL,
    `domain` VARCHAR(80) NOT NULL,
    `confidence` DOUBLE NOT NULL,
    `source` VARCHAR(32) NOT NULL,
    `fiscalStartMonth` INTEGER NOT NULL DEFAULT 1,
    `summaryJson` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`),
    UNIQUE INDEX `semantic_profiles_dataSourceId_key` (`dataSourceId`),
    CONSTRAINT `semantic_profiles_dataSourceId_fkey` FOREIGN KEY (`dataSourceId`) REFERENCES `data_sources` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `semantic_measure_drafts` (
    `id` VARCHAR(191) NOT NULL,
    `dataSourceId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `status` VARCHAR(24) NOT NULL DEFAULT 'draft',
    `source` VARCHAR(32) NOT NULL DEFAULT 'ai',
    `definition` JSON NOT NULL,
    `purpose` TEXT NOT NULL,
    `assumptions` TEXT NULL,
    `confidence` DOUBLE NULL,
    `observedValue` VARCHAR(80) NULL,
    `expectedValue` VARCHAR(80) NULL,
    `evidence` TEXT NULL,
    `reviewedById` VARCHAR(191) NULL,
    `reviewedAt` DATETIME(3) NULL,
    `approvedRevisionId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`),
    UNIQUE INDEX `semantic_measure_drafts_dataSourceId_name_key` (`dataSourceId`, `name`),
    CONSTRAINT `semantic_measure_drafts_dataSourceId_fkey` FOREIGN KEY (`dataSourceId`) REFERENCES `data_sources` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `semantic_dimensions` (
    `id` VARCHAR(191) NOT NULL,
    `dataSourceId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `description` TEXT NOT NULL,
    `role` VARCHAR(32) NOT NULL DEFAULT 'categorical',
    `table` VARCHAR(64) NOT NULL,
    `field` VARCHAR(64) NOT NULL,
    `hierarchyJson` JSON NULL,
    `fiscalStartMonth` INTEGER NOT NULL DEFAULT 1,
    `status` VARCHAR(24) NOT NULL DEFAULT 'draft',
    `source` VARCHAR(32) NOT NULL DEFAULT 'ai',
    `assumptions` TEXT NULL,
    `reviewedById` VARCHAR(191) NULL,
    `reviewedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`),
    UNIQUE INDEX `semantic_dimensions_dataSourceId_name_key` (`dataSourceId`, `name`),
    CONSTRAINT `semantic_dimensions_dataSourceId_fkey` FOREIGN KEY (`dataSourceId`) REFERENCES `data_sources` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
