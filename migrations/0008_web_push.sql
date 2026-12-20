-- Web push (#378): a device's push subscription, and an account-wide off switch.
--
-- Two new plaintext facts on the server (docs/ARCHITECTURE.md §3):
--   1. A device's push subscription is linked to an account. The `endpoint` is
--      a bearer capability to wake that device, so it is treated like a
--      credential: never logged, deleted on sign-out, on account deletion, and
--      when the push service answers 404/410.
--   2. A list member signalling the owner at a given time. That one is not
--      stored here (it is processed and forgotten); it is listed because the
--      server sees it.
--
-- Nothing in here is content: the push payload carries a list's name and the
-- kind of event, never a title or who asked.
--
-- Additive and defaulted. The table is new, and the column reads as "on" for
-- every existing account, which changes nothing until a device subscribes: no
-- account has a subscription row, so nobody is sent anything.

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint    TEXT    PRIMARY KEY,                      -- the push service's URL for this device; unique per browser install
  user_id     TEXT    NOT NULL REFERENCES users(id),
  p256dh      TEXT    NOT NULL,                         -- the device's public key (base64url), for encrypting the payload to it
  auth        TEXT    NOT NULL,                         -- the device's auth secret (base64url)
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- "Every device of this account", on every send and on sign-out cleanup.
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user
  ON push_subscriptions(user_id);

-- The account-wide switch for push alerts: off mutes every device at once
-- without forgetting them. #377 (email) will add its own column beside this one.
ALTER TABLE users ADD COLUMN notify_push INTEGER NOT NULL DEFAULT 1;
