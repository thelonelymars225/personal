# Model Radar

A static site that tracks AI model releases, announcements and rumors from the last 90 days.

- `index.html`, `style.css`, `app.js`: the page (no build step).
- `data/models.json`, `data/news.json`: the "database", loaded by the page.
- `scripts/update.mjs`: fetches news feeds, extracts model info with rules (or with Gemini if a `GEMINI_API_KEY` repo secret is set), and prunes anything older than 90 days.
- `.github/workflows/update.yml`: runs the script every 6 hours, commits the data, and deploys to GitHub Pages.

Run locally: `node scripts/update.mjs --no-llm` then `python3 -m http.server` and open http://localhost:8000.
Trigger an update now: `gh workflow run update.yml`.
