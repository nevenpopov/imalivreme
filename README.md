# imalivreme.com – „Има ли време?“

- **imalivreme.com**: the visitor clicks **„Има ли време?“** and sees the answer.
- **imalivreme.com/admin/**: the admin PWA. The admin installs it on the phone, gets a push notification for each question, and answers **Има време** or **Няма време**.

Everything runs on free tiers:

| Part | Where |
|---|---|
| Website + admin PWA (`web/`) | Cloudflare Pages |
| API, sending push (`supabase/functions/api`) | Supabase Edge Function (Deno/TypeScript) |
| Database (`supabase/migrations`) | Supabase Postgres (RLS on, only the function can access it) |
| Keep-alive (`keepalive/`) | Cloudflare Worker cron, pings every 2 days so the free Supabase project never pauses |

## Deploy

```bash
supabase login            # once
npx wrangler login        # once
./deploy.sh <project-ref> # every time you change something
```

Secrets come from `.env`, which is not committed. Generate the push keys with `tools/generate_vapid.py`, once only: if they change, the admin has to re-enable notifications.

Custom domain: in Cloudflare, open **Workers & Pages → imalivreme → Custom domains**, then add `imalivreme.com` and `www.imalivreme.com`.

## Installing the admin app on the phone

**iPhone (iOS 16.4+):** open **https://imalivreme.com/admin/** in **Safari**, then **Share → Add to Home Screen**. Open the app from the home screen, log in, tap **„Включи известията“**, then **„Тестово известие“**.

**Android (Chrome):** open the admin URL, log in and enable notifications. The notification itself has **Има време / Няма време** buttons.

## Settings (.env)

| Variable | Meaning |
|---|---|
| `ADMIN_PASSWORD` | admin login; changing it logs out all devices |
| `SECRET_KEY` | signs admin and answer tokens |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | push keys |
| `QUESTION_TTL` | seconds a question waits for an answer (600) |
| `RATE_LIMIT_PER_HOUR` | questions per visitor IP per hour (10) |
| `ALLOWED_ORIGINS` | sites allowed to call the API |

After editing `.env`, run `./deploy.sh <ref>` again (or just `supabase secrets set --env-file .env`).
