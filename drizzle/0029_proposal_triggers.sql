-- 017: a proposal about a deleted record goes with it, whatever deleted it.
CREATE FUNCTION ocean_proposal_subject_erase() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM ocean_proposal WHERE subject_id = OLD.id;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER ocean_proposal_subject_erase AFTER DELETE ON person FOR EACH ROW EXECUTE FUNCTION ocean_proposal_subject_erase();
--> statement-breakpoint
CREATE TRIGGER ocean_proposal_subject_erase AFTER DELETE ON company FOR EACH ROW EXECUTE FUNCTION ocean_proposal_subject_erase();
--> statement-breakpoint
CREATE TRIGGER ocean_proposal_subject_erase AFTER DELETE ON deal FOR EACH ROW EXECUTE FUNCTION ocean_proposal_subject_erase();
--> statement-breakpoint
-- 017 (K24): nothing a revoked key proposed waits any longer, however it was revoked.
CREATE FUNCTION ocean_proposal_key_revoked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE ocean_proposal SET state = 'expired', params = '{}', decided_at = now(), error_code = 'key_revoked'
    WHERE source = 'mcp' AND source_id = NEW.id AND state = 'pending';
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER ocean_proposal_key_revoked AFTER UPDATE OF revoked_at ON api_key FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL) EXECUTE FUNCTION ocean_proposal_key_revoked();
