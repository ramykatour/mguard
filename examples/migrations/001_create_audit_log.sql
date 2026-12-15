-- A new table: nothing to lock.
CREATE TABLE audit_log (
  id BIGINT NOT NULL AUTO_INCREMENT,
  actor_id INT NOT NULL,
  action VARCHAR(64) NOT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB;
