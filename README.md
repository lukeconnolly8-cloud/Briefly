# Briefly

Free, no-AI personal news app for iPhone (a web app you add to your Home Screen).

- **Important**: today's stories for your ticked topics, ranked by how many outlets are covering them.
- **Live**: a timeline of every new story, checked every minute while open.
- **Saved**: bookmark stories; they stay after the daily clear-out.
- **Topics**: pick from 24 interests.

A GitHub Action fetches ~30 RSS feeds every 10 minutes (`scripts/fetch-news.mjs`, sources in `feeds.json`)
and publishes the site to GitHub Pages. The phone keeps today's stories and drops earlier days.

Setup: Settings → Pages → Source: **GitHub Actions**. Then open the Pages URL in Safari → Share → Add to Home Screen.
