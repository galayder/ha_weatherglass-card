# ha-rive-cards

Animated Home Assistant dashboard cards drawn with [Rive](https://rive.app).

![Rive Weather Card](docs/images/rive-weather-card.png)

## Rive Weather Card

`custom:rive-weather-card` shows the same information as Home Assistant's built-in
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
type: custom:rive-weather-card
entity: weather.forecast_home
```

| Option   | Required | Description |
|----------|----------|-------------|
| `entity` | yes      | A `weather.*` entity. The daily forecast is used when the entity supports it. |
| `name`   | no       | Text shown instead of the entity's name (the location line). |
| `src`    | no       | URL of a different `.riv` file with the same view model. Defaults to the bundled one. |

The card can also be set up from the dashboard editor: pick **Rive Weather Card** in
the card picker and choose a weather entity.

Day and night follow `sun.sun`. Condition names, temperatures and day names follow
your Home Assistant language and units.

## Installation

### HACS / Home Assistant Marketplace

Until the repository is in the default catalog, add it as a custom repository:

1. Open HACS (or **Settings → Marketplace** on Home Assistant 2026.11+).
2. Menu (⋮) → **Custom repositories**.
3. Repository `https://github.com/galayder/ha-rive-cards`, type **Dashboard**.
4. Install **Rive Cards**, then reload your browser.

### Manual

1. Copy **everything** in `dist/` (including `fonts/` and the `.wasm` and `.riv`
   files) to `/config/www/ha-rive-cards/`.
2. Add a dashboard resource: **Settings → Dashboards → ⋮ → Resources →
   Add resource**, URL `/local/ha-rive-cards/ha-rive-cards.js`, type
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
| `npm run deploy` | Build, copy `dist/` to Home Assistant over SSH and register the resource (needs `.env.local`) |

The weather animation is generated: edit `rives/source/weather/tools/generate.mjs`,
not `scene.rml`. Preview it with `rive rives/source/weather`.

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
