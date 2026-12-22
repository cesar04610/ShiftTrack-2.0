-- Categoría del producto, como en SICAR. Vacía es «SIN DEFINIR».
ALTER TABLE products ADD COLUMN category text NOT NULL DEFAULT '';
