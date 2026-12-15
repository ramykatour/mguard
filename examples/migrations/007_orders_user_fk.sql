-- Adding a foreign key with foreign_key_checks=1 cannot be done online.
ALTER TABLE orders ADD CONSTRAINT fk_orders_user FOREIGN KEY (user_id) REFERENCES users (id);
