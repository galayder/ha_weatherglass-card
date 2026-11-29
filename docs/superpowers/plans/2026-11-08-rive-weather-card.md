# Rive Weather Card Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `custom:rive-weather-card`: HA's Weather forecast card layout (current conditions + 5-day daily forecast) drawn and animated in Rive, with weather/day-night backgrounds, staggered text fade-in, and text in any language.

**Architecture:** A Rive CLI project (`rives/source/weather/`) defines a `Weather` view model; the card computes finished, localised strings in pure TypeScript modules, makes sure the fonts for those strings are loaded (Roboto from `dist/`, Noto fallbacks from jsDelivr on demand), writes them into the view model through data binding, then fires a `reveal` trigger. `BaseRiveCard` gains data-binding, font-asset and default-file support so later cards reuse it.

**Tech Stack:** Lit 3, TypeScript (strict, legacy decorators), Vite 8 library build, `@rive-app/webgl2` 2.49.4, Rive CLI 1.9.2 (RML), Vitest for unit tests.

**Spec:** `docs/superpowers/specs/2026-11-08-rive-weather-card-design.md` (read it before starting any task).

## Global Constraints

- Use Rive **data binding** (view models). Never add state machine inputs (deprecated in 2.49+).
- Everything the card needs at runtime is self-hosted in `dist/` and resolved relative to the bundle (`import.meta.url`), except Noto fallback fonts, which come from `https://cdn.jsdelivr.net/gh/google/fonts@5bb28733cec313b63fbd415b574b5ae35c8aa8b8/<path>` (pinned commit; never `@main`).
- Fonts are TTF only. HA's WOFF2 fonts render nothing in Rive (tested).
- Primary font: `ofl/roboto/Roboto[wdth,wght].ttf` from the pinned commit (OFL, 488 KB), shipped as `dist/fonts/Roboto.ttf`.
- No hard-coded English: condition names via `hass.formatEntityState`, temperatures via `hass.formatEntityAttributeValue` / `Intl.NumberFormat(hass.locale.language)`, day names via `Intl.DateTimeFormat`.
- Motion stays subtle ("slightly moving"); text fade-in is staggered top to bottom, total under ~1 s.
- The shipped `.riv` is built with `rive <dir> --publish` (signed). The Rive splash screen it adds is accepted.
- Card tag `rive-weather-card`, editor tag `rive-weather-card-editor`, picker name "Rive Weather Card".
- Config: `entity` (required, `weather.*`), `name` (optional, replaces location text), `src` (optional `.riv` override). Nothing else.
- Test instance: HA 2026.11.0, `weather.forecast_home`, `sun.sun`. Deploy with `npm run deploy` (needs `.env.local`; never commit it).
- Commits use the repo-local personal identity already configured; never push without the user asking.

## Review Focus

