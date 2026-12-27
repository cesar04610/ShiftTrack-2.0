-- Precios de mayoreo (precios 2, 3 y 4 de SICAR): hasta tres pares [unidades en milésimas, precio en
-- centavos con impuestos], de menos a más unidades. Al vender esa cantidad o más de un producto,
-- todo el renglón se cobra a ese precio.
ALTER TABLE products ADD COLUMN wholesale jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(wholesale)='array');
