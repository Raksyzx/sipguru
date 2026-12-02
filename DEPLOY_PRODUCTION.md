# Deploy QR Optimization ke Production (Railway)

## Checklist

### 1. Verify GitHub Push
- [x] Code sudah di-push ke `Raksyzx/sipguru` branch `main`
- [x] Commit: `4be0135` - "feat: compact QR tokens for faster scanning"

### 2. Railway Deploy
- [ ] Login ke Railway: https://railway.app
- [ ] Pilih project `sipguru`
- [ ] Cek apakah auto-deploy trigger setelah push
- [ ] Jika tidak, klik **"Deploy"** manual
- [ ] Tunggu deploy selesai (~2-5 menit)

### 3. Database Migration (Supabase Production)
Jalankan SQL ini di **Supabase SQL Editor**:

```sql
-- Migration: Add short_id column to qr_tokens for fast QR lookup
-- Created: 2024-12-02
-- Purpose: Support compact QR tokens (~50 chars) for faster scanning

-- Add short_id column (8 characters, indexed for fast lookup)
ALTER TABLE qr_tokens ADD COLUMN IF NOT EXISTS short_id TEXT;

-- Create index for fast short_id lookup
CREATE INDEX IF NOT EXISTS idx_qr_tokens_short_id ON qr_tokens(short_id);

-- Create index for token lookup (already exists in some deployments)
CREATE INDEX IF NOT EXISTS idx_qr_tokens_token ON qr_tokens(token);

-- Add comment for documentation
COMMENT ON COLUMN qr_tokens.short_id IS '8-character lookup ID for compact QR tokens. Format: room_id:short_id:timestamp:expiry:signature';
```

### 4. Environment Variables (Railway)
Pastikan variable ini ada di Railway:
- `JWT_SECRET` — harus sama dengan yang di development
- `QR_EXPIRY_SECONDS` — default 300 (5 menit)
- `DEVELOPMENT=0` atau `PRODUCTION=1` — untuk production mode
- `SUPABASE_URL` — URL Supabase production
- `SUPABASE_KEY` — Service role key Supabase

### 5. Verifikasi
Setelah deploy + migration:

1. Buka Admin Dashboard production
2. Login sebagai admin
3. Klik "Generate" pada salah satu jadwal
4. QR modal muncul dengan token pendek (~44-50 chars)
5. Scan dengan HP guru — seharusnya <2 detik

### Troubleshooting

**Error: "column short_id does not exist"**
→ Migration belum dijalankan di Supabase production

**Error: "Gagal generate QR token" (generic)**
→ Cek Railway logs untuk error detail
→ Kemungkinan JWT_SECRET tidak match antara backend dan database

**QR masih panjang (200+ chars)**
→ Frontend masih pakai endpoint lama `/qr/generate`
→ Clear cache browser / hard refresh (Ctrl+Shift+R)

**Scan masih lama**
→ ESP32 firmware belum di-update
→ Upload firmware baru dari `esp32_firmware_final/main.cpp`
