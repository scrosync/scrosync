-- External KMS key ids/ARNs are longer than local key ids.
ALTER TABLE user_data_keys ALTER COLUMN kek_id TYPE VARCHAR(512);
