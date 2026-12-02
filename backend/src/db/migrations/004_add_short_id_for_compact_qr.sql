-- Migration: Add short_id column to qr_tokens for fast QR lookup
-- Created: 2024-12-02
-- Purpose: Support compact QR tokens (~50 chars) for faster scanning

-- Add short_id column (8 characters, indexed for fast lookup)
ALTER TABLE qr_tokens ADD COLUMN IF NOT EXISTS short_id TEXT;

-- Create index for fast short_id lookup
CREATE INDEX IF NOT EXISTS idx_qr_tokens_short_id ON qr_tokens(short_id);

-- Create index for token lookup (already exists in some deployments, so use IF NOT EXISTS)
CREATE INDEX IF NOT EXISTS idx_qr_tokens_token ON qr_tokens(token);

-- Add comment for documentation
COMMENT ON COLUMN qr_tokens.short_id IS '8-character lookup ID for compact QR tokens. Extracted from token format: room_id:short_id:timestamp:expiry:signature';

-- Optional: Add check constraint to ensure short_id is 8 chars when present
-- ALTER TABLE qr_tokens ADD CONSTRAINT chk_short_id_length CHECK (short_id IS NULL OR LENGTH(short_id) = 8);
