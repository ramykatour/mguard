-- Adding a column at the end of the table: instant on MySQL 8.0.12+.
ALTER TABLE users ADD COLUMN email_verified TINYINT(1) NOT NULL DEFAULT 0;
