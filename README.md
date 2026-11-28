# Weatherglass

A living weather card for Home Assistant dashboards, drawn with [Rive](https://rive.app).

![Weatherglass](docs/images/rive-weather-card.png)

## The card

`custom:weatherglass-card` shows the same information as Home Assistant's built-in
Weather forecast card — current condition, temperature, today's high and low, and a
5-day forecast — with an animated background that follows the weather and the time of
day:

- each condition has its own scene (sun glow, drifting clouds, rain, snow, fog, wind,
  lightning), with darker night versions and stars on clear nights
- the scene crossfades when the weather changes
- icons move gently (the sun turns, clouds bob)
- text fades in when the card loads
- tapping the card opens the weather entity's details

![All weather conditions, day and night](docs/images/rive-weather-conditions.png)

### Configuration

```yaml
type: custom:weatherglass-card
entity: weather.forecast_home
```

(Dashboards set up before the card was named Weatherglass use
`custom:rive-weather-card`; that type still works.)

The same options as Home Assistant's Weather forecast card, all available in the
visual editor:

| Option | Default | Description |
|--------|---------|-------------|
| `entity` | — | A `weather.*` entity (required). |
| `name` | entity name | Text shown instead of the location line. |
| `show_current` | `true` | Show the current weather. |
| `show_forecast` | `true` | Show the forecast row. |
| `forecast_type` | `daily` | `daily`, `hourly` or `twice_daily` (as supported by the provider). |
| `secondary_info_attribute` | — | Attribute shown instead of today's high / low, e.g. `humidity`, `precipitation`. |
| `round_temperature` | `true` | Whole degrees; `false` shows one decimal. |
| `tap_action` | `details` | `details` opens the Rive details dialog, `more-info` Home Assistant's dialog, `none` nothing. |
| `src` | bundled | URL of a different `.riv` with the same view models. |

Day and night follow `sun.sun`; the moon icons show the current lunar phase; the
clouds drift with the provider's wind speed. Condition names, temperatures and day
names follow your Home Assistant language and units.

### Details dialog

Tapping the card opens a larger animated view with the same live sky: an hourly
forecast (daily when the provider has no hourly one), wind speed and direction,
humidity, pressure, sunrise and sunset with the sun's position, and UV index.
"More info" opens Home Assistant's standard dialog. Close with ✕, Esc or a click
outside.

### Other locations

Each location is its own weather entity. Add one in **Settings → Devices & services
→ Add integration → Meteorologisk institutt (Met.no)** (or your provider), give it a
name and coordinates, then pick the new entity in the card.

## Installation

### HACS / Home Assistant Marketplace

Until the repository is in the default catalog, add it as a custom repository:

1. Open HACS (or **Settings → Marketplace** on Home Assistant 2026.11+).
2. Menu (⋮) → **Custom repositories**.
3. Repository `https://github.com/galayder/ha_weatherglass-card`, type **Dashboard**.
4. Install **Weatherglass**, then reload your browser.

### Manual

1. Copy **everything** in `dist/` (including `fonts/` and the `.wasm` and `.riv`
   files) to `/config/www/weatherglass-card/`.
2. Add a dashboard resource: **Settings → Dashboards → ⋮ → Resources →
   Add resource**, URL `/local/weatherglass-card/weatherglass-card.js`, type
   **JavaScript module**.
3. Reload your browser.

## Fonts and languages

Rive draws text itself and cannot use the browser's fonts (or Home Assistant's
WOFF2 fonts), so the card brings its own:

- **Roboto** (Latin, Cyrillic, Greek, Vietnamese) is bundled and served by your
  Home Assistant.
- **Other scripts** (Arabic, Hebrew, Indic, Thai, Chinese, Japanese, Korean and more)
  use Noto fonts downloaded on demand from jsDelivr, only when the text actually
  contains them, and only once per browser. Chinese, Japanese and Korean fonts are
  10–18 MB each. Without internet access those scripts show only if the browser has
  them cached.

Everything else — the Rive engine, the animation file and Roboto — is served by your
Home Assistant, so the card works offline for Latin, Cyrillic and Greek text.

## Known limitations

- Files published from a free Rive plan show a short Rive splash screen before the
  card appears.
- Right-to-left words render correctly, but two adjacent right-to-left words in
  *different* scripts (for example Hebrew next to Arabic in one name) are not
  reordered as one run the way a browser would.
- Fallback fonts for non-Latin scripts render slightly lighter than Roboto.

## Development

Requires Node 24 (`nvm use`) and, for the animation, the
[Rive CLI](https://rive.app) logged in to an account (`rive login`).

| Command | What it does |
|---------|--------------|
| `npm run dev` | Rebuild `dist/` on every change |
| `npm run build` | Typecheck and build `dist/` |
| `npm test` | Unit tests (Vitest) |
| `npm run rive:build` | Regenerate and publish `rives/source/weather` → `rives/compiled/weather.riv` |
| `npm run rive:validate` | Check `.riv` headers in `rives/compiled/` |
| `npm run dev:page` | Browser dev page: the real card with a fake Home Assistant and switches for every condition, day/night, compact modes, forecast type, temperatures, wind, moon phase, language and width |
| `npm run rive:preview` | Open the weather animation in the Rive previewer with live data from Home Assistant (`-- --details` for the dialog, `-- weather.other` for another entity) |
| `npm run deploy` | Build, copy `dist/` to Home Assistant over SSH and register the resource (needs `.env.local`) |

The weather animation is generated: edit `rives/source/weather/tools/generate.mjs`,
not `scene.rml`. Preview it with `npm run rive:preview`: it reads your current
weather from Home Assistant (`.env.local`), computes the values with the card's own
code and opens the previewer with them, then fires `reveal` so the text fades in.
Type `data condition=rainy`, `data isNight=true` or `data reveal=1` in that terminal
to try other states. Without `.env.local` it shows the file's sample data.

`.env.local` (never committed):

```
HA_URL=http://homeassistant.local:8123
HA_TOKEN=<long-lived access token>
HA_SSH_HOST=homeassistant.local
HA_SSH_PORT=22
HA_SSH_USER=root
HA_SSH_KEY=~/.ssh/homeassistant
HA_CONFIG_DIR=/config
```

## License

MIT
