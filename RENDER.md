# Run Crosswire free on Render

Render free web service: no credit card, 750 free instance hours per month.
The free plan sleeps after 15 minutes with no web traffic. A free ping keeps it awake.

Files used for this setup:

- `render.yaml`: Render blueprint. Builds the app, starts the server, and asks for the 3 secrets.
- `.github/workflows/keep-awake.yml`: pings `/api/health` every 5 minutes during US market hours.

## 1. Put the code on GitHub

Render deploys from GitHub, GitLab or Bitbucket. GitHub is fine and free.

1. Sign up or log in at `https://github.com`.
2. Click **+** (top right) → **New repository**.
3. Name: `crosswire`. Choose **Public** (free keep-awake minutes). Click **Create repository**.
4. Add the app files to the repo. Do not add `.data/`, `node_modules/`, `dist/` or the `crosswire-*.png` screenshots. They are in `.gitignore`, so a Git push skips them.

Easiest way from a phone: ask the Freebuff assistant to push the code for you.
Save a GitHub token as the project secret `GITHUB_TOKEN` first (GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → only repo `crosswire`, Contents: Read and write).

Manual way on a computer:

```bash
git clone https://github.com/YOUR-NAME/crosswire.git
# copy the project files into the clone folder
git add -A
git commit -m "Crosswire"
git push
```

## 2. Create the Render service

1. Go to `https://dashboard.render.com/register` and sign up with GitHub. No card is needed.
2. In the dashboard, click **New** → **Blueprint**.
3. Pick the `crosswire` repo and click **Connect**.
4. Render reads `render.yaml`. It asks for these values. Paste them from the app's **Settings** (or re-copy from Alpaca and Discord):
   - `DISCORD_WEBHOOK_URL`: your Discord webhook URL.
   - `ALPACA_API_KEY`: your Alpaca API key ID (starts with `PK`).
   - `ALPACA_API_SECRET`: your Alpaca secret key.
5. Click **Apply**. Wait for the build to finish and the status to turn **Live**.
6. Copy your app URL. It looks like `https://crosswire-xxxx.onrender.com`.
7. Open the URL. The badge must say **Live** (not Demo), and the Discord card must say the webhook is set.

Keep the secrets in Render only. Do not paste them into the repo.

## 3. Keep it awake with a free ping

### Option A: GitHub Actions (included in the repo)

The workflow file already uses `https://crosswire-r5p0.onrender.com` as its default target. If your Render URL is the same, skip to step 4. If not, set a variable:

1. Open the repo on GitHub → **Settings** → **Secrets and variables** → **Actions** → **Variables** tab.
2. Click **New repository variable**.
3. Name: `CROSSWIRE_URL`. Value: your Render URL, for example `https://crosswire-xxxx.onrender.com` (no slash at the end).
4. Go to the **Actions** tab → **Keep Crosswire awake** → **Run workflow**. This pings the app now.
5. The cron runs every 5 minutes, 13:00–22:00 UTC, Monday to Friday. That covers US market hours in both winter and summer time.

Note: GitHub can delay a scheduled run by a few minutes. A delay under 15 minutes is safe. Make the repo **Public** so Actions minutes stay free. Scheduled jobs turn off after 60 days with no repo activity; run the workflow by hand once to turn them back on.

### Option B: cron-job.org (no repo code needed)

1. Sign up at `https://cron-job.org` (free).
2. Click **Create cronjob**.
3. Title: `Crosswire`. URL: `https://crosswire-xxxx.onrender.com/api/health`.
4. Schedule: every 5 minutes, Monday to Friday, 13:00–22:00 UTC.
5. Save and enable it.

Use Option A or Option B. You do not need both.

## Good to know

- **Free plan limits:** the service sleeps after 15 minutes with no web traffic. With the ping it stays awake during market hours. 750 free hours per month is enough for one service. If the hours run out, Render pauses the service until the next month.
- **Restarts:** Render may restart a free service at any time. Its disk is wiped on restart. So the app's saved Settings (`.data/settings.json`) can be lost. That is why the webhook and Alpaca keys must be Render environment variables, as `render.yaml` sets up. Change them in Render → your service → **Environment**, not in the app.
- **Watchlist:** a custom watchlist made in the app resets to the 10 default tickers after a restart.
- **Changing the ping window:** edit the `cron` line in `.github/workflows/keep-awake.yml`. Use `'*/5 * * * *'` for all day, every day.
- **Logs:** Render → your service → **Logs** shows startup and scan messages.
