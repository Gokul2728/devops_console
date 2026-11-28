CREATE TABLE `provider_connections` (
  `user_id` text NOT NULL,
  `provider` text NOT NULL,
  `connection_id` text NOT NULL,
  `ciphertext` text NOT NULL,
  `checked_at` text NOT NULL,
  `resource_count` integer NOT NULL,
  PRIMARY KEY(`user_id`, `provider`)
);
