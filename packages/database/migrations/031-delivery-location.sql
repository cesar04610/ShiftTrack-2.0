-- Optional point on the map that the customer shares so the house is easier to find.
ALTER TABLE delivery_orders
  ADD COLUMN latitude double precision,
  ADD COLUMN longitude double precision,
  -- Radius in metres in which the phone says it is.
  ADD COLUMN location_accuracy_m integer,
  ADD CONSTRAINT delivery_orders_location CHECK (
    (latitude IS NULL AND longitude IS NULL AND location_accuracy_m IS NULL)
    OR (latitude IS NOT NULL AND longitude IS NOT NULL AND location_accuracy_m IS NOT NULL
        AND latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180 AND location_accuracy_m >= 0)
  );