1. **Entity unavailable or missing attributes** (`state: "unavailable"`, no `temperature`): card shows the localised state text, empty temperature, a neutral `cloudy` scene, and never throws. Test in Task 1.
2. **Forecast shorter than 5 days, empty, or not received yet**: filled slots show data, the rest are hidden (`visible: false`, empty strings). Test in Task 1.
3. **Entity without daily forecast support** (`supported_features & 1 === 0`): no subscription is made, forecast row stays hidden, no errors. Test in Task 2.
4. **Entity changed in the editor, or card detached and re-attached**: the old forecast subscription is closed, exactly one new one is open. Test in Task 2.
5. **Font CDN unreachable**: text still appears using Roboto glyphs; the failure is not cached, so a later render can retry; no unhandled promise rejection. Test in Task 3.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/types.ts` (modify) | Add `connection`, `locale`, `config`, `formatEntityState`, `formatEntityAttributeValue` to `HomeAssistant`; make `BaseRiveCardConfig.src` optional. |
| `src/assets.ts` (create) | `assetUrl(file)`: URL of a file next to the bundle. Used by `rive-runtime.ts`, fonts, the default `.riv`. |
| `src/rive-runtime.ts` (modify) | Use `assetUrl`. |
| `src/weather/values.ts` (create) | Pure: HA entity + forecast + sun → `WeatherValues` (all strings/enums the Rive file shows). |
| `src/weather/forecast.ts` (create) | `ForecastSubscription`: one `weather/subscribe_forecast` subscription, swapped when entity or hass connection changes. |
| `src/fonts/scripts.ts` (create) | Pure: which Noto fallback fonts a string needs. |
| `src/fonts/font-loader.ts` (create) | Download + decode fonts once per page; keep the ordered fallback list; register Rive's fallback callback. |
| `src/cards/base-rive-card.ts` (modify) | Data-binding helpers, `autoBind`, font asset loading, `defaultSrc()`. |
| `src/cards/rive-weather-card.ts` (create) | The card. |
| `src/editors/rive-weather-card-editor.ts` (create) | `ha-form` editor. |
| `src/index.ts` (modify) | Register the card. |
| `rives/source/weather/` (create) | Rive CLI project: `rive.yaml`, `scene.rml`, `fonts/Roboto.ttf`. |
| `scripts/build-rive.mjs` (create) | Publish the Rive project, copy output to `rives/compiled/weather.riv`. |
| `vite.config.ts` (modify) | Copy `weather.riv` and `fonts/Roboto.ttf` into `dist/`. |
| `tests/*.test.ts` (create) | Vitest unit tests for the pure modules. |
| `README.md` (modify) | Install + usage docs. |

## The Rive ↔ card contract

Both sides of the code depend on this; names are exact.

- View model **`Weather`** (bound to the artboard; the card reaches it via `rive.viewModelInstance` with `autoBind: true`):
  - `condition`: enum **`Condition`**, values in this order: `sunny, clearNight, partlyCloudy, cloudy, fog, rainy, pouring, snowy, snowyRainy, hail, lightning, lightningRainy, windy, windyVariant, exceptional`
  - `isNight`: boolean
  - `conditionLabel`, `location`, `temperature`, `highLow`: string
  - `day1` … `day5`: nested view model **`Day`** with `name`, `high`, `low`: string; `condition`: enum `Condition`; `visible`: boolean
  - `reveal`: trigger. Text is fully transparent until `reveal` fires; firing it plays the staggered fade-in. Firing it again replays it.
- Font asset: `FontAsset name="Roboto"`, `exportTypeValue="referenced"`, `file="fonts/Roboto.ttf"`. The card supplies bytes for any font asset named `Roboto`.
- Paths from JS use `/`, e.g. `day3/high`. Confirm the path separator against `ViewModelInstance` in `node_modules/@rive-app/webgl2/rive.d.ts` in Task 4; if it differs, change only `BaseRiveCard`'s helpers.

---

### Task 1: Weather values (test tooling + pure mapping)

**Files:**
- Modify: `package.json` (add `vitest` dev dependency, `"test": "vitest run"`), `src/types.ts`
- Create: `src/weather/values.ts`, `tests/weather-values.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type ConditionValue = "sunny" | "clearNight" | "partlyCloudy" | "cloudy" | "fog" | "rainy" | "pouring" | "snowy" | "snowyRainy" | "hail" | "lightning" | "lightningRainy" | "windy" | "windyVariant" | "exceptional";
  export interface ForecastItem { datetime: string; condition?: string; temperature?: number; templow?: number }
  export interface DayValues { name: string; high: string; low: string; condition: ConditionValue; visible: boolean }
  export interface WeatherValues { condition: ConditionValue; isNight: boolean; conditionLabel: string; location: string; temperature: string; highLow: string; days: DayValues[] /* always length 5 */ }
  export function toConditionValue(haCondition: string | undefined): ConditionValue
  export function buildWeatherValues(hass: HomeAssistant, entityId: string, forecast: ForecastItem[] | undefined, nameOverride?: string): WeatherValues
  ```
- `HomeAssistant` gains: `connection: { subscribeMessage<T>(cb: (msg: T) => void, msg: Record<string, unknown>): Promise<() => Promise<void>> }`, `locale: { language: string }`, `config: { time_zone: string }`, `formatEntityState(entity: HassEntity, state?: string): string`, `formatEntityAttributeValue(entity: HassEntity, attribute: string, value?: unknown): string`. `BaseRiveCardConfig.src` becomes optional.

- [ ] **Step 1: Install Vitest and add the script**

Run: `npm install -D vitest` then add `"test": "vitest run"` to `scripts`.
Expected: `npx vitest --version` prints a version.

- [ ] **Step 2: Write the failing tests** in `tests/weather-values.test.ts`, with a `fakeHass(states, language = "en")` helper whose `formatEntityState` returns the state capitalised (`"cloudy"` → `"Cloudy"`) and whose `formatEntityAttributeValue(e, "temperature", v)` returns `` `${v ?? e.attributes.temperature} °C` ``; `config.time_zone = "Europe/Kiev"`.

```ts
test("maps every HA condition", () => {
  expect(toConditionValue("clear-night")).toBe("clearNight");
  expect(toConditionValue("partlycloudy")).toBe("partlyCloudy");
  expect(toConditionValue("lightning-rainy")).toBe("lightningRainy");
  expect(toConditionValue("snowy-rainy")).toBe("snowyRainy");
  expect(toConditionValue("windy-variant")).toBe("windyVariant");
  expect(toConditionValue("unavailable")).toBe("cloudy");
  expect(toConditionValue(undefined)).toBe("cloudy");
});

