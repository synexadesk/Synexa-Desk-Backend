-- The new AI flow adds one outcome: "muted" (three junk strikes in 24 hours: the AI stops answering this chat, no agent is
-- assigned and nobody is notified; any agent can give the chat back to the AI).
ALTER TABLE captain_runs DROP CONSTRAINT IF EXISTS captain_runs_outcome_check;
ALTER TABLE captain_runs ADD CONSTRAINT captain_runs_outcome_check
  CHECK (outcome IN ('replied', 'drafted', 'handed_off', 'resolved', 'error', 'muted'));
