-- "Where is my order?" answers (the find_order tool): send at once, or wait for a person to review.
--   review  the AI's answer becomes a draft (default, so no old assistant starts auto-sending)
--   auto    the answer is sent to the customer at once
ALTER TABLE captain_assistants
  ADD COLUMN order_status_mode text NOT NULL DEFAULT 'review' CHECK (order_status_mode IN ('review', 'auto'));
