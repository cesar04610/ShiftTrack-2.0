-- Las fotos de productos también se guardan en Google Drive, después de cada respaldo de la base.
-- Van aparte del archivo cifrado: una foto que ya está en Drive no se vuelve a subir.
ALTER TABLE backup_runs
 ADD COLUMN photos_status text CHECK (photos_status IN ('running','ok','failed')),
 ADD COLUMN photos_total integer,
 ADD COLUMN photos_error text,
 ADD COLUMN photos_at timestamptz;
