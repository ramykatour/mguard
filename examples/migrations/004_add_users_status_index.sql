-- A secondary index is built online, but it reads the whole table.
CREATE INDEX idx_users_status ON users (status);
