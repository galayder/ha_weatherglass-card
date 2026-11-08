# Rive weather card — design

Date: 2026-11-08
Status: approved by the user 2026-11-08

## Intent

A Home Assistant dashboard card that shows the same information as HA's built-in
**Weather forecast card**, drawn and animated with Rive. It is the first real card
in `ha-rive-cards`, so it also proves out the pipeline: Rive CLI project → `.riv`
→ Lit card → HACS/Marketplace bundle.

What makes it worth having over the built-in card is motion and atmosphere: the
card feels like a small window onto the current weather, in the spirit of the
iPhone Weather app backgrounds, while keeping HA's familiar, compact layout.

## What the user asked for (their decisions)

- **Layout like HA's Weather forecast card.** Top row: condition icon, condition
  name, location name on the left; current temperature, with today's high / low
  under it, on the right. Below: a row of five forecast days, each with day
  name, icon, high and low.
- **Content:** current weather and temperature, **and the forecast**.
- **Motion:**
  - clouds and sun move slightly (gentle, continuous, not distracting);
  - all texts fade in when the card loads;
  - the card background reflects the **current weather and the time of day**
    (day / night), like the iPhone Weather screenshots the user shared
    (bright blue sky with sun glow for sunny; dark grey with rain streaks for
    rain; dark misty grey for fog).
- **A new Rive file made with the Rive CLI** (`rive`, 1.9.2, user is logged in).
  Do **not** reuse or copy from `~/Rive/weatherWidget`; that is an older,
  unrelated design.

## Accepted defaults (proposed by me, accepted by the user as "good for the 1st iteration")

- Each condition gets its own background scene: sun glow for sunny, drifting
  clouds for cloudy, falling rain for rain, stars for clear night; night
  variants are darker.
- Icons (the big one and the five small ones) are drawn in Rive and also move
  subtly (e.g. sun slowly rotating, cloud bobbing).
- Texts fade in top to bottom, staggered, all done in under ~1 s.
- When the weather changes while the card is visible, the background
  crossfades to the new scene instead of snapping.
- Forecast is **daily**, five days.
- Temperatures use the unit HA reports (°C for this user).
- Tapping the card opens HA's more-info dialog for the weather entity, as the
  built-in card does.

The mockup the user approved is at
`.superpowers/brainstorm/78316-1794169990/content/card-states.html` (CSS stand-in
for the motion; emoji icons are placeholders).

## Goals

