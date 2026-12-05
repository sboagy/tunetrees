ALTER TABLE public.daily_practice_queue ADD COLUMN queue_time_zone text;

CREATE OR REPLACE VIEW "public"."view_daily_practice_queue_readable" WITH ("security_invoker"='true') AS
 SELECT "dpq"."id" AS "queue_id",
    COALESCE("up"."name", "up"."email") AS "user_name",
    "i"."instrument" AS "playlist_instrument",
    COALESCE("tune_override"."title", "tune"."title") AS "tune_title",
    "dpq"."queue_date",
    "dpq"."window_start_utc",
    "dpq"."window_end_utc",
    "dpq"."bucket",
    "dpq"."order_index",
    "dpq"."completed_at",
    "dpq"."active",
    "dpq"."mode",
    "dpq"."snapshot_coalesced_ts",
    "dpq"."scheduled_snapshot",
    "dpq"."generated_at",
    "dpq"."user_ref",
    "dpq"."repertoire_ref",
    "dpq"."tune_ref",
    "dpq"."queue_time_zone"
   FROM ((((("public"."daily_practice_queue" "dpq"
     LEFT JOIN "public"."user_profile" "up" ON (("up"."id" = "dpq"."user_ref")))
     LEFT JOIN "public"."repertoire" "r" ON (("r"."repertoire_id" = "dpq"."repertoire_ref")))
     LEFT JOIN "public"."instrument" "i" ON (("i"."id" = "r"."instrument_ref")))
     LEFT JOIN "public"."tune" ON (("tune"."id" = "dpq"."tune_ref")))
     LEFT JOIN "public"."tune_override" ON ((("tune_override"."tune_ref" = "tune"."id") AND ("tune_override"."user_ref" = "dpq"."user_ref"))))
  ORDER BY "dpq"."queue_date" DESC, "dpq"."bucket", "dpq"."order_index";
