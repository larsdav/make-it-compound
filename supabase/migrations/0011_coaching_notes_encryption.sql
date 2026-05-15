-- Enable pgcrypto (available on all Supabase projects, used for gen_random_uuid fallback)
create extension if not exists pgcrypto;

-- coaching_notes stays as text. Encryption is handled at the application layer
-- using the COACHING_NOTES_KEY environment variable. When the key is not set,
-- notes are stored and returned as plaintext. When it is set, the action layer
-- encrypts before writing and decrypts after reading using AES-256-GCM.
-- No database-level settings required.
