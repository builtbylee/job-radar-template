DROP TABLE IF EXISTS apollo_contact_verifications;

DELETE FROM settings
WHERE key IN (
  'apollo_verification_enabled',
  'apollo_verification_version',
  'apollo_credits_used'
);
