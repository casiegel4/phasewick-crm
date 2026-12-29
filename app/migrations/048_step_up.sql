-- 048: step-up check. When this session last proved who is using it (current password or an MFA code), in epoch ms.
-- NULL means never, so every session that exists when this runs is asked again before a sensitive action.
ALTER TABLE sessions ADD COLUMN stepped_up_at INTEGER;
