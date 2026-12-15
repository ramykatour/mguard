-- Widening a VARCHAR inside the same length-byte class: metadata only.
ALTER TABLE orders MODIFY COLUMN note VARCHAR(500) DEFAULT NULL;