1. Feature parity with the built-in card's default view (current + 5-day daily).
2. A background that matches each HA weather condition, with day and night variants.
3. Smooth, subtle motion. No specific target device: the user expects Rive's
   engine to run well on low-end devices, so there is no special hardware tier
   and shapes vs. shaders is decided on looks (user's decision). Basic hygiene
   still applies: no work while the card is off-screen or detached.
4. Works when installed through HACS / the HA Marketplace with no extra steps:
   the user picks the card, picks a weather entity, done.
5. A visual editor (`getConfigElement`), like every card in this repo.

## Non-goals (for this iteration)

- Hourly forecast, forecast type switching, "forecast only" / "current only" modes.
- Weather alerts, precipitation charts, extra attributes (humidity, wind, …).
- Multiple locations or a location switcher.
- Custom user-supplied `.riv` files for this card (an `src` override may exist
  but is not a feature to design for).

## Anti-goals (fails even if it technically works)

- Motion that is busy, fast or flashy. It must stay "slightly moving".
- A card that looks like a generic web widget instead of an HA card: it should sit
  comfortably next to HA's own cards in size, corner radius and typography.
- Requiring the user to download or host a `.riv` file themselves.
- Text that silently renders as blank boxes or nothing in some language.
- Hard-coding English: condition names, day names and number formats follow the
  HA user's language.
- Building on Rive state machine **inputs** (deprecated in the Rive web runtime
  2.49+). Use **data binding** (view models).

## Constraints and facts

### Home Assistant
- Test instance: HA 2026.11.0 at `http://homeassistant.local:8123`; weather
  entity `weather.forecast_home` (met.no, `supported_features: 3` = daily +
  hourly). `sun.sun` is available.
- Current values come from the entity: `state` is the condition; attributes
  include `temperature`, `temperature_unit`, `friendly_name`.
- **Forecasts are not entity attributes** in current HA. Subscribe over the
  websocket: `hass.connection.subscribeMessage(cb, { type:
  "weather/subscribe_forecast", entity_id, forecast_type: "daily" })`.
  Unsubscribe when the card is disconnected; resubscribe on reconnect or entity
  change. Each forecast item has `datetime`, `condition`, `temperature` (high),
  `templow` (low).
- Today's high/low in the top-right comes from the first daily forecast item,
  as in the built-in card.
- HA condition values (all must map to a scene and an icon):
  `clear-night, cloudy, exceptional, fog, hail, lightning, lightning-rainy,
  partlycloudy, pouring, rainy, snowy, snowy-rainy, sunny, windy, windy-variant`.
- Day vs night: `sun.sun` state (`above_horizon` / `below_horizon`); if
  `sun.sun` is missing, treat as day except for `clear-night`.
- Localisation: use HA's formatters rather than building strings by hand —
  `hass.formatEntityState(entity)` for the condition name,
  `hass.formatEntityAttributeValue(entity, "temperature")` for the temperature,
  and `Intl.DateTimeFormat(hass.locale.language, { weekday: "short" })` for day
  names. The card passes finished strings into Rive.
- Tap: dispatch `hass-more-info` with `{ entityId }` (bubbles, composed).

### Rive
- Author with the Rive CLI (RML). Read `rive docs workflow`, `rive docs data`,
  `rive docs text`, `rive docs layout`, `rive docs gotchas` and
  `rive docs publishing` before starting; never guess type or property names
  (`rive schema`). Verify after each edit with `rive . --verify` and check
  appearance with `rive . --screenshot`.
- Scripts and shaders are allowed, but the web runtime rejects unsigned
  scripts, so the shipped file must be built with `rive . --publish` (signed,
  needs `rive login`, which the user has done).
- **Text stays in Rive** (user's decision; no HTML text overlay). Rive text
  renders any language the supplied font covers, the same way HTML text does.
- **Fonts are not embedded in the `.riv`; the card supplies them** (user's
  decision). In RML, a `FontAsset` with no `file` (or
  `exportTypeValue="referenced"`) ships as a name only; the card provides the
  bytes at load time through the web runtime's `assetLoader`, matching on the
  asset's `name`, decoding with `decodeFont()` and calling `asset.setFont()`.
  See `rive docs text` ("Shipping without embedding") and `rive docs assets`
  ("Referenced and hosted assets"). The font files ship in `dist/` next to the
  bundle and are resolved like `rive.wasm` (see `src/rive-runtime.ts`).
  - **HA's own font cannot be reused (tested 2026-11-08).** HA serves Roboto
    only as WOFF2 (`/static/fonts/roboto/*.woff2`); Rive's text engine has no
    WOFF2 decoder. In a browser test with `@rive-app/webgl2` 2.49.4, a TTF
    supplied through `assetLoader` rendered Latin and Cyrillic text correctly,
    and HA's WOFF2 rendered nothing, with no error. Fonts must be TTF/OTF.
  - **Primary font: Roboto TTF, shipped in `dist/`** (user's decision; Apache
    2.0). Covers Latin, Cyrillic, Greek, Vietnamese. Regular and Medium weights,
    or one variable-weight file.
  - **All languages must render** (user's decision). Other scripts use **Noto
    fallback fonts downloaded on demand from a public CDN** (user's decision),
    e.g. Google's font repo via jsDelivr
    (`https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/<family>/...ttf`; pin a
    commit rather than `@main` so files can't change underneath). Sizes for
    scale: Hebrew 0.1 MB, Thai 0.2 MB, Arabic 0.8 MB, Japanese 9.6 MB, Korean
    10.4 MB, Traditional Chinese 11.9 MB, Simplified Chinese 17.8 MB. A user
    downloads only what their text needs, once (browser cache).
  - **How fallback works:** the card knows every string before it hands it to
    Rive (condition, location, day names). Before setting the strings, detect
    which Unicode scripts they contain that Roboto lacks, download and decode
    those Noto fonts, then register them through the runtime's fallback-font
    hook (`setFallbackFontCallback` in `rive_advanced.mjs.d.ts`; it is
    synchronous, so fonts must already be decoded when text is shaped). Show
    text as soon as fonts are ready; never block the animation on a download.
    If a download fails, show the text with whatever glyphs exist rather than
    nothing. Font loading and fallback live in the base card so every card
    gets them. Each font is downloaded at most once per page, shared by all
    cards.
  - Right-to-left scripts (Arabic, Hebrew) must display in the correct order;
    check that Rive's text engine handles bidi, and note in the README if it
    doesn't.
  - **Rive splash screen:** the user's Rive plan adds a Rive splash screen to
    published files, shown for a few seconds before the content. Accepted for
    now (user's decision).
  - Local preview caveat (from the docs): a font with no bytes renders as
    nothing in `rive . --screenshot` and the previewer. Keep an embedded copy
    for local preview, or accept invisible text locally, as long as the
    shipped `.riv` does not embed it.
- Data binding from the web runtime (`@rive-app/webgl2` 2.49.4) supports
  number, string, boolean, enum, trigger, color, nested view models and lists
  (`ViewModelInstance*` classes in `rive.d.ts`).
- Known CLI limitation from earlier work (unverified for 1.9.2): nested artboard
  placements resolved only the view model's default instance. Prefer five
  explicit forecast slots (nested view model per day, or flat properties) over a
  runtime list unless the docs show lists work.
- Use `autoBind` / the artboard's default view model instance from the runtime,
  and set values on it; do not create state machine inputs.

### Card / repo
- Lives in this repo and follows `.cursorrules`: extends
  `src/cards/base-rive-card.ts`, has a companion editor in `src/editors/`, is
  registered in `src/index.ts`.
- The base card currently only has helpers for state machine inputs; add
  data-binding helpers there (set string / number / boolean / enum, fire
  trigger by property path), not in the weather card.
- `BaseRiveCardConfig.src` is currently required. The weather card ships its own
  `.riv`, so `src` becomes optional for it (default: the bundled file).
- The bundle must stay self-hosted: the `.riv` goes into `dist/` next to
  `ha-rive-cards.js` and `rive.wasm`, resolved relative to `import.meta.url`
  (same mechanism as `src/rive-runtime.ts`).
- `npm run deploy` (scripts/deploy.mjs) copies `dist/` to the test instance and
  registers the resource; use it to test on real HA.

## Decided by me (not discussed with the user — open to change)

- **Card name/tag:** `rive-weather-card` ("Rive Weather Card").
- **Rive project location:** `rives/source/weather/` (a `rive create` project);
  the signed output is copied to `rives/compiled/weather.riv`, and the Vite
  build copies it to `dist/weather.riv`.
- **Sizing:** the artboard should adapt to the card's width (Rive responsive
  layout, `Fit.Layout`) rather than scale a fixed picture, so text stays crisp
  and the same size as HA's text. Target widths ~300–600 px; card height about
  the same as the built-in card (~230 px at 400 px wide).
- **Config:** `entity` (required, weather domain), optional `name` (overrides
  the location text), optional `src`. Nothing else in this iteration.
- **Units:** shown exactly as HA formats them (e.g. "3.9 °C"); forecast values
  as "7.3°" like the built-in card.

## Left to the builder

- Exact visual design of each scene and icon, within the motion and anti-goal
  rules above. Conditions may share scenes (e.g. `pouring` = heavier `rainy`,
  `windy-variant` = `windy`) as long as each one looks right.
- Whether backgrounds are drawn with shapes/animations or a shader.
- View model shape (property names, enum for condition, how the five days are
  modelled), and how fade-in and crossfade are triggered (on load and on
  condition change).
- Behaviour while data is missing (entity unavailable, forecast not yet
  received): show what is known, never throw.

## How we'll know it works

- In HA 2026.11 with `weather.forecast_home`: the card shows the same values as
  the built-in Weather forecast card placed next to it.
- Forcing each condition (e.g. via a template weather entity or developer tools
  state override) shows a matching scene and icon, day and night.
- Texts fade in on load; the scene crossfades on condition change.
- Removing and re-adding the card, switching dashboard views, and resizing the
  window leave no errors in the console and no leaked WebGL contexts.
- `npm run build` passes; the HACS validation workflow passes (except the README
  image check until a screenshot exists).
