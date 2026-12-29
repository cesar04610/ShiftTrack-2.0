-- Pieza o granel elegido a mano en Mostrador: la importación de SICAR lo respeta y sigue
-- actualizando lo demás del producto. NULL cuando nadie lo ha cambiado aquí.
ALTER TABLE products ADD COLUMN bulk_choice boolean;
