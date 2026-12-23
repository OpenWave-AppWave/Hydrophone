-- What a request or an event made keeps a marker without content when it is deleted, so a late repeat is refused instead
-- of making it again (0025 deleted the whole row).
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
  UPDATE ocean_inbox SET request_hash = '', status = 409, result = '{"code":"erased_here"}'
  WHERE result->>'id' = OLD.id::text OR (TG_ARGV[0] <> 'note' AND result->TG_ARGV[0]->>'id' = OLD.id::text);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- A device may still hold a voice note whose upload answer was lost, and send it again after it was deleted here.
-- Removed with the other rows after 90 days.
CREATE FUNCTION note_deleted_marker() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO ocean_inbox (source_id, event_id, type, request_hash, status) VALUES (OLD.client_id, 'note_deleted', 'voice_note', '', 409) ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER note_deleted_marker AFTER DELETE ON note FOR EACH ROW WHEN (OLD.client_id IS NOT NULL) EXECUTE FUNCTION note_deleted_marker();
