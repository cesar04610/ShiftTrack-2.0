-- Alta, modificación y baja de productos desde Mostrador. kept_claves guarda, en minúsculas, las
-- claves que ha tenido un producto tocado a mano: la importación de SICAR no lo cambia, no lo da de
-- baja, no lo revive y no vuelve a crear esas claves. NULL cuando el producto solo viene de SICAR.
ALTER TABLE products ADD COLUMN kept_claves text[];
