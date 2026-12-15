-- "INPLACE must be safer than the default", said the author.
ALTER TABLE users ADD COLUMN email_verified TINYINT(1) NOT NULL DEFAULT 0, ALGORITHM=INPLACE;
