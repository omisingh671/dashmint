ALTER TABLE `dashboard_pages`
    ADD COLUMN `isPublished` BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE `dashboard_recommendations` (
    `id` VARCHAR(191) NOT NULL,
    `dashboardId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(24) NOT NULL,
    `status` VARCHAR(24) NOT NULL DEFAULT 'pending',
    `source` VARCHAR(32) NOT NULL DEFAULT 'deterministic',
    `pageName` VARCHAR(80) NOT NULL,
    `title` VARCHAR(120) NOT NULL,
    `purpose` TEXT NOT NULL,
    `calculation` TEXT NOT NULL,
    `assumptions` TEXT NULL,
    `confidence` DOUBLE NOT NULL DEFAULT 0.75,
    `specJson` JSON NOT NULL,
    `validationStatus` VARCHAR(24) NOT NULL DEFAULT 'unverified',
    `validationNote` TEXT NULL,
    `reviewedById` VARCHAR(191) NULL,
    `reviewedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`),
    INDEX `dashboard_recommendations_dashboardId_status_idx` (`dashboardId`, `status`),
    CONSTRAINT `dashboard_recommendations_dashboardId_fkey` FOREIGN KEY (`dashboardId`) REFERENCES `dashboards` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
