# Immo-Wien

A comprehensive real estate scraping and analysis system for Vienna, Austria.

The [organic search policy](docs/seo-policy.md) covers German and English search pages, listing eligibility and how to measure whether people find a useful offer.

## 🚀 Quick Start

### Prerequisites
- Python 3.11+
- MongoDB
- Telegram Bot (optional)

### Installation
```bash
git clone https://github.com/vladbrincoveanu/ImmoAgent.git
cd ImmoAgent
pip install -r Project/requirements.txt
```

Scheduled workers skip image optimization. Install Pillow separately in your
maintenance environment if you use the optional MinIO image optimizer.
Ordinary uploads and image migrations work without Pillow.

### Configuration
Copy `config.json.default` to `config.json` and update with your settings:

```json
{
  "mongodb_uri": "mongodb://localhost:27017/immo",
  "telegram": {
    "telegram_main": {
      "bot_token": "YOUR_BOT_TOKEN",
      "chat_id": "YOUR_CHAT_ID"
    }
  }
}
```

## 🔧 Environment Variables for GitHub Actions

The purchase jobs need MongoDB. The separate Top 5 reports also need the main Telegram credentials.

### Required Environment Variables
| Variable | Description | Example |
|----------|-------------|---------|
| `MONGODB_URI` | MongoDB connection string | `mongodb://user:pass@host:port/db` |
| `TELEGRAM_MAIN_BOT_TOKEN` | Telegram bot token for main channel | `1234567890:ABCdefGHIjklMNOpqrsTUVwxyz` |
| `TELEGRAM_MAIN_CHAT_ID` | Telegram chat ID for main channel | `-1001234567890` |

### Optional Environment Variables
| Variable | Description | Default |
|----------|-------------|---------|
| `TELEGRAM_BOT_VIENNA_TOKEN` | Explicit Telegram bot token for the Vienna feed; no main-channel fallback | Set explicitly |
| `TELEGRAM_BOT_VIENNA_CHAT_ID` | Explicit Telegram chat ID for the Vienna feed; no main-channel fallback | Set explicitly |
| `TELEGRAM_COOP_CHANNEL_ID` | Telegram chat ID for the Genossenschaft (co-op) alert channel | Uses main token; unset disables co-op broadcasts |
| `OLLAMA_BASE_URL` | Ollama API base URL | `http://localhost:11434` |
| `OLLAMA_MODEL` | Ollama model name | `llama3.1:8b` |
| `OPENAI_API_KEY` | OpenAI API key | `null` |
| `OPENAI_MODEL` | OpenAI model name | `gpt-4o-mini` |
| `MINIO_ENDPOINT` | MinIO server endpoint | `localhost:9000` |
| `MINIO_ACCESS_KEY` | MinIO access key | `minioadmin` |
| `MINIO_SECRET_KEY` | MinIO secret key | `minioadmin` |
| `MINIO_BUCKET_NAME` | MinIO bucket name | `immo-images` |

### Vienna purchase websites

Open **Filters → Listing websites** on the dashboard or the map. Choose one or more sites and apply the filters. **All websites** clears that restriction. Shared links and saved searches keep the selection. Website selection happens before grouping matching ads, so a newer copy on a different site cannot hide your choice. Co-op rentals have their own feed.

