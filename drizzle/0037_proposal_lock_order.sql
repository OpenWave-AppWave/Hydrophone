-- 017: deleting a record and ending an AI client both change several waiting proposals. Both lock them in the order of
-- ids first, or each could hold what the other waits for (team.ts `revokeKeysOf` does the same for all of a member's).
CREATE OR REPLACE FUNCTION ocean_proposal_subject_erase() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM ocean_proposal WHERE subject_id = OLD.id ORDER BY id FOR UPDATE;
  DELETE FROM ocean_proposal WHERE subject_id = OLD.id AND kind NOT IN ('erase_person', 'erase_recording');
  UPDATE ocean_proposal SET state = 'expired', error_code = 'deleted', decided_at = now() WHERE subject_id = OLD.id AND state = 'pending';
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION ocean_proposal_key_revoked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM ocean_proposal WHERE source = 'mcp' AND source_id = NEW.id AND state = 'pending' ORDER BY id FOR UPDATE;
  UPDATE ocean_proposal SET state = 'expired', params = '{}', decided_at = now(), error_code = 'key_revoked'
    WHERE source = 'mcp' AND source_id = NEW.id AND state = 'pending';
  RETURN NULL;
END;
$$;
