-- What voice notes on other records had proposed about people and companies deleted before `forgetInProposals` (notes.ts).
DELETE FROM voice_proposal v WHERE v.kind IN ('create_person', 'update_person') AND ((v.target_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM person p WHERE p.id = v.target_id)) OR (v.result_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM person p WHERE p.id = v.result_id)));
--> statement-breakpoint
DELETE FROM voice_proposal v WHERE v.kind IN ('create_company', 'update_company') AND ((v.target_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM company c WHERE c.id = v.target_id)) OR (v.result_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM company c WHERE c.id = v.result_id)));
--> statement-breakpoint
-- Names of records that are gone: a label's key is the record's id.
UPDATE voice_proposal v SET payload = jsonb_set(v.payload, '{labels}', (
  SELECT coalesce(jsonb_object_agg(l.key, l.value), '{}') FROM jsonb_each(v.payload -> 'labels') l
  WHERE l.key !~ '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    OR EXISTS (SELECT 1 FROM person WHERE id::text = split_part(l.key, ':', -1)) OR EXISTS (SELECT 1 FROM company WHERE id::text = split_part(l.key, ':', -1))
    OR EXISTS (SELECT 1 FROM deal WHERE id::text = split_part(l.key, ':', -1)) OR EXISTS (SELECT 1 FROM pipeline_stage WHERE id::text = split_part(l.key, ':', -1))))
WHERE jsonb_typeof(v.payload -> 'labels') = 'object' AND v.payload -> 'labels' <> '{}';
--> statement-breakpoint
-- The same in the lists of matches; an option of a new record of the set ("#0") stays.
UPDATE voice_proposal v SET candidates = (
  SELECT jsonb_object_agg(c.key, jsonb_set(c.value, '{options}', coalesce((
    SELECT jsonb_agg(o) FROM jsonb_array_elements(c.value -> 'options') o
    WHERE o ->> 'id' !~ '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      OR EXISTS (SELECT 1 FROM person WHERE id::text = split_part(o ->> 'id', ':', -1)) OR EXISTS (SELECT 1 FROM company WHERE id::text = split_part(o ->> 'id', ':', -1))
      OR EXISTS (SELECT 1 FROM deal WHERE id::text = split_part(o ->> 'id', ':', -1))), '[]')))
  FROM jsonb_each(v.candidates) c)
WHERE jsonb_typeof(v.candidates) = 'object' AND v.candidates <> '{}';
--> statement-breakpoint
-- Whose names an analysis was given: the contact, their company and the labelled speakers of the notes it read.
UPDATE note a SET insight = a.insight || jsonb_build_object('named', coalesce((
  SELECT jsonb_agg(DISTINCT x.id) FROM (
    SELECT d.person_id::text AS id FROM deal d WHERE d.id = a.deal_id AND d.person_id IS NOT NULL
    UNION SELECT d.company_id::text FROM deal d WHERE d.id = a.deal_id AND d.company_id IS NOT NULL
    UNION SELECT p.company_id::text FROM person p WHERE p.id = a.person_id AND p.company_id IS NOT NULL
    UNION SELECT l.value ->> 'personId' FROM note s, jsonb_each(CASE WHEN jsonb_typeof(s.diarization -> 'labels') = 'object' THEN s.diarization -> 'labels' ELSE '{}' END) l
      WHERE a.insight -> 'sources' ? s.id::text AND l.value ->> 'personId' IS NOT NULL) x), '[]'))
WHERE a.kind = 'analysis' AND a.insight IS NOT NULL;
