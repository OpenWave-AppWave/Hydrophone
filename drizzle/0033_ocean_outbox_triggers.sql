-- 017 (FR-020, FR-021): a changed deal that another app sent is reported to it, whatever part of the app changed it. The
-- report waits 60 seconds after the last change and takes in the changes made meanwhile. Either argument may be null: all
-- links of a deal, or all deals of a connection (after connecting again, K14).
CREATE FUNCTION ocean_queue_status(for_deal uuid, for_connection uuid, wait interval) RETURNS void LANGUAGE sql AS $$
  INSERT INTO ocean_outbox (connection_id, type, subject_type, subject_id, occurred_at, not_before, next_attempt_at)
  SELECT r.connection_id, 'record.status', 'deal', r.local_id::text, clock_timestamp(), clock_timestamp() + wait, clock_timestamp()
  FROM external_ref r JOIN app_connection c ON c.id = r.connection_id AND c.state = 'active'
  WHERE r.local_type = 'deal' AND r.erased_at IS NULL AND r.status->>'erasedBy' IS DISTINCT FROM 'remote'
    AND (for_deal IS NULL OR r.local_id = for_deal) AND (for_connection IS NULL OR r.connection_id = for_connection)
    AND (for_deal IS NOT NULL OR for_connection IS NOT NULL)
  ON CONFLICT (connection_id, subject_id) WHERE type = 'record.status' AND state = 'pending' AND attempts = 0
  DO UPDATE SET occurred_at = excluded.occurred_at, not_before = excluded.not_before;
$$;
--> statement-breakpoint
CREATE FUNCTION deal_status_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ocean_queue_status(NEW.id, NULL, interval '60 seconds');
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER deal_status_outbox AFTER UPDATE OF stage_id, amount_minor, currency, closed_at ON deal FOR EACH ROW
  WHEN ((OLD.stage_id, OLD.amount_minor, OLD.currency, OLD.closed_at) IS DISTINCT FROM (NEW.stage_id, NEW.amount_minor, NEW.currency, NEW.closed_at))
  EXECUTE FUNCTION deal_status_outbox();
--> statement-breakpoint
-- 017 (FR-024): the app a deleted person or deal came from hears of it by ids alone, unless it deleted them first
-- (`erasedBy`). For an app that is disconnected it waits until they are connected again. What still waited to be said
-- about the deal is dropped.
CREATE OR REPLACE FUNCTION external_ref_erase() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_ARGV[0] <> 'note' THEN
    -- The links before the queue, in one order with a deletion reported from there and with connecting again.
    PERFORM 1 FROM external_ref WHERE local_type = TG_ARGV[0] AND local_id = OLD.id FOR UPDATE;
    DELETE FROM ocean_outbox WHERE subject_id = OLD.id::text;
    INSERT INTO ocean_outbox (connection_id, type, subject_type, subject_id, params, occurred_at, next_attempt_at)
    SELECT r.connection_id, 'record.erased', TG_ARGV[0], OLD.id::text,
      jsonb_build_object('peer', jsonb_build_object('type', CASE c.app WHEN 'mailocean' THEN 'contact' ELSE 'lead' END, 'id', r.remote_id)), clock_timestamp(), clock_timestamp()
    FROM external_ref r JOIN app_connection c ON c.id = r.connection_id
    WHERE r.local_type = TG_ARGV[0] AND r.local_id = OLD.id AND r.erased_at IS NULL AND r.status->>'erasedBy' IS DISTINCT FROM 'remote';
  END IF;
  UPDATE external_ref SET erased_at = now(), url = NULL, status = NULL, status_at = NULL
  WHERE local_type = TG_ARGV[0] AND local_id = OLD.id AND erased_at IS NULL;
  DELETE FROM ocean_inbox WHERE result->>'id' = OLD.id::text OR (TG_ARGV[0] <> 'note' AND result->TG_ARGV[0]->>'id' = OLD.id::text);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- 017 (FR-025): the decision about a person deleted in another app stays, by ids, also when it was to delete them here;
-- one nobody made before the person went is no longer asked.
CREATE OR REPLACE FUNCTION ocean_proposal_subject_erase() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM ocean_proposal WHERE subject_id = OLD.id AND kind <> 'erase_person';
  UPDATE ocean_proposal SET state = 'expired', error_code = 'deleted', decided_at = now() WHERE subject_id = OLD.id AND state = 'pending';
  RETURN NULL;
END;
$$;