| Website | CLI and URL value | First-page checks |
| --- | --- | --- |
| [Dibeo (Kurier)](https://www.dibeo.at/obj/wie/b?category=WOHNUNG&legalForm=KAUF) | `immo_kurier` | Hourly |
| [wohnnet](https://www.wohnnet.at/immobilien/wohnungen-kaufen/wien/) | `wohnnet` | Hourly |
| [FindMyHome](https://www.findmyhome.at/immo/wohnung-kaufen/wien) | `findmyhome` | Hourly |
| [OÖNachrichten](https://immobilien.nachrichten.at/kaufen/wohnung/wien) | `nachrichten` | Hourly |
| [Salzburger Nachrichten](https://immo.sn.at/kaufen/wohnung/wien) | `immo_sn` | Hourly |
| [Tips Immobilien](https://immobilien.tips.at/kaufen/wohnung/wien) | `tips` | Hourly |
| [ohne-makler](https://www.ohne-makler.at/immobilien/wohnung-kaufen/wien/) | `ohne_makler` | Hourly |
| Willhaben | `willhaben` | Existing full runs only |
| derStandard | `derstandard` | Existing full runs only. Access can be blocked |

The website filter controls what you see. To choose which scrapers run, use `--sources`. These commands write to the configured MongoDB database.

```bash
python Project/run.py --purchase-refresh --quick-scan --sources wohnnet,findmyhome,tips
python Project/run.py --purchase-refresh --max-pages 2 --ohne-makler-only
```

[Hourly discovery](.github/workflows/purchase-quick.yml) checks one search page per listed hourly site at 05:47 through 20:47 UTC daily. It uses only `MONGODB_URI`. The [full job](.github/workflows/scrapeJob.yml) runs at 06:17, 11:17, 15:17 and 18:17 UTC on weekdays and at 09:17 UTC on Saturdays. It handles older ads and reports. Both workflows share a [concurrency queue](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency). Start times can slip. A quick check does not reset the full job's recovery timer.

[Daily sale prices](.github/workflows/daily-prices.yml) checks active purchase ads across all nine websites at 22:17 UTC. At 08:37 and 14:37 UTC it retries missed checks and verifies newer imports. Each scheduled run rereads the database once to catch updates during the scan, saves confirmed changes with their price history, repairs stale calculations and links matching properties. A price check leaves the full scrape date intact. If any individual ad still lacks a verified price or an explicit price on request, the workflow saves partial [daily statistics](docs/market-history.md#availability-and-retention) and reports a failure. Manual runs default to a dry run.

Each publisher gets one sequential stream of discovery requests. A batch lookup skips recently checked, complete active ads for 24 hours. Full runs revisit the first two pages, rotate deeper pages and retry incomplete or stale ads. The new sites default to at most six pages per full pass. Public access and publisher limits may change. See the [audit and measurements](docs/purchase-audit.md) before increasing the rate.

When FindMyHome is selected, both workflows check the connection before starting a scan. If the connection times out after four seconds, the workflow tries a fresh runner. If the check itself stalls for eight seconds, the scan proceeds on the current runner. After two Linux connection timeouts, the scan runs on a GitHub-hosted macOS runner. This uses a separate network and still records coverage for every selected publisher if FindMyHome is down. Only one runner scrapes listings. HTTP responses never trigger a runner change.

FindMyHome retries a connection or read timeout once after five seconds. Willhaben defaults to eight search pages per full pass. A full purchase scan spaces its Willhaben requests at least ten seconds apart. MongoDB also grants one request slot every four seconds across discovery, availability, rent and certificate checks. A worker defers its request after at most 20 seconds of contention waits. HTTP 429 stops Willhaben purchase discovery and sets a shared pause according to `Retry-After`, or one hour if no usable delay is provided. These are local limits. Publishers may impose stricter ones.

To recheck just those two publishers, run [Vienna purchase discovery](.github/workflows/purchase-quick.yml) manually with `sources` set to `findmyhome,willhaben`. Enable `full_scan` for the usual page rotation and retries, or leave it off for one page per site. Both modes use the detail cache and skip reports and cleanup. A full scan requires an explicit publisher list. Scheduled discovery keeps its seven-site, one-page scan.

The [availability workflow](.github/workflows/daily-revalidation.yml) starts every four hours UTC. It checks recent ads on each run and older or hidden ads about once a day. Minimum intervals of three and 23 hours allow for changes in queue order. Checks record when a withdrawal was detected. The [Pro Market dashboard](docs/market-history.md) compares these histories across districts, websites and agencies, and counts a sale only when the publisher marks it sold.

Coverage checks run with `--purchase-refresh` or `--require-fresh-purchases`. A publisher that is missing, returns an empty search or saves nothing in a run logs a warning. The check fails only when Willhaben fails with no valid listing saved in the last 24 hours, or when another publisher fails for the third time in a row. Later failures only log the warning until that publisher recovers. A warm first page can pass without new writes. A full recovery needs a fresh write.

### Homes around Vienna

[/around-vienna](https://immo-wien.xyz/around-vienna) lists houses and flats for sale in Lower Austria within 40 km of Stephansplatz, each with its closest railway station and any direct trains to Praterstern. The dashboard shows the first of these homes and of the Vienna houses under the Vienna apartments, and its Apartments and Houses labels choose the home type. `umland-scan.yml` reads [immo.SN](https://immo.sn.at/kaufen/haus/niederoesterreich) twice a day. To run it by hand, use `python -m Application.scraping.umland` from `Project/`. It writes to its own `umland_homes` collection, so Vienna prices, rankings and alerts never include these homes.

### Vienna houses

[/vienna-houses](https://immo-wien.xyz/vienna-houses) lists houses for sale in Vienna from FindMyHome, wohnnet and immo.SN. `umland-scan.yml` also runs this scan. By hand, use `python -m Application.scraping.vienna_houses` from `Project/`. Houses get no score and have their own `vienna_houses` collection, because scores and prices compare apartments and ignore land.

## 🏠 Buyer Profiles

The application supports different buyer profiles for customized property scoring:

### Available Profiles
- `owner_occupier` (default) - Prefers newer, efficient homes with minimal renovation
- `diy_renovator` - Investment and renovation focus
- `growing_family` - Space and schools priority  
- `urban_professional` - Location and lifestyle
- `eco_conscious` - Energy efficiency focus
- `retiree` - Comfort and accessibility
- `budget_buyer` - Lowest price priority
- `default` - Balanced scoring

### Usage
```bash
# Use default profile (owner_occupier)
python Project/run.py

# Use specific profile
python Project/run.py --buyer-profile=growing_family

# Use persona enum shorthand
python Project/run_top5.py --buyer-persona=owner_occupier

# Top5 with specific profile
python Project/run_top5.py --buyer-profile=budget_buyer

# Scan deeper or faster
python Project/run.py --deep-scan     # use the configured deep page budget
python Project/run.py --quick-scan    # first purchase page only
```

## 📊 Usage

### Main Scraping
```bash
cd Project

# Run all configured scrapers
python run.py

# Run with Telegram notifications
python run.py --send-to-telegram

# Run specific scraper only
python run.py --willhaben-only
python run.py --immo-kurier-only
python run.py --derstandard-only

# Run with specific buyer profile
python run.py --buyer-profile=urban_professional --send-to-telegram

# Deep dive for better offers
python run.py --deep-scan
```

### Top5 Properties Report
```bash
cd Project

# Run Top5 report
python run_top5.py

# Run with specific buyer profile
python run_top5.py --buyer-profile=retiree
```

### Recheck older purchase energy grades

With `MONGODB_URI` set, run `python Project/backfill_hwb.py --source willhaben --limit 10` from the repository root for a read-only preview. Omit the source to check all three publishers. Repeat `--listing-id` to target specific ads. Add `--apply` to save the results.

The job checks individual purchase ads that lack the verification flag. It only accepts an explicit HWB grade for the same ad. A completed check without a usable grade leaves the ad out of grade-filtered searches. Failed checks can retry after 24 hours. A publisher block stops that publisher's batch. No check renews the ad or triggers alerts.

The **Recheck legacy purchase certificates** workflow defaults to a preview on manual runs from `main`. To run a temporary backfill, set the Actions variable `HWB_BACKFILL_UNTIL` to a UTC date in `YYYY-MM-DD` format. This enables writes for up to 200 ads per publisher every two hours until the start of that date. Remove the variable to disable future scheduled runs.

### API Server
Dashboard uses Next.js API routes under `dashboard/app/api/`. The legacy Flask `Project/Api/` server has been removed.

## 🔍 Features

- [Nine purchase sources and website filters](#vienna-purchase-websites)
- **Intelligent scoring**: AI-powered property evaluation
- **Telegram integration**: Real-time notifications
- **Buyer profiles**: Customized scoring for different buyer types
- **Image handling**: Automatic image download and storage
- **MongoDB storage**: Robust data persistence
- **GitHub Actions ready**: Full CI/CD support

### Ask Muse about a flat

Open a property from the list or map and select **Ask Muse**. The same button appears on full listing pages and co-op results when there’s a direct ad or provider link. Edit the request to tell Muse what to ask the advertiser. The default asks for a German inquiry about availability and viewing times, with your approval before booking or sharing documents.

To skip copying, [set up Muse Mail and verify your sending account](https://www.meta.com/help/superintelligence/1149305437517250/). Choose **Email Muse**, enter your agent’s `@muse.ai` address, then choose **Open draft**. Review the message in your mail app and send it from the verified account. **Remember on this device** saves the address in this browser when you open the draft. Uncheck it to forget the address.

You can also choose **Share…** and select Muse if it appears in your device’s share menu. On the web, choose **Copy & open Muse**, then paste and send in [Muse](https://muse.ai/). The request includes the listing link and available property facts. For co-op providers, it includes the flat’s public Immo-Wien page alongside the provider link. Immo-Wien leaves your search filters, commute and financing settings out of it and never contacts the advertiser itself.

## 🏗️ Architecture

```
Project/
├── Application/
│   ├── main.py              # Main orchestration
│   ├── scoring.py           # Property scoring logic
│   ├── buyer_profiles.py    # Buyer profile definitions
│   ├── rating_calculator.py # Rating calculations
│   └── scraping/            # Scrapers
├── Integration/
│   ├── mongodb_handler.py   # Database operations
│   ├── telegram_bot.py      # Telegram integration
│   └── minio_handler.py     # Image storage
├── Domain/
│   ├── listing.py           # Data models
│   └── location.py          # Location utilities
└── UI/                      # Web interface
```

## Dashboard cache

[Warm dashboard tabs](.github/workflows/warm-dashboard.yml) runs at minute 37 of every even UTC hour. It checks for cached results on Listings and Map and loads both Co-op feeds. The job uses a short-lived GitHub identity to populate the default Market report without receiving any report data. It can also run manually from `main`. A merge that changes `dashboard/lib/dashboard-snapshot.ts`, where the ranking version is set, starts it at once. GitHub skips many scheduled runs, so a [timer on the VPS](deploy/vps/k3s/README.md#dashboard-warm-up-timer) also starts it every two hours. Scheduled runs and the timer queue sale alerts. Other manual starts do not, unless `alerts` is checked.

Warming leaves the freshness limits intact. A quiet tab can still revalidate between runs. Tenant transfers keep their 30-second limit.

The same job prepares the market for location scores, one entry per district. Each search adds the area points and the buyer's private address corrections, then checks the current ads. Searches accept a market for up to eight hours and never load one themselves. Until the first run they use the standard order. A new home joins the location ranking with the next two-hour period's run. Searches limited to certain websites, or including prices on request, still read the market live and can fall back to the standard order.

## Dashboard accounts

Admins can [draft, schedule and review Instagram and Reddit posts](docs/marketing/instagram-reddit.md) from **Admin tools → Social posts**.

Visitors can browse and save searches without registering. The free Google profile at [/account](https://immo-wien.xyz/account) syncs saved searches across devices. A guest must explicitly move local saves into a profile. Pro alerts, Market access and billing use their own keys and sessions.

To enable sign-in, set the server variables in [dashboard/.env.local.example](dashboard/.env.local.example) on the intended deployment. Leave the Google credentials unset to keep sign-in off.

1. Set `MONGODB_URI` to a replica set with transaction support. The dashboard uses the `immo` database. Account searches and deletion use transactions. Login creates an index on session digests in `web_accounts`.
2. Fill in the public `SITE_OPERATOR_NAME`, `SITE_OPERATOR_ADDRESS` and applicable `SITE_OPERATOR_DETAILS` (registration number, court, VAT and professional disclosures). Check the [contact address](dashboard/lib/contact.json) shared by the legal notice and the mail worker. Only supply information for public disclosure. The email and operator details appear on separate requests, without requiring sign-in or JavaScript. Review both languages at `/legal` and `/legal?lang=de` against actual service providers, transfers, retention and consumer terms before launch.
3. Create a Google OAuth web client with the [OpenID Connect setup](https://developers.google.com/identity/openid-connect/openid-connect). Register `https://immo-wien.xyz/api/auth/google` as the redirect URI. For local testing, use a separate client and register `http://localhost:3000/api/auth/google` with the exact port in use. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on the server. Keep secrets out of public environment variables and source control.
4. Sign in, save a search, then sign in to a second browser with the same test account. Confirm that searches sync, recent listings stay empty until history is enabled, and signing out removes profile access on that device. Use test data for the export and account deletion checks.

Only the five most recent device sessions can be active, each for up to 30 days. The app stores session digests and a hash of the Google subject. It discards Google tokens after verification. Account deletion removes the profile, its sessions, listing history and associated saved searches. A separate Pro subscription continues until cancelled.

## 🧪 Testing

```bash
# Run all tests
python tests/run_tests.py

# Test specific functionality
python -m pytest Project/Tests/test_config_discovery.py

# Configure the Vienna channel
python Project/setup_vienna_channel.py
```

## 📝 Configuration Priority

The application loads configuration in this order:
1. **config.json file** (if found)
2. **Environment variables** (override config.json values)
3. **Default values** (for missing configuration)

## 🔐 Security

- Sensitive data stored in GitHub Secrets
- Environment variable fallbacks for testing
- Graceful error handling for missing services

## 📈 Monitoring

- Comprehensive logging
- Telegram error notifications
- Performance metrics
- Data quality validation

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests
5. Submit a pull request

## 📄 License

This project is licensed under the MIT License. 
