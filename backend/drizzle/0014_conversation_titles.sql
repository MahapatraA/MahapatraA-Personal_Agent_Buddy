-- Only legacy placeholder titles with a first user message are backfilled.
WITH first_messages AS (
  SELECT conversation_id, btrim(regexp_replace(content, '[[:space:][:cntrl:]]+', ' ', 'g')) AS normalized
  FROM messages
  WHERE sequence = 1 AND role = 'user'
)
UPDATE conversations AS c
SET title = CASE
  WHEN m.normalized IN ('', 'New conversation') THEN 'Conversation'
  WHEN char_length(m.normalized) > 60 THEN left(m.normalized, 59) || '…'
  ELSE m.normalized
END
FROM first_messages AS m
WHERE c.id = m.conversation_id AND c.title = 'New conversation';
