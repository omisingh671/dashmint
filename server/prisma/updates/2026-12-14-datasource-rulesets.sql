ALTER TABLE `data_sources`
  ADD COLUMN `domainContext` LONGTEXT NULL,
  ADD COLUMN `rulesetJson` JSON NULL;
