-- Issue 1808: a fourth Daily on fixed Flashback Draft dates. Existing
-- schedules and attempts remain unchanged; other environment lists do not
-- gain it (no player-model batches, creator challenges or sponsorship).
ALTER TABLE draft_run_sessions DROP CONSTRAINT draft_run_sessions_environment_check;
ALTER TABLE draft_run_sessions ADD CONSTRAINT draft_run_sessions_environment_check CHECK(environment IN ('mixed','powered-cube','latest','flashback'));
ALTER TABLE draft_run_schedules DROP CONSTRAINT draft_run_schedules_environment_check;
ALTER TABLE draft_run_schedules ADD CONSTRAINT draft_run_schedules_environment_check CHECK(environment IN ('mixed','powered-cube','latest','flashback'));
