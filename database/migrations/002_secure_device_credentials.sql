ALTER TABLE connected_devices ADD COLUMN IF NOT EXISTS credential_hash TEXT;
UPDATE connected_devices SET credential=NULL, credential_hash=NULL WHERE credential IS NOT NULL;
