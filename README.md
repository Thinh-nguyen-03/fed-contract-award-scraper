# Federal contract award explorer

A small static site for browsing recent US federal contract awards from
[USAspending.gov](https://www.usaspending.gov), built to be usable on a phone.
The data refreshes itself twice a day (8 AM and 5 PM US Central) with a GitHub Action. No server, no API
key, no build step.

Site: https://thinh-nguyen-03.github.io/fed-contract-award-scraper/

## How it works

- `scripts/fetch_awards.py` (Python standard library only) calls the public
  USAspending API:
  - `POST /api/v2/search/spending_by_award/` lists contracts (award types A, B,
    C, D) first signed in the last 180 days with at least $1M obligated.
  - `GET /api/v2/awards/{id}/` adds potential and current value, parent
    company, pricing type, set-aside, competition, offers received and more.
    Only new or modified awards are fetched each night.
- Results are merged into `data/awards-YYYY-MM.json` (one file per month of
  award date, so phones load the newest month first) and `data/meta.json`.
  Awards are deduplicated by their unique award key and keep the date they
  were first seen. A commit is made only when something changed.
- `.github/workflows/update-data.yml` runs this twice a day, on demand
  (Actions tab, "Update award data", "Run workflow"), and when the script changes.
- `index.html`, `app.js` and `style.css` are the whole site. The Refresh button
  reloads the stored files and also asks USAspending directly for anything
  newer (their API allows browser requests).

## Changing what is collected

Edit the defaults at the top of `scripts/fetch_awards.py`, or pass them when
running the workflow by hand:

| Setting | Default | Meaning |
| --- | --- | --- |
| `WINDOW_DAYS` | 180 | How far back to look, by award date |
| `MIN_AMOUNT` | 1000000 | Minimum obligated dollars |
| `RETAIN_DAYS` | window + 30 | When older awards are dropped |

The window is 180 days rather than 90 because Defense Department contract
data is released about 90 days late. A shorter window would drop those awards
just as they appear.

## Running locally

```
python scripts/fetch_awards.py        # writes data/
python -m http.server                 # then open http://localhost:8000
```

## Notes

- Defense awards appear roughly 90 days after signing. For faster news see
  https://www.defense.gov/News/Contracts/.
- Research information only. Not financial advice.
