-- Departamento del producto, como en SICAR. Vacío es «SIN DEFINIR».
ALTER TABLE products ADD COLUMN department text NOT NULL DEFAULT '';
