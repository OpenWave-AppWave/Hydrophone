-- 017: deleting a person or company deletes the tokens AI clients know them by, whatever deleted it.
CREATE FUNCTION pii_token_erase() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM pii_token WHERE token IN (SELECT token FROM pii_token_ref WHERE subject = OLD.id::text);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER pii_token_erase AFTER DELETE ON person FOR EACH ROW EXECUTE FUNCTION pii_token_erase();
--> statement-breakpoint
CREATE TRIGGER pii_token_erase AFTER DELETE ON company FOR EACH ROW EXECUTE FUNCTION pii_token_erase();
