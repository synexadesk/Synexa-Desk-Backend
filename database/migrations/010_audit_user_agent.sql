-- Settings → Audit logs: also remember which app / browser made the change ("Chrome on macOS", a script…)
ALTER TABLE audit_logs ADD COLUMN user_agent text;
