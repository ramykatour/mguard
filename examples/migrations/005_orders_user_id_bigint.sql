-- The one that freezes the shop: a type change copies the table.
ALTER TABLE orders MODIFY COLUMN user_id BIGINT NOT NULL;
