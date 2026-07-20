INSERT INTO lusha_contact_verifications (
  company,
  contact_name,
  contact_title,
  company_domains,
  linkedin_url,
  enabled,
  status,
  lusha_contact_id,
  expected_reveal_credits,
  created_at,
  updated_at
)
SELECT
  company,
  discovered_name,
  discovered_title,
  '["' || company_domain || '"]',
  discovered_linkedin,
  1,
  'searched',
  lusha_contact_id,
  expected_reveal_credits,
  unixepoch() * 1000,
  unixepoch() * 1000
FROM lusha_identity_discovery
WHERE company IN ('Airtable', 'Capi Money', 'Fireworks.ai', 'Mural')
  AND status = 'candidate_found'
  AND lusha_contact_id IS NOT NULL
  AND expected_reveal_credits IS NOT NULL
ON CONFLICT(company) DO UPDATE SET
  contact_name = excluded.contact_name,
  contact_title = excluded.contact_title,
  company_domains = excluded.company_domains,
  linkedin_url = excluded.linkedin_url,
  enabled = 1,
  status = 'searched',
  lusha_contact_id = excluded.lusha_contact_id,
  expected_reveal_credits = excluded.expected_reveal_credits,
  verified_name = NULL,
  verified_title = NULL,
  verified_email = NULL,
  verified_linkedin = NULL,
  verified_at = NULL,
  enrich_credits = 0,
  last_error = NULL,
  updated_at = excluded.updated_at;

UPDATE settings
SET value = '1', updated_at = unixepoch() * 1000
WHERE key = 'lusha_first_round_enabled';
