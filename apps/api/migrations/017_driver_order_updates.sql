CREATE TABLE driver_order_updates (
 driver_id int NOT NULL REFERENCES accounts,
 order_id int NOT NULL REFERENCES orders,
 team_id int NOT NULL REFERENCES teams,
 date date NOT NULL,
 version int NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(driver_id,order_id)
);
CREATE INDEX driver_order_updates_day ON driver_order_updates(driver_id,team_id,date);
