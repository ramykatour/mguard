-- Same change, no algorithm pinned: MySQL uses the instant path.
ALTER TABLE users ADD COLUMN email_verified TINYINT(1) NOT NULL DEFAULT 0;
