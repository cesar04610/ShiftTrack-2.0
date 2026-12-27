-- Foto del producto: la toma la tienda y la ve el cliente al pedir. El archivo vive en el volumen de
-- fotografías, en products/<sucursal>/<photo_id>; no caduca. Cambiar la foto cambia este identificador.
-- No mueve updated_at ni la versión del catálogo: las cajas no lo descargan de nuevo por una foto.
ALTER TABLE products ADD COLUMN photo_id uuid;
