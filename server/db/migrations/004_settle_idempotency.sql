-- WP-08：结账幂等键与开台幂等键分离，避免占用 orders.idempotency_key。
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS settle_idempotency_key VARCHAR(64) NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_settle_idempotency
  ON orders(settle_idempotency_key)
  WHERE settle_idempotency_key IS NOT NULL;
