ALTER TABLE deletion_jobs ADD COLUMN next_check_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX deletion_jobs_due ON deletion_jobs(next_check_at, created_at, id);
