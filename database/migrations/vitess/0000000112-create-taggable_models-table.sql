-- qb:generated
CREATE TABLE IF NOT EXISTS `taggable_models` (
  `id` bigint PRIMARY KEY auto_increment,
  `taggable_id` bigint not null,
  `tag_id` bigint not null REFERENCES `tags`(`id`),
  `taggable_type` varchar(255) not null default 'posts',
  `created_at` datetime not null default CURRENT_TIMESTAMP,
  `updated_at` datetime
);
CREATE UNIQUE INDEX `taggable_models_tag_id_taggable_id_taggable_type_unique` ON `taggable_models` (`tag_id`, `taggable_id`, `taggable_type`);
