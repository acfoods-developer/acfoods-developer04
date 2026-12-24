# Workspace Rules — A&C Basket Management

## Cloudflare Production Account (USE THIS ACCOUNT ONLY)
- **Active Account Email:** `sale.acfoods001@gmail.com`
- **Account ID:** `a7c43e24e1ee418580834e182e675aa2`
- **Workers Subdomain:** `sale-acfoods001.workers.dev`
- **Production URL:** `https://ac-basket-app.sale-acfoods001.workers.dev`
- **Worker Name:** `ac-basket-app` (configured in `ac-basket-app/wrangler.jsonc`)
- **D1 Database:** `ac-basket-db` (`6a8b132a-1768-4eba-8e74-059843bea171`)
- **Google Drive Backup Folder ID:** `1jupCRoBu6cE7KxS_XjBd5eVvPpjUCezq`
- **Google Sheet Sync ID:** `1b6yWwaBb1VI-lckVnueycMdpu-MXHuVHSPtXNT5Z01I`

## Important Wrangler & Shell Rules
- **DO NOT use** the deprecated `Fantafanta01715@gmail.com` (`6d696bf2847cdc5d554d75a64a60f165`) account.
- If a stale `CLOUDFLARE_API_TOKEN` environment variable is set for the deprecated account, clear it in the shell session before running any `wrangler` command so Wrangler uses OAuth for `sale.acfoods001@gmail.com`:
  ```powershell
  Remove-Item Env:CLOUDFLARE_API_TOKEN -ErrorAction SilentlyContinue
  npx wrangler whoami
  ```
- Keep `"account_id": "a7c43e24e1ee418580834e182e675aa2"` in `ac-basket-app/wrangler.jsonc`.
- This machine uses Windows PowerShell 5.1 (`&&` is unsupported in command chaining; use `; if ($LASTEXITCODE -eq 0) { ... }`).
