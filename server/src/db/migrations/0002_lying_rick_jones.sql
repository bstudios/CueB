CREATE TABLE `hotkeys` (
	`hotkeys.id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`hotkeys.key` text NOT NULL,
	`hotkeys.action` text NOT NULL,
	`devices.id` integer,
	FOREIGN KEY (`devices.id`) REFERENCES `devices`(`devices.id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `hotkeys_hotkeys.key_unique` ON `hotkeys` (`hotkeys.key`);