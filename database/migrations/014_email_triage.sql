-- Email triage: the AI looks at each NEW email ticket and says if it is a real support request, spam or not support related.
--   off   = do nothing (default)
--   label = put the label "spam" / "non-support-related" on it, add a note, and let the AI stay quiet
--   close = same as label, and the ticket is also closed
ALTER TABLE inboxes
  ADD COLUMN email_triage_mode text NOT NULL DEFAULT 'off' CHECK (email_triage_mode IN ('off', 'label', 'close'));
