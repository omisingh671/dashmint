CREATE TABLE `sql_template_revisions` (
    `id` VARCHAR(191) NOT NULL,
    `dataSourceId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `revision` INTEGER NOT NULL,
    `statement` TEXT NOT NULL,
    `parameters` JSON NOT NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`),
    UNIQUE INDEX `sql_template_revisions_dataSourceId_name_revision_key` (`dataSourceId`, `name`, `revision`),
    CONSTRAINT `sql_template_revisions_dataSourceId_fkey` FOREIGN KEY (`dataSourceId`) REFERENCES `data_sources` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
