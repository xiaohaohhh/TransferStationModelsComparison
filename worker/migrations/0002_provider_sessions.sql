ALTER TABLE providers ADD COLUMN cookie_next_check INTEGER;
ALTER TABLE providers ADD COLUMN session_status TEXT NOT NULL DEFAULT '';
ALTER TABLE providers ADD COLUMN session_error TEXT NOT NULL DEFAULT '';

CREATE INDEX providers_cookie_due ON providers(cookie_next_check)
WHERE cookie_next_check IS NOT NULL;
