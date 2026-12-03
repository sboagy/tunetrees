CREATE TEMP TABLE require_empty_practice_drafts (draft_count INTEGER CHECK (draft_count = 0));
--> statement-breakpoint
INSERT INTO require_empty_practice_drafts SELECT count(*) FROM table_transient_data;
--> statement-breakpoint
DROP TABLE require_empty_practice_drafts;
--> statement-breakpoint
CREATE UNIQUE INDEX queue_entry_owner_tune_key ON daily_practice_queue(id, user_ref, repertoire_ref, tune_ref);
--> statement-breakpoint
DROP TABLE table_transient_data;
--> statement-breakpoint
CREATE TABLE table_transient_data (
  user_id text NOT NULL,
  tune_id text NOT NULL,
  repertoire_id text NOT NULL,
  purpose text,
  note_private text,
  note_public text,
  recall_eval text,
  practiced text,
  quality integer,
  easiness real,
  difficulty real,
  interval integer,
  step integer,
  repetitions integer,
  due text,
  backup_practiced text,
  goal text,
  technique text,
  stability real,
  state integer DEFAULT 2,
  sync_version integer DEFAULT 1 NOT NULL,
  last_modified_at text NOT NULL,
  device_id text,
  goal_id TEXT REFERENCES goal(id),
  evaluation_id TEXT,
  evaluation_snapshot TEXT,
  scheduler_id TEXT,
  scheduler_version INTEGER,
  scheduler_state TEXT,
  interval_days REAL,
  predecessor_record_id TEXT,
  predecessor_fingerprint TEXT,
  calculation_config_hash TEXT,
  practice_record_id TEXT,
  queue_entry_id TEXT NOT NULL,
  PRIMARY KEY(tune_id, user_id, repertoire_id, queue_entry_id),
  FOREIGN KEY(queue_entry_id, user_id, repertoire_id, tune_id) REFERENCES daily_practice_queue(id, user_ref, repertoire_ref, tune_ref),
  FOREIGN KEY (user_id) REFERENCES user_profile(id) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (tune_id) REFERENCES tune(id) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (repertoire_id) REFERENCES repertoire(repertoire_id) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX idx_table_transient_data_goal_id ON table_transient_data(goal_id);