test("current values match the built-in card", () => {
  const v = buildWeatherValues(hass /* weather.forecast_home cloudy, 3.9, friendly_name "Home"; sun.sun below_horizon */, "weather.forecast_home",
    [{ datetime: "2026-11-08T11:00:00+00:00", condition: "cloudy", temperature: 3.9, templow: 3.7 }]);
  expect(v.condition).toBe("cloudy");
  expect(v.conditionLabel).toBe("Cloudy");
  expect(v.location).toBe("Home");
  expect(v.temperature).toBe("3.9 °C");
  expect(v.highLow).toBe("3.9 °C / 3.7 °C");
  expect(v.isNight).toBe(true);
});

test("forecast days are localised and padded to five", () => {
  const v = buildWeatherValues(hass, "weather.forecast_home", [
    { datetime: "2026-11-08T11:00:00+00:00", condition: "cloudy", temperature: 3.9, templow: 3.7 },
    { datetime: "2026-11-09T11:00:00+00:00", condition: "sunny", temperature: 7.3, templow: -2 },
  ]);
  expect(v.days).toHaveLength(5);
  expect(v.days[0]).toEqual({ name: "Sun", high: "3.9°", low: "3.7°", condition: "cloudy", visible: true });
  expect(v.days[1]).toEqual({ name: "Mon", high: "7.3°", low: "-2°", condition: "sunny", visible: true });
  expect(v.days[2]).toEqual({ name: "", high: "", low: "", condition: "cloudy", visible: false });
});

test("day names follow the HA language", () => {
  const v = buildWeatherValues(fakeHass(states, "uk"), "weather.forecast_home", [{ datetime: "2026-11-08T11:00:00+00:00", temperature: 1, templow: 0 }]);
  expect(v.days[0].name).toBe(new Intl.DateTimeFormat("uk", { weekday: "short", timeZone: "Europe/Kiev" }).format(new Date("2026-11-08T11:00:00+00:00")));
});

test("name override replaces location", () => {
  expect(buildWeatherValues(hass, "weather.forecast_home", [], "Київ 東京").location).toBe("Київ 東京");
});

test("isNight is false without sun.sun unless clear-night", () => { /* remove sun.sun: cloudy → false, clear-night → true */ });

