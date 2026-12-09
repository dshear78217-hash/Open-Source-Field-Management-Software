-- Per-user sign-in: unique username + PBKDF2 password hash (salt included in the hash string).
-- Existing users get a username from the local part of their email and no password; they
-- sign in with the office APP_PASSWORD break-glass until an admin sets a password on Users.
ALTER TABLE users ADD COLUMN username TEXT;
ALTER TABLE users ADD COLUMN password_hash TEXT;

UPDATE users
   SET username = lower(substr(email, 1, instr(email, '@') - 1))
 WHERE username IS NULL
   AND email IS NOT NULL
   AND instr(email, '@') > 1;

CREATE UNIQUE INDEX IF NOT EXISTS users_username ON users(username) WHERE username IS NOT NULL;
