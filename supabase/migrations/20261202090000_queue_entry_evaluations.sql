BEGIN;
LOCK TABLE public.table_transient_data IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.table_transient_data) THEN
    RAISE EXCEPTION 'Submit or explicitly clear and sync existing practice drafts before migrating';
  END IF;
END $$;
ALTER TABLE public.daily_practice_queue
  ADD CONSTRAINT queue_entry_owner_tune_key UNIQUE (id, user_ref, repertoire_ref, tune_ref);
ALTER TABLE public.table_transient_data
  ADD COLUMN queue_entry_id uuid NOT NULL,
  DROP CONSTRAINT table_transient_data_pkey,
  ADD PRIMARY KEY (tune_id, user_id, repertoire_id, queue_entry_id),
  ADD CONSTRAINT draft_queue_entry_fk FOREIGN KEY (queue_entry_id, user_id, repertoire_id, tune_id)
    REFERENCES public.daily_practice_queue (id, user_ref, repertoire_ref, tune_ref);

-- This view has no queue context. Keep its output columns for existing readers.
CREATE OR REPLACE VIEW public.practice_list_staged WITH (security_invoker = true) AS
 SELECT tune.id,
    COALESCE(tune_override.title, tune.title) AS title,
    COALESCE(tune_override.type, tune.type) AS type,
    COALESCE(tune_override.structure, tune.structure) AS structure,
    COALESCE(tune_override.mode, tune.mode) AS mode,
    COALESCE(tune_override.incipit, tune.incipit) AS incipit,
    COALESCE(tune_override.genre, tune.genre) AS genre,
    tune.private_for,
    tune.deleted,
    repertoire_tune.learned,
    COALESCE(pr.goal, 'recall'::text) AS goal,
    repertoire_tune.scheduled,
    repertoire.user_ref,
    repertoire.repertoire_id AS playlist_id,
    instrument.instrument,
    repertoire_tune.deleted AS playlist_deleted,
    pr.state AS latest_state,
    pr.practiced AS latest_practiced,
    pr.quality AS latest_quality,
    pr.easiness AS latest_easiness,
    pr.difficulty AS latest_difficulty,
    pr.stability AS latest_stability,
    pr."interval" AS latest_interval,
    pr.step AS latest_step,
    pr.repetitions AS latest_repetitions,
    pr.due AS latest_due,
    pr.backup_practiced AS latest_backup_practiced,
    pr.goal AS latest_goal,
    pr.technique AS latest_technique,
    ( SELECT string_agg(tag_1.tag_text, ' '::text) AS string_agg
           FROM tag tag_1
          WHERE tag_1.tune_ref = tune.id AND tag_1.user_ref = repertoire.user_ref) AS tags,
    NULL::text AS purpose,
    NULL::text AS note_private,
    NULL::text AS note_public,
    NULL::text AS recall_eval,
    ( SELECT string_agg(note.note_text, ' '::text) AS string_agg
           FROM note
          WHERE note.tune_ref = tune.id AND note.user_ref = repertoire.user_ref) AS notes,
    ( SELECT ref.url
           FROM reference ref
          WHERE ref.tune_ref = tune.id AND ref.user_ref = repertoire.user_ref AND ref.favorite = true
         LIMIT 1) AS favorite_url,
        CASE
            WHEN tune_override.user_ref = repertoire.user_ref THEN 1
            ELSE 0
        END AS has_override,
        0 AS has_staged,
    COALESCE(tune_override.composer, tune.composer) AS composer,
    COALESCE(tune_override.artist, tune.artist) AS artist,
    COALESCE(tune_override.id_foreign, tune.id_foreign) AS id_foreign,
    COALESCE(tune_override.release_year, tune.release_year) AS release_year
   FROM tune
     LEFT JOIN repertoire_tune ON repertoire_tune.tune_ref = tune.id
     LEFT JOIN repertoire ON repertoire.repertoire_id = repertoire_tune.repertoire_ref
     LEFT JOIN tune_override ON tune_override.tune_ref = tune.id
     LEFT JOIN instrument ON instrument.id = repertoire.instrument_ref
     LEFT JOIN ( SELECT DISTINCT ON (pr_1.tune_ref, pr_1.repertoire_ref) pr_1.id,
            pr_1.repertoire_ref AS playlist_ref,
            pr_1.tune_ref,
            pr_1.practiced,
            pr_1.quality,
            pr_1.easiness,
            pr_1.difficulty,
            pr_1.stability,
            pr_1."interval",
            pr_1.step,
            pr_1.repetitions,
            pr_1.lapses,
            pr_1.elapsed_days,
            pr_1.state,
            pr_1.due,
            pr_1.backup_practiced,
            pr_1.goal,
            pr_1.technique,
            pr_1.sync_version,
            pr_1.last_modified_at,
            pr_1.device_id
           FROM practice_record pr_1
          ORDER BY pr_1.tune_ref, pr_1.repertoire_ref, pr_1.practiced DESC NULLS LAST, pr_1.last_modified_at DESC NULLS LAST, pr_1.id DESC) pr ON pr.tune_ref = tune.id AND pr.playlist_ref = repertoire_tune.repertoire_ref
  WHERE tune_override.user_ref IS NULL OR tune_override.user_ref = repertoire.user_ref;
COMMIT;