// Review Focus 1
test("unavailable entity does not throw", () => {
  const v = buildWeatherValues(fakeHass({ "weather.forecast_home": { state: "unavailable", attributes: {} } }), "weather.forecast_home", undefined);
  expect(v).toMatchObject({ condition: "cloudy", conditionLabel: "Unavailable", temperature: "", highLow: "" });
});
test("missing entity does not throw", () => {
  expect(buildWeatherValues(fakeHass({}), "weather.nope", undefined)).toMatchObject({ conditionLabel: "", location: "", temperature: "" });
});
// Review Focus 2
test("no forecast yet hides all days", () => {
  expect(buildWeatherValues(hass, "weather.forecast_home", undefined).days.every((d) => !d.visible)).toBe(true);
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `npm test`
Expected: FAIL, `src/weather/values.ts` not found.

- [ ] **Step 4: Implement `src/weather/values.ts` and the `types.ts` changes**

Forecast numbers: `new Intl.NumberFormat(hass.locale.language, { maximumFractionDigits: 1 }).format(n) + "°"`. `highLow` = `formatEntityAttributeValue(entity, "temperature", forecast[0].temperature) + " / " + formatEntityAttributeValue(entity, "temperature", forecast[0].templow)`, empty when there is no first forecast item or the entity has no `temperature`. Day names: `Intl.DateTimeFormat(language, { weekday: "short", timeZone: hass.config.time_zone })`. `isNight`: `sun.sun` state `below_horizon`; if `sun.sun` is missing, `condition === "clear-night"`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm test && npm run typecheck`
Expected: all tests PASS, no type errors.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json src/types.ts src/weather/values.ts tests/weather-values.test.ts
git commit -m "Add weather value mapping with tests"
```

---

### Task 2: Forecast subscription

**Files:**
- Create: `src/weather/forecast.ts`, `tests/forecast.test.ts`

**Interfaces:**
- Consumes: `HomeAssistant.connection.subscribeMessage`, `ForecastItem` (Task 1).
- Produces:
  ```ts
  export class ForecastSubscription {
    constructor(onForecast: (items: ForecastItem[] | undefined) => void);
    /** Call on every hass/config change. Opens, keeps or swaps the subscription. */
    update(hass: HomeAssistant | undefined, entityId: string | undefined): void;
    /** Close the subscription (disconnectedCallback). */
    close(): void;
  }
  ```
  HA message: `{ type: "weather/subscribe_forecast", entity_id, forecast_type: "daily" }`; each event is `{ type: "daily", forecast: ForecastItem[] | null }`.

- [ ] **Step 1: Write the failing tests** in `tests/forecast.test.ts` using a fake connection that records subscribe calls and returns an unsubscribe spy.

```ts
test("subscribes once per entity and forwards forecasts", async () => { /* update(hass, "weather.a") twice → 1 subscribe; emit {forecast:[x]} → onForecast([x]) */ });
// Review Focus 4
test("changing entity closes the old subscription first", async () => { /* update a → update b → unsubA called once, 2 subscribes, onForecast(undefined) called on swap */ });
test("a new hass.connection resubscribes", async () => { /* same entity, different connection object → old unsub called, new subscribe */ });
test("close() unsubscribes and ignores late events", async () => { /* close → unsub called; event after close not forwarded */ });
// Review Focus 3
test("entity without daily support does not subscribe", () => { /* supported_features: 2 → 0 subscribes, onForecast(undefined) */ });
test("subscribe rejection is swallowed", async () => { /* subscribeMessage rejects → no unhandled rejection, onForecast(undefined) */ });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/forecast.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `ForecastSubscription`**

Track `{ connection, entityId, unsubPromise }`; a generation counter discards events and late-resolving subscriptions from a superseded generation. Daily support = `(attributes.supported_features & 1) === 1`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/weather/forecast.ts tests/forecast.test.ts
git commit -m "Add forecast subscription with entity swap handling"
```

---

### Task 3: Font fallback (script detection + loader)

**Files:**
- Create: `src/assets.ts`, `src/fonts/scripts.ts`, `src/fonts/font-loader.ts`, `tests/font-scripts.test.ts`, `tests/font-loader.test.ts`
- Modify: `src/rive-runtime.ts` (use `assetUrl`)

**Interfaces:**
- Produces:
  ```ts
  // src/assets.ts
  export function assetUrl(file: string): string; // new URL(`${file}?v=${riveVersion}`, import.meta.url).href (moduleUrl kept in a variable, as in rive-runtime.ts)
  // src/fonts/scripts.ts
  export type FallbackFontId = "arabic" | "hebrew" | "devanagari" | "bengali" | "tamil" | "telugu" | "kannada" | "malayalam" | "gujarati" | "gurmukhi" | "thai" | "lao" | "khmer" | "myanmar" | "georgian" | "armenian" | "ethiopic" | "sinhala" | "sc" | "tc" | "jp" | "kr";
  export const FALLBACK_FONT_PATHS: Record<FallbackFontId, string>; // path under the pinned google/fonts commit
  export function fallbackFontsFor(text: string, language: string): FallbackFontId[]; // stable order, no duplicates
  // src/fonts/font-loader.ts
  export const ROBOTO_URL: string; // assetUrl("fonts/Roboto.ttf")
  export function fallbackFontUrl(id: FallbackFontId): string; // jsDelivr pinned URL, path segments URL-encoded ([ ] , → %5B %5D ,)
  export function loadFont(url: string): Promise<FontWrapper | undefined>; // cached per URL while pending or successful; failure → undefined, not cached, console.warn once per URL
  export function ensureFallbackFonts(texts: string[], language: string): Promise<void>; // never rejects
  ```
- Script map (Unicode ranges → id; Roboto covers Latin, Greek, Cyrillic, Vietnamese so they need nothing): Arabic `0600–06FF, 0750–077F, 08A0–08FF, FB50–FDFF, FE70–FEFF` → arabic; `0590–05FF` → hebrew; `0900–097F` devanagari; `0980–09FF` bengali; `0B80–0BFF` tamil; `0C00–0C7F` telugu; `0C80–0CFF` kannada; `0D00–0D7F` malayalam; `0A80–0AFF` gujarati; `0A00–0A7F` gurmukhi; `0E00–0E7F` thai; `0E80–0EFF` lao; `1780–17FF` khmer; `1000–109F` myanmar; `10A0–10FF` georgian; `0530–058F` armenian; `1200–139F` ethiopic; `0D80–0DFF` sinhala; Hiragana/Katakana `3040–30FF` → jp; Hangul `1100–11FF, 3130–318F, AC00–D7AF` → kr; Han `3400–4DBF, 4E00–9FFF, F900–FAFF` → `jp` if `language` starts with `ja` or the text also has kana, `tc` if `language` is `zh-Hant`, `zh-TW`, `zh-HK` or `zh-MO`, `kr` if `language` starts with `ko`, else `sc`.
- File paths at commit `5bb28733cec313b63fbd415b574b5ae35c8aa8b8`: `ofl/notosans<name>/NotoSans<Name>[wdth,wght].ttf` for every script font (e.g. `ofl/notosansarabic/NotoSansArabic[wdth,wght].ttf`), and `ofl/notosanssc/NotoSansSC[wght].ttf`, `ofl/notosanstc/NotoSansTC[wght].ttf`, `ofl/notosansjp/NotoSansJP[wght].ttf`, `ofl/notosanskr/NotoSansKR[wght].ttf`.
- Fallback registration: on first use, `RuntimeLoader.awaitInstance()` then `rc.setFallbackFontCallback((missingGlyph, fallbackFontIndex, weight) => fallbacks[fallbackFontIndex] ? <pointer of that font> : null)`, where `fallbacks` is the ordered list of decoded fallback fonts. Check `rive_advanced.mjs.d.ts` for which pointer the callback expects (`FontWrapper.ptr()` vs `nativeFont.ptr()`); the browser test in Task 8 confirms it.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/font-scripts.test.ts
test("latin and cyrillic need nothing", () => expect(fallbackFontsFor("Cloudy Хмарно Ελλάδα Hà Nội", "en")).toEqual([]));
test("mixed scripts, stable order, no duplicates", () => expect(fallbackFontsFor("שלום مرحبا שלום", "en")).toEqual(["arabic", "hebrew"]));
test("han follows language", () => {
  expect(fallbackFontsFor("東京", "en")).toEqual(["sc"]);
  expect(fallbackFontsFor("東京", "ja")).toEqual(["jp"]);
  expect(fallbackFontsFor("東京", "zh-Hant")).toEqual(["tc"]);
  expect(fallbackFontsFor("東京です", "en")).toEqual(["jp"]);
});
test("hangul", () => expect(fallbackFontsFor("서울", "en")).toEqual(["kr"]));
test("url is pinned and encoded", () =>
  expect(fallbackFontUrl("sc")).toBe("https://cdn.jsdelivr.net/gh/google/fonts@5bb28733cec313b63fbd415b574b5ae35c8aa8b8/ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf"));

// tests/font-loader.test.ts (mock fetch and @rive-app/webgl2 decodeFont)
test("same url is fetched once even with concurrent calls", async () => { /* two loadFont(u) in parallel → fetch called once, same result */ });
// Review Focus 5
test("failed download resolves undefined, is retried later, never rejects", async () => {
  /* fetch rejects → loadFont resolves undefined; second loadFont(u) fetches again; ensureFallbackFonts(["مرحبا"], "en") resolves */
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement `assets.ts`, `scripts.ts`, `font-loader.ts`; switch `rive-runtime.ts` to `assetUrl`**

- [ ] **Step 4: Run tests and build**

Run: `npm test && npm run build`
Expected: PASS; build succeeds; `dist/ha-rive-cards.js` still sets the wasm URLs (`grep -c setWasmUrl dist/ha-rive-cards.js` ≥ 1).

- [ ] **Step 5: Commit**

```bash
git add src/assets.ts src/fonts src/rive-runtime.ts tests/font-*.test.ts
git commit -m "Add on-demand fallback fonts for all scripts"
```

---

### Task 4: Base card: data binding, fonts, default file

**Files:**
- Modify: `src/cards/base-rive-card.ts`, `src/cards/rive-entity-card.ts` (only if needed to compile), `.cursorrules` (document the new helpers; mark input helpers as legacy)

**Interfaces:**
- Consumes: `loadFont`, `ROBOTO_URL` (Task 3).
- Produces on `BaseRiveCard`:
  ```ts
  protected defaultSrc(): string | undefined;            // default undefined; setConfig requires src only when this is undefined
  protected fontAssets(): Record<string, string>;        // asset name → URL; default { Roboto: ROBOTO_URL }
  protected get viewModel(): ViewModelInstance | undefined; // rive.viewModelInstance once loaded
  protected setVmString(path: string, value: string): void;
  protected setVmNumber(path: string, value: number): void;
  protected setVmBoolean(path: string, value: boolean): void;
  protected setVmEnum(path: string, value: string): void;
  protected fireVmTrigger(path: string): void;
  ```
  All setters are no-ops when the property is missing or unchanged. The Rive instance is created with `autoBind: true` and an `assetLoader` that, for a font asset whose `name` is in `fontAssets()`, calls `loadFont(url)` then `asset.setFont(font)` and returns `true`; other assets return `false`. `syncToRive` still runs after `onLoad`.
  Off-screen pause (spec: no work while off-screen): an `IntersectionObserver` on the canvas calls `rive.stopRendering()` when it stops intersecting and `rive.startRendering()` when it intersects again; disconnected in `destroyRive()`. Data writes while paused still apply and show on resume.

- [ ] **Step 1: Implement the changes**

Keep the existing input helpers (the entity card uses them) but add a `/** @deprecated use setVm* (data binding) */` JSDoc on each.

- [ ] **Step 2: Typecheck, test, build**

Run: `npm run build && npm test`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/cards .cursorrules
git commit -m "Add data binding and font loading to BaseRiveCard"
```

---

### Task 5: Rive file: layout, text, bindings (static)

**Files:**
- Create: `rives/source/weather/rive.yaml` (`name: weather`), `rives/source/weather/scene.rml`, `rives/source/weather/fonts/Roboto.ttf` (download from the pinned commit), `rives/source/weather/AGENTS.md` (from `rive create`, if it creates one)

**Interfaces:**
- Produces: the view model, enum and font asset exactly as in **The Rive ↔ card contract**; a default instance whose values reproduce the user's screenshot: `cloudy`, `isNight false`, "Cloudy", "Home", "3.9 °C", "3.9 °C / 3.7 °C", days Sun–Thu `3.9°/3.7°, 7.3°/2.3°, 7.3°/2.2°, 7.1°/3.5°, 7.3°/3.6°` with conditions `cloudy, cloudy, sunny, cloudy, cloudy`, all `visible true`.

Before writing RML, read `rive docs workflow`, `data`, `text`, `layout`, `gotchas`, `assets`, and use `rive schema` for every type you use.

- [ ] **Step 1: Build the static card**

Artboard 400 × 230 (HA card at 400 px wide), responsive layout so it reflows from 300 to 600 px wide (`rive docs layout`). Layout as in the spec's Intent section and the HA screenshot: 16 px padding, top row = icon placeholder (56 × 44) · condition (24 px) over location (14 px, 85 % opacity) · right-aligned temperature (32 px) over high/low (13 px); forecast row of five equal columns: day name (13 px), icon placeholder (26 px), high (13 px), low (13 px, 75 % opacity). White text, Roboto. Corner radius 12 px (HA's default `ha-card-border-radius`). Every text run bound to its view model property; each `day*` column hidden when `visible` is false. Background: a flat `#4a5868` fill for now.

- [ ] **Step 2: Verify**

Run: `cd rives/source/weather && rive . --verify && rive inspect . --summary && rive . --screenshot --advance=1`
Expected: 0 errors; summary lists the `Weather`, `Day` view models and `Condition` enum; `build/weather.png` shows the screenshot's values in the HA layout (look at it).

- [ ] **Step 3: Commit**

```bash
git add rives/source/weather
git commit -m "Add Rive weather card layout bound to view model"
```

---

### Task 6: Rive file: scenes, icons, motion, crossfade

**Files:**
- Modify: `rives/source/weather/scene.rml` (split into more `.rml` files in the same folder if it passes ~1500 lines)

**Interfaces:**
- Consumes: Task 5 contract (no changes to names).

Requirements (all from the spec):
- A background scene for every `Condition`, with day and night variants driven by `isNight`. Conditions may share a scene (`pouring` = heavier `rainy`; `windyVariant` = `windy`; `lightningRainy` = `rainy` + flashes; `snowyRainy` = mixed; `exceptional` = neutral `cloudy`), but each must look right. Reference look: the user's iPhone Weather screenshots (sunny: bright blue sky with a soft sun glow; rain: dark grey with rain streaks; fog: dark, misty grey); night variants darker, clear night with stars.
- When `condition` or `isNight` changes, the scene **crossfades** (≈ 600 ms) instead of snapping.
- Icons: the big icon and the five day icons are drawn Rive shapes, one per condition (day icons always use the day variant), with subtle motion (sun slowly rotating, clouds bobbing a few px).
- Background motion: clouds drift, sun glows, slowly. Nothing fast or flashy apart from short lightning flashes.
- Shapes vs. shaders: your choice, on looks.

- [ ] **Step 1: Build the scenes and icons**

- [ ] **Step 2: Verify every condition, day and night**

For each of the 15 conditions × `isNight` false/true, set the default instance to that state and run `rive . --verify && rive . --screenshot --advance=2`, look at each png. Restore the Task 5 defaults afterwards.
Expected: 0 errors; each png shows a scene and icon that match the condition and time of day; text stays readable on every background (white text, add a subtle scrim if contrast is low).

- [ ] **Step 3: Commit**

```bash
git add rives/source/weather
git commit -m "Add weather scenes, icons and motion"
```

---

### Task 7: Rive file: reveal fade-in + build pipeline

**Files:**
- Modify: `rives/source/weather/scene.rml`, `vite.config.ts`, `package.json` (`"rive:build": "node scripts/build-rive.mjs"`)
- Create: `scripts/build-rive.mjs`, `rives/compiled/weather.riv` (build output, committed)

**Interfaces:**
- Produces: `dist/weather.riv`, `dist/fonts/Roboto.ttf`; `assetUrl("weather.riv")` and `ROBOTO_URL` resolve to them.

- [ ] **Step 1: Add the fade-in**

All text starts at opacity 0. Firing `reveal` plays a staggered fade-in top to bottom (condition → location → temperature → high/low → day 1 … day 5), each ~250 ms with a short upward slide (~4 px), total under 1 s. Firing `reveal` again replays it from transparent. The background and icons animate from the start; they don't wait for `reveal`.

- [ ] **Step 2: Write `scripts/build-rive.mjs`**

Runs `rive rives/source/weather --publish` (fails the script on a non-zero exit), then copies `rives/source/weather/build/weather.riv` to `rives/compiled/weather.riv`. Extend the `riveWasm` plugin in `vite.config.ts` (rename it `riveAssets`) to also emit `weather.riv` from `rives/compiled/` and `fonts/Roboto.ttf` from `rives/source/weather/fonts/`, and watch both.

- [ ] **Step 3: Verify**

Run: `npm run rive:build && npm run rive:validate && npm run build && ls dist`
Expected: `ok weather.riv`; `dist/` has `ha-rive-cards.js`, `rive.wasm`, `rive_fallback.wasm`, `weather.riv`, `fonts/Roboto.ttf`; `weather.riv` does not embed Roboto (it is far smaller than 488 KB plus the art).

- [ ] **Step 4: Commit**

```bash
git add rives scripts/build-rive.mjs vite.config.ts package.json
git commit -m "Add reveal fade-in and Rive build pipeline"
```

---

### Task 8: The weather card and editor

**Files:**
- Create: `src/cards/rive-weather-card.ts`, `src/editors/rive-weather-card-editor.ts`
- Modify: `src/index.ts`

**Interfaces:**
- Consumes: `buildWeatherValues`, `WeatherValues` (Task 1); `ForecastSubscription` (Task 2); `ensureFallbackFonts` (Task 3); `BaseRiveCard` helpers, `defaultSrc`, `assetUrl` (Tasks 3–4); the contract.
- Produces: `RiveWeatherCard` (`rive-weather-card`), `RiveWeatherCardConfig { entity: string; name?: string; src?: string }`, `RIVE_WEATHER_CARD_TAG`.

Behaviour:
- `defaultSrc()` → `assetUrl("weather.riv")`. `fit` defaults to layout fit (`Fit.Layout`) so the artboard reflows to the card width; height `230px` unless config `height` is set. `getStubConfig` picks the first `weather.*` entity. `getGridOptions` → `{ columns: 12, rows: 4, min_columns: 6, min_rows: 3 }`.
- `watchedEntities()` → `[entity, "sun.sun"]`.
- `syncToRive`: build values with the latest forecast; `await ensureFallbackFonts([...all strings], hass.locale.language)`; drop the result if a newer sync started meanwhile; write every contract property via `setVm*`; on the first complete write after load (and after the Rive instance is recreated), fire `reveal`.
- Forecast: one `ForecastSubscription`; `update(hass, entity)` from `updated()` and `connectedCallback`, `close()` in `disconnectedCallback`; each forecast event triggers a sync.
- Tap (`handleTap`): dispatch `new CustomEvent("hass-more-info", { detail: { entityId }, bubbles: true, composed: true })`.
- Editor: `ha-form` with `entity` (`selector: { entity: { domain: "weather" } }`, required), `name` (text). Same pattern as `rive-entity-card-editor.ts`.
- Register in `src/index.ts`: name "Rive Weather Card", description "Animated weather and 5-day forecast drawn with Rive.", `preview: true`.

- [ ] **Step 1: Implement card, editor, registration**

- [ ] **Step 2: Build and test**

Run: `npm test && npm run build`
Expected: PASS; `grep -c rive-weather-card dist/ha-rive-cards.js` ≥ 2.

- [ ] **Step 3: Verify in Home Assistant**

Run `npm run deploy`; add a test dashboard view with the built-in Weather forecast card and `custom:rive-weather-card` (`entity: weather.forecast_home`) side by side. Check, in the browser with devtools open:
- values match the built-in card; texts fade in after the splash screen; scene matches `cloudy` and the current day/night;
- `name: "Київ 東京 مرحبا"` → all three scripts render, Arabic right-to-left (if Rive doesn't do bidi, record it for the README); Network tab shows exactly one download each of NotoSansSC and NotoSansArabic, from jsDelivr;
- set the state through `POST /api/states/weather.forecast_home` with `rainy`, then `clear-night` (the integration overwrites it on its next update): the scene crossfades;
- switch views away and back 5 times, resize the window, remove the card: no console errors, no "Too many active WebGL contexts" warning;
- scroll the card out of view: the Performance panel shows no Rive frames while it is hidden, and the animation resumes when scrolled back.
Expected: all of the above hold. Fix anything that doesn't before committing.

- [ ] **Step 4: Commit**

```bash
git add src
git commit -m "Add Rive weather card and editor"
```

---

### Task 9: README

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Write the README**

Sections: what the card does; install through HACS / the HA Marketplace (custom repository URL `https://github.com/galayder/ha-rive-cards`, type Dashboard) and manually (copy all of `dist/` into `/config/www/ha-rive-cards/`, add the resource `/local/ha-rive-cards/ha-rive-cards.js`); `rive-weather-card` YAML example and options table (`entity`, `name`, `src`); fonts and languages (Roboto bundled; other scripts download once from jsDelivr, so offline installs show those scripts only if cached); known limits (Rive splash screen; right-to-left result from Task 8). Leave a clearly marked place for the screenshot; the HACS `images` check stays red until the user adds one.

- [ ] **Step 2: Verify**

Run: `npm run build && npm test`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "Document the Rive weather card"
```
