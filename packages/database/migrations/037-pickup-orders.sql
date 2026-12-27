-- El cliente puede pasar por su pedido a la tienda: va sin dirección (vacía) y sin costo de envío.
ALTER TABLE delivery_orders
  ADD COLUMN pickup boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT delivery_orders_pickup CHECK (NOT pickup OR (fee_cents = 0 AND latitude IS NULL));
-- «system»: el pedido que nadie recogió se cancela solo al terminar el día.
ALTER TABLE delivery_order_events DROP CONSTRAINT delivery_order_events_actor_check;
ALTER TABLE delivery_order_events ADD CONSTRAINT delivery_order_events_actor_check
  CHECK (actor IN ('customer','store','courier','system'));
