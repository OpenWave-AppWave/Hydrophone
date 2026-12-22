-- 017: deleting a person, deal or note also deletes the stored answers of the requests that made it (their fingerprints
-- were made from the data being erased).
CREATE OR REPLACE FUNCTION external_ref_erase() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE external_ref SET erased_at = now(), url = NULL, status = NULL, status_at = NULL
  WHERE local_type = TG_ARGV[0] AND local_id = OLD.id AND erased_at IS NULL;
  DELETE FROM ocean_inbox WHERE result->>'id' = OLD.id::text;
  RETURN NULL;
END;
$$;
