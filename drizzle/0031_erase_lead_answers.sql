-- 017: the stored answer to a lead names its person and deal inside; deleting either deletes the answer too.
CREATE OR REPLACE FUNCTION external_ref_erase() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE external_ref SET erased_at = now(), url = NULL, status = NULL, status_at = NULL
  WHERE local_type = TG_ARGV[0] AND local_id = OLD.id AND erased_at IS NULL;
  DELETE FROM ocean_inbox WHERE result->>'id' = OLD.id::text OR (TG_ARGV[0] <> 'note' AND result->TG_ARGV[0]->>'id' = OLD.id::text);
  RETURN NULL;
END;
$$;
