-- Impuestos y compra por caja en la captura de tickets de proveedores.
-- IVA e IEPS de cada producto: columnas IMPUESTO e IMP IEPS del catálogo de SICAR (las mismas que
-- ya se usaban para el precio al público). Falso hasta volver a importar el catálogo.
ALTER TABLE products ADD COLUMN vat boolean NOT NULL DEFAULT false;
ALTER TABLE products ADD COLUMN ieps boolean NOT NULL DEFAULT false;
-- Piezas que trae la caja con que lo vende el proveedor (1 si no viene en caja) y si el precio de
-- compra es por caja o por pieza. Las importaciones de SICAR no los cambian.
ALTER TABLE products ADD COLUMN pack_pieces integer NOT NULL DEFAULT 1 CHECK(pack_pieces BETWEEN 1 AND 10000);
ALTER TABLE products ADD COLUMN cost_per_pack boolean NOT NULL DEFAULT false;
-- Casillas «con IVA» y «con IEPS» del ticket: los precios de compra se comparan con impuestos.
ALTER TABLE ticket_captures ADD COLUMN with_vat boolean NOT NULL DEFAULT false;
ALTER TABLE ticket_captures ADD COLUMN with_ieps boolean NOT NULL DEFAULT false;
-- Cómo se capturó cada renglón: impuestos del producto, caja y si se contó en cajas.
-- quantity_milli sigue siendo en piezas (o kilos), lo que entra al inventario.
ALTER TABLE ticket_capture_items ADD COLUMN vat boolean NOT NULL DEFAULT false;
ALTER TABLE ticket_capture_items ADD COLUMN ieps boolean NOT NULL DEFAULT false;
ALTER TABLE ticket_capture_items ADD COLUMN pack_pieces integer NOT NULL DEFAULT 1 CHECK(pack_pieces BETWEEN 1 AND 10000);
ALTER TABLE ticket_capture_items ADD COLUMN cost_per_pack boolean NOT NULL DEFAULT false;
ALTER TABLE ticket_capture_items ADD COLUMN in_boxes boolean NOT NULL DEFAULT false;
-- Importe del renglón en milésimas de peso, con los impuestos que se aplicaron.
ALTER TABLE ticket_capture_items ADD COLUMN total_mills bigint;
