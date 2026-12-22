-- 017: a deleted person, deal or note leaves its links to other apps as markers without content, whatever deleted it.
CREATE FUNCTION external_ref_erase() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE external_ref SET erased_at = now(), url = NULL, status = NULL, status_at = NULL
  WHERE local_type = TG_ARGV[0] AND local_id = OLD.id AND erased_at IS NULL;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER external_ref_erase AFTER DELETE ON person FOR EACH ROW EXECUTE FUNCTION external_ref_erase('person');
--> statement-breakpoint
CREATE TRIGGER external_ref_erase AFTER DELETE ON deal FOR EACH ROW EXECUTE FUNCTION external_ref_erase('deal');
--> statement-breakpoint
CREATE TRIGGER external_ref_erase AFTER DELETE ON note FOR EACH ROW EXECUTE FUNCTION external_ref_erase('note');
