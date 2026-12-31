-- Email inboxes (IMAP): remember where we stopped reading, instead of looking for "unread" mail.
-- Every mail in a mailbox has a number (UID) that only goes up. We save the biggest one we handled, and next time ask for the bigger ones,
-- so a mail the store's team opened first in Gmail is not missed, and we never touch the mailbox's read / unread marks.
--   imap_last_uid       the biggest UID we handled (null = not started yet)
--   imap_uid_validity   the mailbox's "numbering id": if the server renumbers the mailbox this changes and we start again from now
ALTER TABLE inbox_email_settings
  ADD COLUMN imap_last_uid     bigint,
  ADD COLUMN imap_uid_validity bigint;
