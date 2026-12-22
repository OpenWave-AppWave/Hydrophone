-- 017 (FR-049): a deleted recording is reported like a person or a deal, by ids; other entries are not.
CREATE OR REPLACE FUNCTION external_ref_erase() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- The links before the queue, in one order with a deletion reported from there and with connecting again.
  PERFORM 1 FROM external_ref WHERE local_type = TG_ARGV[0] AND local_id = OLD.id FOR UPDATE;
  IF FOUND THEN
    DELETE FROM ocean_outbox WHERE subject_id = OLD.id::text;
    INSERT INTO ocean_outbox (connection_id, type, subject_type, subject_id, params, occurred_at, next_attempt_at)
    SELECT r.connection_id, 'record.erased', CASE TG_ARGV[0] WHEN 'note' THEN 'recording' ELSE TG_ARGV[0] END, OLD.id::text,
      jsonb_build_object('peer', jsonb_build_object('type', CASE WHEN r.remote_type = 'recording' THEN 'recording' WHEN c.app = 'mailocean' THEN 'contact' ELSE 'lead' END, 'id', r.remote_id)), clock_timestamp(), clock_timestamp()
    FROM external_ref r JOIN app_connection c ON c.id = r.connection_id
    WHERE r.local_type = TG_ARGV[0] AND r.local_id = OLD.id AND r.erased_at IS NULL AND r.status->>'erasedBy' IS DISTINCT FROM 'remote'
      AND (TG_ARGV[0] <> 'note' OR r.remote_type = 'recording');
    UPDATE external_ref SET erased_at = now(), url = NULL, status = NULL, status_at = NULL
    WHERE local_type = TG_ARGV[0] AND local_id = OLD.id AND erased_at IS NULL;
  END IF;
  DELETE FROM ocean_inbox WHERE result->>'id' = OLD.id::text OR (TG_ARGV[0] <> 'note' AND result->TG_ARGV[0]->>'id' = OLD.id::text);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION ocean_proposal_subject_erase() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM ocean_proposal WHERE subject_id = OLD.id AND kind NOT IN ('erase_person', 'erase_recording');
  UPDATE ocean_proposal SET state = 'expired', error_code = 'deleted', decided_at = now() WHERE subject_id = OLD.id AND state = 'pending';
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER ocean_proposal_subject_erase AFTER DELETE ON note FOR EACH ROW WHEN (OLD.kind = 'recording') EXECUTE FUNCTION ocean_proposal_subject_erase();
