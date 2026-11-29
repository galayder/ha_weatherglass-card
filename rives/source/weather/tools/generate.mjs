// Generates scene.rml (run: node tools/generate.mjs > scene.rml; add --release
// for the published scene, without the dev-only artboards). scene.rml is the
// file Rive builds; edit this generator, not scene.rml, so the five day columns
// and per-condition art stay consistent.
//
// Contract with the card (src/cards/rive-weather-card.ts) — do not rename:
//   Weather VM: condition (enum Condition), isNight, conditionLabel, location,
//   temperature, highLow, windSpeed (km/h, -1 unknown), moonPhase (0..1),
//   showCurrent, showForecast, timeOfDay (enum TimeOfDay: morning/day/evening/night),
//   windValue, windBearing (deg, -1 unknown), humidityValue, pressureValue, uvLabel, uvValue, showDetails,
//   sunElevation (deg; places the shader's sun / moon),
//   day1..day5 (Day VM), reveal (trigger)
//   Day VM: name, high, low, condition, visible, night
//   FontAsset "Roboto" (referenced, supplied by the card)

const CONDS = [
  "sunny", "clearNight", "partlyCloudy", "cloudy", "fog", "rainy", "pouring", "snowy",
  "snowyRainy", "hail", "lightning", "lightningRainy", "windy", "windyVariant", "exceptional",
];
const condId = (c) => `0:${801 + CONDS.indexOf(c)}`;
const WHITE = "FFFFFFFF";

// ---- ids -------------------------------------------------------------------
let nextId = 2000;
const id = () => `0:${nextId++}`;

// ---- deterministic randomness ---------------------------------------------
let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const r = (lo, hi) => lo + rand() * (hi - lo);
const f = (n) => Number(n.toFixed(2));

// ---- condition sets ---------------------------------------------------------
const SETS = {
  clear: ["sunny", "clearNight", "partlyCloudy", "windy", "windyVariant"],
  grey: ["cloudy", "exceptional", "snowy", "snowyRainy", "hail"],
  storm: ["rainy", "pouring", "lightning", "lightningRainy"],
  fog: ["fog"],
  sunny: ["sunny", "partlyCloudy"],
  lightClouds: ["partlyCloudy", "windy", "windyVariant"],
  heavyClouds: ["cloudy", "exceptional", "snowy", "snowyRainy", "hail", "fog"],
  rain: ["rainy", "pouring", "lightningRainy", "snowyRainy"],
  pour: ["pouring"],
  snow: ["snowy", "snowyRainy", "hail"],
  lightning: ["lightning", "lightningRainy"],
  wind: ["windy", "windyVariant"],
  // icon parts
  iSun: ["sunny"],
  iMoon: ["clearNight"],
  iSunSmall: ["partlyCloudy"],
  iCloudFront: ["partlyCloudy"],
  iCloudLight: ["cloudy", "exceptional", "windyVariant", "fog"],
  iCloudDark: ["rainy", "pouring", "lightning", "lightningRainy", "snowy", "snowyRainy", "hail"],
  iRain: ["rainy", "pouring", "lightningRainy", "snowyRainy"],
  iSnow: ["snowy", "snowyRainy", "hail"],
  iBolt: ["lightning", "lightningRainy"],
  iFog: ["fog"],
  iWind: ["windy"],
  iWindLow: ["windyVariant"],
};

// ---- converters -------------------------------------------------------------
// Opacity for a set = max(0, 1 - (index - k)^2) summed over its conditions,
// eased over 0.6 s so a condition change crossfades instead of snapping.
const converters = [];
const TO_NUMBER = "0:850";
const EASE = id();
converters.push(`<DataConverterInterpolator interpolationType="linear" duration="0.6" name="Crossfade" id="${EASE}"/>`);
const INVERT = id();
converters.push(`<DataConverterRangeMapper minInput="0" maxInput="1" minOutput="1" maxOutput="0" name="Invert" id="${INVERT}"/>`);

const group = (name, ids) => {
  const gid = id();
  converters.push(`<DataConverterGroup name="${name}" id="${gid}">
${ids.map((c) => `    <DataConverterGroupItem converterId="${c}"/>`).join("\n")}
</DataConverterGroup>`);
  return gid;
};
const NIGHT = group("Night Opacity", [TO_NUMBER, EASE]);
const DAY = group("Day Opacity", [TO_NUMBER, INVERT, EASE]);
// Boolean "show" → LayoutComponentStyle.displayValue (flex 0, none 1).
const SHOW_TO_DISPLAY = group("Show To Display", [TO_NUMBER, INVERT]);
const showBind = (path) => `<DataBindContext sourcePathIds="${path}" propertyKey="596" converterId="${SHOW_TO_DISPLAY}"/>`;

const setConverter = {};
for (const [name, conds] of Object.entries(SETS)) {
  const fid = id();
  const terms = conds.map((c) => {
    const k = CONDS.indexOf(c);
    return `    <FormulaTokenFunction functionType="1"/>
    <FormulaTokenValue operationValue="0"/>
    <FormulaTokenArgumentSeparator/>
    <FormulaTokenValue operationValue="1"/>
    <FormulaTokenOperation operationType="1"/>
    <FormulaTokenFunction functionType="6"/>
    <FormulaTokenInput/>
    <FormulaTokenOperation operationType="1"/>
    <FormulaTokenValue operationValue="${k}"/>
    <FormulaTokenArgumentSeparator/>
    <FormulaTokenValue operationValue="2"/>
    <FormulaTokenParenthesisClose/>
    <FormulaTokenParenthesisClose/>`;
  });
  converters.push(`<DataConverterFormula name="Is ${name}" id="${fid}">
${terms.join("\n    <FormulaTokenOperation operationType=\"0\"/>\n")}
</DataConverterFormula>`);
  setConverter[name] = group(`${name} Opacity`, [TO_NUMBER, fid, EASE]);
}

// Weighted condition value: sum of weight_k * max(0, 1 - (index - k)^2), eased.
const weightedConverter = (name, weights) => {
  const fid = id();
  const terms = Object.entries(weights).map(([c, w]) => {
    const k = CONDS.indexOf(c);
    if (k < 0) throw new Error(`unknown condition ${c}`);
    return `    <FormulaTokenValue operationValue="${w}"/>
    <FormulaTokenOperation operationType="2"/>
    <FormulaTokenFunction functionType="1"/>
    <FormulaTokenValue operationValue="0"/>
    <FormulaTokenArgumentSeparator/>
    <FormulaTokenValue operationValue="1"/>
    <FormulaTokenOperation operationType="1"/>
    <FormulaTokenFunction functionType="6"/>
    <FormulaTokenInput/>
    <FormulaTokenOperation operationType="1"/>
    <FormulaTokenValue operationValue="${k}"/>
    <FormulaTokenArgumentSeparator/>
    <FormulaTokenValue operationValue="2"/>
    <FormulaTokenParenthesisClose/>
    <FormulaTokenParenthesisClose/>`;
  });
  converters.push(`<DataConverterFormula name="${name}" id="${fid}">
${terms.join("\n    <FormulaTokenOperation operationType=\"0\"/>\n")}
</DataConverterFormula>`);
  return group(`${name} Eased`, [TO_NUMBER, fid, EASE]);
};

// How much of the sky is cloud, and how stormy the clouds look, per condition.
const CLOUD_COVERAGE = weightedConverter("Cloud Coverage", {
  partlyCloudy: 0.42, cloudy: 0.85, fog: 0.2, rainy: 0.9, pouring: 1, snowy: 0.8,
  snowyRainy: 0.9, hail: 0.9, lightning: 0.92, lightningRainy: 1, windy: 0.25,
  windyVariant: 0.6, exceptional: 0.75,
});
const CLOUD_DARKNESS = weightedConverter("Cloud Darkness", {
  cloudy: 0.25, fog: 0.15, rainy: 0.6, pouring: 0.8, snowy: 0.2, snowyRainy: 0.45,
  hail: 0.55, lightning: 0.85, lightningRainy: 0.9, windyVariant: 0.15, exceptional: 0.3,
});

// Formula tokens, written left to right as infix (see `rive docs data`, Converters).
const T = {
  v: (n) => `<FormulaTokenValue operationValue="${n}"/>`,
  op: (o) => `<FormulaTokenOperation operationType="${{ "+": 0, "-": 1, "*": 2, "/": 3 }[o]}"/>`,
  fn: (name) => `<FormulaTokenFunction functionType="${{ min: 0, max: 1, sqrt: 5, pow: 6, cos: 9, sin: 10 }[name]}"/>`,
  input: "<FormulaTokenInput/>",
  sep: "<FormulaTokenArgumentSeparator/>",
  open: "<FormulaTokenParenthesisOpen/>",
  close: "<FormulaTokenParenthesisClose/>",
};
const formula = (name, tokens) => {
  const fid = id();
  converters.push(`<DataConverterFormula name="${name}" id="${fid}">\n    ${tokens.join("\n    ")}\n</DataConverterFormula>`);
  return fid;
};
// clamp01(x) = min(1, max(0, x)); `inner` are the tokens of x.
const clamp01 = (inner) => [T.fn("min"), T.v(1), T.sep, T.fn("max"), T.v(0), T.sep, ...inner, T.close, T.close];
// Under the current weather the forecast row keeps 20 points above it (the
// card is 20 points shorter, so the gap below it, to the pills, shrinks).
const CURRENT_GAP = group("Current Gap", [TO_NUMBER, formula("Current Gap Points", [T.input, T.op("*"), T.v(20)])]);
// |input - 0.5| as sqrt((input - 0.5)^2)
const distFromFull = [T.fn("sqrt"), T.fn("pow"), T.input, T.op("-"), T.v(0.5), T.sep, T.v(2), T.close, T.close];

// Moon phase (0 new, 0.5 full) → which half is lit, and the terminator ellipse.
const MOON_R = 11;
// Within NEW_MOON of new moon the crescent would be thinner than a pixel and
// render as a broken dotted rim, so the moon is drawn fully dark instead.
const NEW_MOON = 0.015;
const MOON_RIGHT_LIT = formula("Moon Right Lit", [
  ...clamp01([T.open, T.v(0.5), T.op("-"), T.input, T.close, T.op("*"), T.v(1000)]), T.op("*"),
  ...clamp01([T.open, T.input, T.op("-"), T.v(NEW_MOON), T.close, T.op("*"), T.v(1000)]),
]);
const MOON_LEFT_LIT = formula("Moon Left Lit", [
  ...clamp01([T.open, T.input, T.op("-"), T.v(0.5), T.close, T.op("*"), T.v(1000)]), T.op("*"),
  ...clamp01([T.open, T.v(1 - NEW_MOON), T.op("-"), T.input, T.close, T.op("*"), T.v(1000)]),
]);
const MOON_GIBBOUS = formula("Moon Gibbous", clamp01([T.open, T.v(0.25), T.op("-"), ...distFromFull, T.close, T.op("*"), T.v(1000)]));
const MOON_CRESCENT = formula("Moon Crescent", clamp01([T.open, ...distFromFull, T.op("-"), T.v(0.25), T.close, T.op("*"), T.v(1000)]));
// Terminator width = 2R·|cos 2πp|. For the dark (crescent) overlay it is
// capped at 0.8 so a crescent stays at least ~1.5 px wide on screen; the lit
// (gibbous) overlay is uncapped so the full moon is a full disc.
const absCos = [T.fn("sqrt"), T.fn("pow"), T.fn("cos"), T.v(6.2831853), T.op("*"), T.input, T.close, T.sep, T.v(2), T.close, T.close];
const MOON_LIT_WIDTH = formula("Moon Lit Terminator Width", [T.v(2 * MOON_R), T.op("*"), ...absCos]);
const MOON_DARK_WIDTH = formula("Moon Dark Terminator Width", [T.v(2 * MOON_R), T.op("*"), T.fn("min"), T.v(0.8), T.sep, ...absCos, T.close]);

// Time of day (TimeOfDay enum: morning 0, day 1, evening 2, night 3) → eased 0..1.
const todIndicator = (name, k) => group(`${name} Eased`, [TO_NUMBER, formula(name, [
  T.fn("max"), T.v(0), T.sep, T.v(1), T.op("-"), T.fn("pow"), T.input, T.op("-"), T.v(k), T.sep, T.v(2), T.close, T.close,
]), EASE]);
const MORNING = todIndicator("Is Morning", 0);
const EVENING = todIndicator("Is Evening", 2);
// Sun elevation (degrees) → eased 0..1 that is 1 at or below `lo` and 0 at or
// above `hi`. The sky follows the sun through the whole sunrise / sunset cycle
// with a cascade of these: golden hour, blue hour and night each fade in over
// the one before as the sun goes down (and back out as it rises).
const sunBelow = (name, lo, hi) => group(`${name} Eased`, [
  formula(name, clamp01([T.open, T.v(hi), T.op("-"), T.input, T.close, T.op("/"), T.v(hi - lo)])),
  EASE,
]);
const GOLDEN_HOUR = sunBelow("Golden Hour", 4, 12);
const BLUE_HOUR = sunBelow("Blue Hour", -4, 1);
const NIGHT_SKY = sunBelow("Night Sky", -12, -5);
// Moon phase (0 new, 0.5 full) → how much darker a moonless night is:
// 0.5 at new moon, none at full: 0.5 · (0.5 + 0.5 · cos 2πp), eased.
const MOONLESS_DARK = group("Moonless Dark Eased", [formula("Moonless Dark", [
  T.v(0.5), T.op("*"), T.open, T.v(0.5), T.op("+"), T.v(0.5), T.op("*"), T.fn("cos"), T.v(6.2831853), T.op("*"), T.input, T.close, T.close,
]), EASE]);
const SHADER_NIGHT = sunBelow("Night Light", -8, -1);

const WEATHER_COND = "0:600-0:601";
const IS_NIGHT = "0:600-0:602";
// View-model paths the scene and icons bind to. Both artboards share the
// scene, so this is switched before each one is built.
const CARD_VM = { cond: WEATHER_COND, night: IS_NIGHT, wind: "0:600-0:607", moon: "0:600-0:608", tod: "0:600-0:630", sun: "0:600-0:638", sunPath: "0:600-0:639", moonPath: "0:600-0:640", fog: "0:600-0:649",
  cover: "0:600-0:656", highCloud: "0:600-0:657", clearing: "0:600-0:658" };
const DETAILS_VM = { cond: "0:1600-0:1601", night: "0:1600-0:1602", wind: "0:1600-0:1606", moon: "0:1600-0:1607", tod: "0:1600-0:1640", sun: "0:1600-0:1641", sunPath: "0:1600-0:1642", moonPath: "0:1600-0:1643", fog: "0:1600-0:1644",
  cover: "0:1600-0:1645", highCloud: "0:1600-0:1646", clearing: "0:1600-0:1647" };
let VM = CARD_VM;
const bindOpacity = (path, converter) =>
  `<DataBindContext sourcePathIds="${path}" propertyKey="18" converterId="${converter}"/>`;
const showFor = (set, path = VM.cond) => bindOpacity(path, setConverter[set]);

// ---- animations ---------------------------------------------------------------
// Each loop runs on its own state machine layer.
// Timelines belong to one artboard, so each artboard collects its own set.
let anims = []; // { name, frames, loop, keyed: [{objectId, key, frames:[[frame,value]]}] }
const anim = (name, frames, loop = "loop") => {
  const a = { name, frames, loop, keyed: [], id: id() };
  anims.push(a);
  return a;
};
let A;
const resetAnims = () => {
  anims = [];
  A = {
  spin: anim("Sun Spin", 1800),
  bob: anim("Cloud Bob", 240),
  glow: anim("Glow Pulse", 360),
  flash: anim("Lightning", 420),
  bolt: anim("Bolt Flash", 150),
  };
};
resetAnims();
const key = (a, objectId, prop, frames, ease = true) => a.keyed.push({ objectId, prop, frames, ease });
const PROP = { x: 13, y: 14, rotation: 15, scaleX: 16, scaleY: 17, opacity: 18, scriptValue: 243 };

const renderKeyFrame = ([frame, value, kind], ease, last) =>
  kind === "hold"
    ? `<KeyFrameDouble value="${value}" frame="${frame}" interpolationType="hold"/>`
    : kind === "out" && !last // ease out: fast start, soft landing
    ? `<KeyFrameDouble value="${value}" frame="${frame}" interpolationType="cubic"><CubicEaseInterpolator x1="0.22" y1="1" x2="0.36" y2="1"/></KeyFrameDouble>`
    : ease && !last
    ? `<KeyFrameDouble value="${value}" frame="${frame}" interpolationType="cubic"><CubicEaseInterpolator x1="0.42" y1="0" x2="0.58" y2="1"/></KeyFrameDouble>`
    : `<KeyFrameDouble value="${value}" frame="${frame}" interpolationType="linear"/>`;

const renderAnim = (a) => {
  const byObject = new Map();
  for (const k of a.keyed) {
    if (!byObject.has(k.objectId)) byObject.set(k.objectId, []);
    byObject.get(k.objectId).push(k);
  }
  const objects = [...byObject.entries()].map(([objectId, props]) => `
        <KeyedObject objectId="${objectId}">${props.map((p) => `
            <KeyedProperty propertyKey="${PROP[p.prop]}">
                ${p.frames.map((fr, i) => renderKeyFrame(fr, p.ease, i === p.frames.length - 1)).join("\n                ")}
            </KeyedProperty>`).join("")}
        </KeyedObject>`).join("");
  return `<LinearAnimation loopValue="${a.loop}" duration="${a.frames}" name="${a.name}" id="${a.id}">${objects}
    </LinearAnimation>`;
};

// ---- shapes -----------------------------------------------------------------------
const fill = (color) => `<Fill name="Fill"><SolidColor colorValue="${color}" name="C"/></Fill>`;
const softFill = (color, strength) =>
  `<Fill fillRule="clockwise" name="Soft Fill"><SolidColor colorValue="${color}" name="C"/><Feather strength="${strength}" name="Feather"/></Fill>`;
const ellipse = (x, y, w, h = w) => `<Ellipse x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" originX="0.5" originY="0.5" name="E"/>`;
const rect = (x, y, w, h, radius = 0) =>
  `<Rectangle x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" originX="0" originY="0" cornerRadiusTL="${radius}" name="R"/>`;
const shape = (name, body, attrs = "", sid = id()) => `<Shape ${attrs} name="${name}" id="${sid}">${body}</Shape>`;
const node = (name, body, attrs = "", nid = id()) => `<Node ${attrs} name="${name}" id="${nid}">${body}</Node>`;

/** A soft cloud blob centred on (0,0), about 2.4 × size wide. */
const cloudBlob = (size) =>
  ellipse(-size * 0.7, size * 0.1, size * 1.1, size * 0.8) +
  ellipse(0, -size * 0.15, size * 1.3, size * 1.1) +
  ellipse(size * 0.75, size * 0.12, size, size * 0.75);

// ---- background scene ------------------------------------------------------------
const W = 600; // art is laid out for the widest card; narrower cards crop it
let H = 230; // scene height; the details artboard sets its own

const skyBox = (name, top, bottom, set) => {
  const lid = id();
  const sid = id();
  return `<LayoutComponent clip="false" width="100" height="100" styleId="${sid}" name="${name}" id="${lid}">
    <LayoutComponentStyle positionTypeValue="absolute" widthUnitsValue="percent" heightUnitsValue="percent"
        positionLeft="0" positionLeftUnitsValue="points" positionRight="0" positionRightUnitsValue="points"
        positionTop="0" positionTopUnitsValue="points" positionBottom="0" positionBottomUnitsValue="points"
        name="${name} Style" id="${sid}"/>
    ${set ? showFor(set) : ""}
    <Fill name="Sky"><LinearGradient startX="0" startY="0" endX="0" endY="${H}" name="G">
        <GradientStop colorValue="${top}" position="0"/>
        <GradientStop colorValue="${bottom}" position="1"/>
    </LinearGradient></Fill>
</LayoutComponent>`;
};

// The card's background scene (its reveal fades it in).
const CARD_SCENE = "0:690";
// The sun's light bleeding over the card's text (fades in with the top row).
const CARD_LIGHT_BLEED = "0:691";
// Shader clouds script asset (clouds.luau + clouds.wgsl); one per file.
const CLOUDS_SCRIPT = id();
// Temperature graph across the forecast columns (tempgraph.luau).
const GRAPH_SCRIPT = id();

// ---- colour: OKLCH ----------------------------------------------------------------
// OKLab as lightness, chroma and hue. Rive stores sRGB, so colours are
// written or adjusted here in OKLCH and converted when the scene is built.
const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.max(v, 0) ** (1 / 2.4) - 0.055);
/** sRGB bytes → OKLCH { l, c, h } (h in radians). */
const toOklch = (r, g, b) => {
  const [lr, lg, lb] = [r, g, b].map((v) => toLinear(v / 255));
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, c: Math.hypot(a, bb), h: Math.atan2(bb, a) };
};
/** OKLCH → sRGB bytes, clipped to what a screen can show. */
const fromOklch = ({ l, c, h }) => {
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const [L, M, S] = [l + 0.3963377774 * a + 0.2158037573 * b, l - 0.1055613458 * a - 0.0638541728 * b,
    l - 0.0894841775 * a - 1.291485548 * b].map((v) => v ** 3);
  return [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S].map((v) => Math.round(Math.min(1, Math.max(0, toSrgb(v))) * 255));
};
/** A colour written in OKLCH (hue in degrees), as the AARRGGBB Rive takes. */
const oklch = (l, c, h, alpha = "FF") =>
  alpha + fromOklch({ l, c, h: (h * Math.PI) / 180 }).map((v) => v.toString(16).padStart(2, "0").toUpperCase()).join("");

/** The animated sky behind an artboard, bound to the current VM paths. */
function buildScene(sceneId = id()) {
// One sky per phase of the sun, each with a gradient per sky type
// ([top, horizon]). Later phases are drawn over earlier ones, faded in by the
// sun's elevation, so the sky moves smoothly through the day.
// Written in OKLCH: oklch(lightness 0..1, chroma, hue in degrees). The three
// are independent to the eye, so a palette is easy to tune by hand: change
// the hue and it is the same colour in another tint; the lightness, and
// nothing else shifts.
const SKIES = {
  day: {
    clear: [oklch(0.559, 0.147, 255.3), oklch(0.769, 0.091, 249.1)],
    grey: [oklch(0.562, 0.036, 251.3), oklch(0.720, 0.023, 250.3)],
    storm: [oklch(0.371, 0.027, 252.8), oklch(0.502, 0.023, 250.6)],
    fog: [oklch(0.622, 0.018, 245.2), oklch(0.786, 0.013, 248.0)],
  },
  // Under an overcast (grey, storm, fog) the low sun can't reach the sky you
  // see: no sunset colours, just a cool blue-grey, lit by the fading
  // skylight, darkening as the light goes. Clear skies keep the glow.
  morningGold: {
    clear: [oklch(0.613, 0.101, 255.7), oklch(0.855, 0.074, 53.9)],
    grey: [oklch(0.491, 0.044, 268.4), oklch(0.652, 0.035, 264.3)],
    storm: [oklch(0.329, 0.025, 265.6), oklch(0.449, 0.030, 265.3)],
    fog: [oklch(0.572, 0.026, 266.7), oklch(0.708, 0.021, 263.0)],
  },
  eveningGold: {
    clear: [oklch(0.518, 0.080, 276.3), oklch(0.770, 0.152, 51.6)],
    grey: [oklch(0.473, 0.042, 269.3), oklch(0.630, 0.037, 266.7)],
    storm: [oklch(0.321, 0.025, 265.6), oklch(0.438, 0.028, 264.2)],
    fog: [oklch(0.562, 0.026, 266.7), oklch(0.695, 0.021, 263.0)],
  },
  // Blue hour: a deep, saturated blue overhead fading to soft lavender low
  // down when clear; slate greys under cloud.
  blue: {
    clear: [oklch(0.317, 0.120, 265.5), oklch(0.601, 0.096, 284.5)],
    grey: [oklch(0.304, 0.042, 268.5), oklch(0.422, 0.044, 267.6)],
    storm: [oklch(0.236, 0.024, 267.0), oklch(0.324, 0.027, 264.1)],
    fog: [oklch(0.353, 0.031, 267.3), oklch(0.467, 0.031, 266.3)],
  },
  night: {
    clear: [oklch(0.201, 0.058, 266.5), oklch(0.358, 0.080, 263.3)],
    grey: [oklch(0.259, 0.027, 260.0), oklch(0.364, 0.030, 256.2)],
    storm: [oklch(0.198, 0.016, 256.8), oklch(0.298, 0.021, 254.2)],
    fog: [oklch(0.291, 0.017, 255.7), oklch(0.399, 0.018, 254.7)],
  },
};
// The skies are drawn a little more vivid than these palettes, so the
// weather's colours read at a glance: their chroma is raised in OKLCH,
// which leaves hue and lightness as they are. clouds.wgsl does the same to
// what it draws over them (its CHROMA).
const SKY_CHROMA = 1.25;
const vivid = (argb) => {
  const lch = toOklch(...[2, 4, 6].map((i) => parseInt(argb.slice(i, i + 2), 16)));
  return argb.slice(0, 2) + fromOklch({ ...lch, c: lch.c * SKY_CHROMA }).map((v) => v.toString(16).padStart(2, "0").toUpperCase()).join("");
};
const skySet = (label, palette) =>
  ["clear", "grey", "storm", "fog"].map((set) => skyBox(`Sky ${set} ${label}`, ...palette[set].map(vivid), set)).join("");
const daySky = node("Day Sky", skySet("Day", SKIES.day));
const goldenSky = node("Golden Hour Sky", `
    ${bindOpacity(VM.sun, GOLDEN_HOUR)}
    ${node("Morning Gold", `${bindOpacity(VM.tod, MORNING)}${skySet("Morning Gold", SKIES.morningGold)}`)}
    ${node("Evening Gold", skySet("Evening Gold", SKIES.eveningGold))}`);
const blueSky = node("Blue Hour Sky", `${bindOpacity(VM.sun, BLUE_HOUR)}${skySet("Blue Hour", SKIES.blue)}`);
// Without moonlight the night is darker: a deep navy veil over the night sky
// (under the stars), strongest at new moon.
const moonlessDark = (() => {
  const lid = id();
  const sid = id();
  return `<LayoutComponent clip="false" width="100" height="100" styleId="${sid}" name="Moonless Dark" id="${lid}">
    <LayoutComponentStyle positionTypeValue="absolute" widthUnitsValue="percent" heightUnitsValue="percent"
        positionLeft="0" positionLeftUnitsValue="points" positionRight="0" positionRightUnitsValue="points"
        positionTop="0" positionTopUnitsValue="points" positionBottom="0" positionBottomUnitsValue="points"
        name="Moonless Dark Style" id="${sid}"/>
    ${bindOpacity(VM.moon, MOONLESS_DARK)}
    <Fill name="Fill"><SolidColor colorValue="FF03060F" name="C"/></Fill>
</LayoutComponent>`;
})();
const nightSky = node("Night Sky", `${bindOpacity(VM.sun, NIGHT_SKY)}${moonlessDark}${skySet("Night", SKIES.night)}`);

// The sun and moon (with their glow) are drawn by the cloud shader, so clouds
// can pass in front of them and be lit towards them.

// Stars, the Milky Way and shooting stars are drawn by the cloud shader.

// Rain and snow are drawn by the cloud shader (clouds.wgsl), with depth.

// Fog is drawn by the cloud shader: an even veil over the scene.

// Lightning: the bolts themselves are drawn by the cloud shader (a new
// branching channel for every strike), lit through the clouds; the shader's
// `flash` input and a faint flash of the whole sky share one timeline here.
// Each strike flickers like a real one: a faint leader, a bright return
// stroke, a couple of re-strikes down the same channel, then a fade.
// Three strikes per 7 s loop, unevenly spaced.
const STRIKES = [{ at: 90 }, { at: 262 }, { at: 338 }];
const strikeKeys = (at, peak = 1) => [
  [0, 0, "hold"], [at, peak * 0.3, "hold"], [at + 2, peak, "hold"], [at + 5, peak * 0.08, "hold"],
  [at + 9, peak * 0.9, "hold"], [at + 12, peak * 0.12, "hold"], [at + 17, peak * 0.7], [at + 21, peak * 0.3],
  [at + 34, 0, "hold"], [420, 0, "hold"],
];
const skyFlash = id();
key(A.flash, skyFlash, "opacity", [[0, 0, "hold"], ...STRIKES.flatMap(({ at }) => strikeKeys(at, 0.08).slice(1, -1)), [420, 0, "hold"]], false);
const cloudFlashInput = id();
key(A.flash, cloudFlashInput, "scriptValue", [[0, 0, "hold"], ...STRIKES.flatMap(({ at }) => strikeKeys(at, 1).slice(1, -1)), [420, 0, "hold"]], false);
const absBox = (name, body, lid = id()) => {
  const sid = id();
  return `<LayoutComponent clip="false" width="100" height="100" styleId="${sid}" name="${name}" id="${lid}">
    <LayoutComponentStyle positionTypeValue="absolute" widthUnitsValue="percent" heightUnitsValue="percent"
        positionLeft="0" positionLeftUnitsValue="points" positionRight="0" positionRightUnitsValue="points"
        positionTop="0" positionTopUnitsValue="points" positionBottom="0" positionBottomUnitsValue="points"
        name="${name} Style" id="${sid}"/>
    ${body}
</LayoutComponent>`;
};
const lightning = absBox("Lightning", `${showFor("lightning")}
    ${absBox("Sky Flash", `<Fill name="Fill"><SolidColor colorValue="FFE8EEFF" name="C"/></Fill>`, skyFlash)}`);

// A light scrim: the text colour adapts to the sky, so this only evens out
// the brightest spots (kept faint so it does not dull the sun).
const scrim = absBox("Scrim", `<Fill name="Fill"><LinearGradient startX="0" startY="0" endX="0" endY="${H}" name="G">
        <GradientStop colorValue="10000000" position="0"/>
        <GradientStop colorValue="05000000" position="0.45"/>
        <GradientStop colorValue="1F000000" position="1"/>
    </LinearGradient></Fill>`);

// Shader clouds (clouds.luau + clouds.wgsl), drifting left to right.
const scriptInput = (name, path, converter) => `<ScriptInputNumber propertyValue="0" name="${name}">
            <DataBindContext sourcePathIds="${path}" propertyKey="243" converterId="${converter}"/>
        </ScriptInputNumber>`;
const clouds = absBox("Clouds", `<ScriptedLayout scriptAssetId="${CLOUDS_SCRIPT}" name="Clouds Shader" id="${id()}">
        ${scriptInput("coverage", VM.cond, CLOUD_COVERAGE)}
        ${scriptInput("darkness", VM.cond, CLOUD_DARKNESS)}
        ${scriptInput("night", VM.sun, SHADER_NIGHT)}
        ${scriptInput("morning", VM.tod, MORNING)}
        ${scriptInput("evening", VM.tod, EVENING)}
        ${scriptInput("lightning", VM.cond, setConverter.lightning)}
        ${scriptInput("rain", VM.cond, setConverter.rain)}
        ${scriptInput("pour", VM.cond, setConverter.pour)}
        ${scriptInput("snow", VM.cond, setConverter.snow)}
        ${scriptInput("fog", VM.fog, EASE)}
        <ScriptInputNumber propertyValue="-1" name="cloudCover">
            <DataBindContext sourcePathIds="${VM.cover}" propertyKey="243"/>
        </ScriptInputNumber>
        <ScriptInputNumber propertyValue="-1" name="highCloud">
            <DataBindContext sourcePathIds="${VM.highCloud}" propertyKey="243"/>
        </ScriptInputNumber>
        ${scriptInput("clearing", VM.clearing, EASE)}
        <ScriptInputNumber propertyValue="0" name="flash" id="${cloudFlashInput}"/>
        ${scriptInput("sunElevation", VM.sun, EASE)}
        ${scriptInput("sunPath", VM.sunPath, EASE)}
        ${scriptInput("moonPath", VM.moonPath, EASE)}
        <ScriptInputNumber propertyValue="0.3" name="moonPhase">
            <DataBindContext sourcePathIds="${VM.moon}" propertyKey="243"/>
        </ScriptInputNumber>
        <ScriptInputNumber propertyValue="-1" name="wind">
            <DataBindContext sourcePathIds="${VM.wind}" propertyKey="243"/>
        </ScriptInputNumber>
    </ScriptedLayout>`);

// The first sibling draws on top, so everything below is listed front to back.
return absBox("Scene", `
    <Fill name="Base">${`<SolidColor colorValue="FF4A5868" name="C"/>`}</Fill>
    ${scrim}
    ${lightning}
    ${clouds}
    ${nightSky}
    ${blueSky}
    ${goldenSky}
    ${daySky}`, sceneId);
}

/**
 * The sun's light bleeding over the text: the cloud script in overlay mode,
 * in a box above the content (listed before it, as the first sibling draws on
 * top). Bound to the current VM paths, like the scene.
 */
function buildLightBleed(lid = id()) {
  const sid = id();
  const input = (name, path, converter) => `<ScriptInputNumber propertyValue="0" name="${name}">
            <DataBindContext sourcePathIds="${path}" propertyKey="243"${converter ? ` converterId="${converter}"` : ""}/>
        </ScriptInputNumber>`;
  return `<LayoutComponent clip="false" width="100" height="100" styleId="${sid}" name="Light Bleed" id="${lid}">
    <LayoutComponentStyle positionTypeValue="absolute" widthUnitsValue="percent" heightUnitsValue="percent"
        positionLeft="0" positionLeftUnitsValue="points" positionRight="0" positionRightUnitsValue="points"
        positionTop="0" positionTopUnitsValue="points" positionBottom="0" positionBottomUnitsValue="points"
        name="Light Bleed Style" id="${sid}"/>
    <ScriptedLayout scriptAssetId="${CLOUDS_SCRIPT}" name="Light Bleed Shader" id="${id()}">
        ${input("coverage", VM.cond, CLOUD_COVERAGE)}
        ${input("darkness", VM.cond, CLOUD_DARKNESS)}
        ${input("sunElevation", VM.sun, EASE)}
        ${input("sunPath", VM.sunPath, EASE)}
        ${input("wind", VM.wind)}
        <ScriptInputNumber propertyValue="1" name="overlay"/>
    </ScriptedLayout>
</LayoutComponent>`;
}

// ---- icons --------------------------------------------------------------------------
// Soft "frosted glass" icons: a milky, slightly see-through cloud with a bright
// rim and inner sheen, light from the sun / bolt behind it glowing through
// (clipped to the cloud), a glossy sun with pill rays. Drawn in a 48×48 box.
// Parts are listed front to back (first draws on top). `path` is the
// condition this copy follows; `night` switches sun → moon.
const MOON_LIT = "FFF4EED6";
const MOON_DARK = "FF4A5262";

const grad = (stops, x0, y0, x1, y1) => `<LinearGradient startX="${f(x0)}" startY="${f(y0)}" endX="${f(x1)}" endY="${f(y1)}" name="G">
        ${stops.map(([c, pos]) => `<GradientStop colorValue="${c}" position="${pos}"/>`).join("")}
    </LinearGradient>`;
const gradFill = (stops, x0, y0, x1, y1) => `<Fill name="Fill">${grad(stops, x0, y0, x1, y1)}</Fill>`;
const gradStroke = (w, stops, x0, y0, x1, y1, extra = "") => `<Stroke thickness="${w}" cap="round" join="round" name="Stroke">${grad(stops, x0, y0, x1, y1)}${extra}</Stroke>`;

// A closed outline of circular arcs (angles in radians, increasing clockwise on
// screen), each joined to the next by a straight line where they don't meet.
const arcOutline = (arcs) => {
  const pts = [];
  for (const { cx, cy, r, from, to } of arcs) {
    const n = Math.max(1, Math.ceil((to - from) / (Math.PI / 2) - 1e-6));
    const step = (to - from) / n;
    const k = (4 / 3) * Math.tan(step / 4) * r;
    for (let i = 0; i <= n; i++) {
      const a = from + step * i;
      pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), inRot: a - Math.PI / 2, inDist: i > 0 ? k : 0, outRot: a + Math.PI / 2, outDist: i < n ? k : 0 });
    }
  }
  const merged = [];
  for (const p of pts) {
    const last = merged[merged.length - 1];
    if (last && Math.hypot(last.x - p.x, last.y - p.y) < 0.01) Object.assign(last, { outRot: p.outRot, outDist: p.outDist });
    else merged.push({ ...p });
  }
  return `<PointsPath isClosed="true" name="Outline">${merged.map((p) =>
    `<CubicDetachedVertex x="${f(p.x)}" y="${f(p.y)}" inRotation="${f(p.inRot)}" inDistance="${f(p.inDist)}" outRotation="${f(p.outRot)}" outDistance="${f(p.outDist)}"/>`).join("")}</PointsPath>`;
};

// The cloud: a big lobe on the left, a smaller one on the right, a flat base.
// Centred on (0, 0): 35 wide, 23 tall.
const CLOUD_OUTLINE = (() => {
  const L = { cx: -6, cy: 0, r: 11.5 };
  const R = { cx: 9, cy: 3, r: 8.5 };
  const dx = R.cx - L.cx, dy = R.cy - L.cy, d = Math.hypot(dx, dy);
  const a = (L.r ** 2 - R.r ** 2 + d ** 2) / (2 * d);
  const h = Math.sqrt(L.r ** 2 - a ** 2);
  const mx = L.cx + (a * dx) / d, my = L.cy + (a * dy) / d;
  const notch = { x: mx + (h * dy) / d, y: my - (h * dx) / d }; // the upper crossing
  const toNotchL = Math.atan2(notch.y - L.cy, notch.x - L.cx) + 2 * Math.PI;
  const fromNotchR = Math.atan2(notch.y - R.cy, notch.x - R.cx);
  return arcOutline([
    { ...L, from: Math.PI / 2, to: toNotchL },
    { ...R, from: fromNotchR, to: Math.PI / 2 },
  ]);
})();
const CLOUD_PALETTES = {
  light: { body: [["F2FBFCFE", 0], ["EBD5DCE7", 1]], rim: [["F2FFFFFF", 0], ["40FFFFFF", 0.55], ["73FFFFFF", 1]], shade: "261A2A4A" },
  dark: { body: [["F2C3CAD5", 0], ["EE8D97A6", 1]], rim: [["CCFFFFFF", 0], ["26FFFFFF", 0.55], ["4DFFFFFF", 1]], shade: "331A2238" },
};
/** The glass cloud centred on (0, 0); `inner` is drawn inside it, clipped to it. */
const cloudArt = (palette, inner = "") => {
  const body = id();
  const c = CLOUD_PALETTES[palette];
  return `
    ${shape("Rim", CLOUD_OUTLINE + gradStroke(1.6, c.rim, 0, -11.5, 0, 11.5))}
    ${node("Inside", `<ClippingShape sourceId="${body}" fillRule="nonZero" name="Clip"/>
        ${shape("Sheen", ellipse(-8, -6, 13, 6) + softFill("66FFFFFF", 3))}
        ${inner}
        ${shape("Base Shade", ellipse(0, 12, 38, 9) + softFill(c.shade, 4))}`)}
    ${shape("Body", CLOUD_OUTLINE + gradFill(c.body, 0, -11.5, 0, 11.5), "", body)}
    ${shape("Shadow", CLOUD_OUTLINE + softFill("2E0A1A33", 4), `y="2.5"`)}`;
};

/** Glossy sun centred on (0, 0): an 18-wide disc and eight rounded rays. */
const sunArt = () => {
  const rays = id();
  key(A.spin, rays, "rotation", [[0, 0], [1800, 6.2831855]], false);
  const ray = (i) => node(`Ray ${i}`, shape("Pill",
    rect(-1.6, -17.5, 3.2, 5.6, 1.6) + gradFill([["FFFFE47E", 0], ["FFFFC53D", 1]], 0, -17.5, 0, -11.9)), `rotation="${f((i * Math.PI) / 4)}"`);
  return `
    ${shape("Highlight", ellipse(-3, -4, 8, 5) + softFill("80FFFFFF", 2.5))}
    ${shape("Disc", ellipse(0, 0, 18) + gradFill([["FFFFE27A", 0], ["FFFFB347", 0.7], ["FFFF9A3D", 1]], -5, -8, 6, 9))}
    ${node("Rays", Array.from({ length: 8 }, (_, i) => ray(i)).join(""), "", rays)}
    ${shape("Glow", ellipse(0, 0, 30) + softFill("4DFFD54F", 6))}`;
};

const BOLT = `<PointsPath isClosed="true" name="Bolt">
        <StraightVertex x="27.5" y="27"/><StraightVertex x="19" y="38.5"/><StraightVertex x="24.5" y="38.5"/>
        <StraightVertex x="21.5" y="47"/><StraightVertex x="31.5" y="34.5"/><StraightVertex x="26" y="34.5"/>
        <StraightVertex x="29.5" y="27"/></PointsPath>`;

// `night`: true → follows the artboard's isNight; a path → that boolean (a
// forecast slot's own night flag); false → always day.
const icon = (label, path, night) => {
  const nightPath = night === true ? VM.night : night;
  const part = (set, body) => node(`${label} ${set}`, `${showFor(set, path)}${body}`);
  const dayOnly = (body) => (nightPath ? node(`${label} Day`, `${bindOpacity(nightPath, DAY)}${body}`) : body);
  const nightOnly = (body) => (nightPath ? node(`${label} Night`, `${bindOpacity(nightPath, NIGHT)}${body}`) : "");

  const sun = (x, y, scale) => node("Sun", sunArt(), `x="${x}" y="${y}" scaleX="${scale}" scaleY="${scale}"`);
  // The moon follows Weather.moonPhase: two lit half discs over a dark disc,
  // and a terminator ellipse (|cos 2πp| wide) that is lit when gibbous and
  // dark when crescent. Listed front to back.
  const moon = (x, y, scale) => {
    const R = MOON_R;
    const k = f(0.5523 * R);
    const half = `<PointsPath isClosed="true" name="Half">
            <CubicDetachedVertex x="0" y="${-R}" inRotation="1.5707964" inDistance="0" outRotation="0" outDistance="${k}"/>
            <CubicMirroredVertex x="${R}" y="0" rotation="1.5707964" distance="${k}"/>
            <CubicDetachedVertex x="0" y="${R}" inRotation="0" inDistance="${k}" outRotation="-1.5707964" outDistance="0"/>
        </PointsPath>`;
    const phaseBind = (key, conv) => `<DataBindContext sourcePathIds="${VM.moon}" propertyKey="${key}" converterId="${conv}"/>`;
    // The dark terminator is a hair taller than the lit halves it covers, so
    // their anti-aliased edges don't leak a light rim.
    const terminator = (name, color, conv, widthConv, extra = 0) => shape(name,
      `${phaseBind(18, conv)}<Ellipse width="${2 * R}" height="${2 * R + extra}" originX="0.5" originY="0.5" name="E">${phaseBind(20, widthConv)}</Ellipse>${fill(color)}`);
    return node("Moon", `
        ${terminator("Lit Terminator", MOON_LIT, MOON_GIBBOUS, MOON_LIT_WIDTH)}
        ${terminator("Dark Terminator", MOON_DARK, MOON_CRESCENT, MOON_DARK_WIDTH, 1)}
        ${shape("Right Half", `${phaseBind(18, MOON_RIGHT_LIT)}${half}${fill(MOON_LIT)}`)}
        ${shape("Left Half", `${phaseBind(18, MOON_LEFT_LIT)}${half}${fill(MOON_LIT)}`, `scaleX="-1"`)}
        ${shape("Dark Disc", ellipse(0, 0, 2 * R) + fill(MOON_DARK))}
        ${shape("Glow", ellipse(0, 0, 2 * R + 10) + softFill("33F4EED6", 4))}`, `x="${x}" y="${y}" scaleX="${scale}" scaleY="${scale}"`);
  };
  const cloud = (x, y, scale, palette, inner = "") => {
    const bob = id();
    key(A.bob, bob, "y", [[0, y], [120, y - 1.5], [240, y]]);
    return node("Cloud", cloudArt(palette, inner), `x="${x}" y="${y}" scaleX="${scale}" scaleY="${scale}"`, bob);
  };
  // Light behind the cloud showing through it, in the cloud's own coordinates.
  const glowInside = (name, x, y, w, color, strength) => shape(name, ellipse(x, y, w) + softFill(color, strength));
  const pill = (x, y, w, h) => rect(x, y, w, h, h / 2);
  const glassBars = (name, bars) => shape(name, bars.map(([x, y, w]) => pill(x, y, w, 3.4)).join("") +
    gradFill([["F2FFFFFF", 0], ["B3E3EAF3", 1]], 0, 14, 0, 46) + gradStroke(0.8, [["CCFFFFFF", 0], ["33FFFFFF", 1]], 0, 14, 0, 46));
  const drops = [[17, 35], [24.5, 38], [32, 35]];
  // The bolt flashes: dim most of the time, then a strike and a re-strike,
  // every 2.5 s; the light inside the cloud flashes with it.
  const bolt = id();
  const boltLight = id();
  const flashKeys = (dim) => [[0, dim, "hold"], [20, 1, "hold"], [23, dim + 0.15, "hold"], [27, 1], [40, 0.6], [62, dim, "hold"],
    [150, dim, "hold"]];
  key(A.bolt, bolt, "opacity", flashKeys(0.4), false);
  key(A.bolt, boltLight, "opacity", flashKeys(0.15), false);

  return `
    ${part("iFog", glassBars("Fog Bars", [[9, 34.5, 30], [14, 40.5, 24]]))}
    ${part("iWindLow", glassBars("Wind Bars Low", [[7, 35, 26], [15, 41, 20]]))}
    ${part("iCloudFront", cloud(21, 31, 0.85, "light", `
        ${dayOnly(glowInside("Sun Through", 11.8, -16.5, 34, "8CFFAA55", 7))}
        ${nightOnly(glowInside("Moon Through", 11.8, -16.5, 30, "4DE6ECFF", 7))}`))}
    ${part("iCloudLight", cloud(24, 23, 1.1, "light"))}
    ${part("iCloudDark", cloud(24, 20, 1.05, "dark", part("iBolt", node("Bolt Light", glowInside("Bolt Through", 4, 10, 18, "B3FFCB52", 4), "", boltLight))))}
    ${part("iBolt", node("Bolt", `
        ${shape("Bolt Edge", BOLT + `<Stroke thickness="0.9" join="round" name="S"><SolidColor colorValue="FFFFF2B0" name="C"/></Stroke>`)}
        ${shape("Bolt Body", BOLT + gradFill([["FFFFE566", 0], ["FFFFAE1F", 1]], 0, 27, 0, 47))}
        ${shape("Bolt Glow", BOLT + `<Stroke thickness="4" join="round" name="S"><SolidColor colorValue="99FFC233" name="C"/><Feather strength="3" name="F"/></Stroke>`)}`, "", bolt))}
    ${part("iRain", shape("Drops", drops.map(([x, y]) => pill(x, y, 2.8, 7.5)).join("") +
      gradFill([["FFC4E3FF", 0], ["FF6FB1FF", 1]], 0, 35, 0, 46), `rotation="0.22" x="5" y="-5"`))}
    ${part("iSnow", node("Flakes", `
        ${shape("Flake Cores", drops.map(([x, y]) => ellipse(x + 1.4, y + 4, 4.6)).join("") + gradFill([["FFFFFFFF", 0], ["FFDCE6F2", 1]], 0, 36, 0, 45))}
        ${shape("Flake Glow", drops.map(([x, y]) => ellipse(x + 1.4, y + 4, 7)).join("") + softFill("4DFFFFFF", 2))}`))}
    ${part("iWind", glassBars("Wind Bars", [[9, 16, 30], [9, 23, 24], [9, 30, 18]]))}
    ${part("iSunSmall", dayOnly(sun(31, 17, 0.72)))}
    ${part("iSunSmall", nightOnly(moon(31, 17, 0.85)))}
    ${part("iSun", dayOnly(sun(24, 24, 1.2)))}
    ${part("iSun", nightOnly(moon(24, 24, 1.2)))}
    ${part("iMoon", moon(24, 24, 1.2))}`;
};

const iconSlot = (label, lid, sid, w, h, path, night) => {
  const scale = Math.min(w, h) / 48;
  const x = (w - 48 * scale) / 2;
  const y = (h - 48 * scale) / 2;
  return `<LayoutComponent clip="false" width="${w}" height="${h}" styleId="${sid}" name="${label}" id="${lid}">
    <LayoutComponentStyle layoutWidthScaleType="fixed" layoutHeightScaleType="fixed" name="${label} Style" id="${sid}"/>
    ${node(`${label} Art`, icon(label, path, night), `x="${f(x)}" y="${f(y)}" scaleX="${f(scale)}" scaleY="${f(scale)}"`)}
</LayoutComponent>`;
};

// ---- text and layout ---------------------------------------------------------------
// `truncate`: true → one line, fills the row, ends in "…" when too long;
// "nowrap" → one line at its natural width (times, values that must not break).
// Card text colours follow the sky (dark text on bright skies): INK / INK_MUTED
// bind a paint to the Weather view model's textColor / textMuted.
// Text weight, on Roboto's variable `wght` axis (100..900, regular 400).
const TEXT_WEIGHT = 500;
const WGHT_TAG = 2003265652; // "wght"
const weightAxis = `<TextStyleAxis tag="${WGHT_TAG}" axisValue="${TEXT_WEIGHT}" name="Weight"/>`;
const INK = "ink";
const INK_MUTED = "inkMuted";
const INK_PATHS = { [INK]: "0:600-0:643", [INK_MUTED]: "0:600-0:644" };
const INK_DEFAULTS = { [INK]: "FFFFFFFF", [INK_MUTED]: "D9FFFFFF" };
const solid = (color) => INK_PATHS[color]
  ? `<SolidColor colorValue="${INK_DEFAULTS[color]}" name="C"><DataBindContext sourcePathIds="${INK_PATHS[color]}" propertyKey="37"/></SolidColor>`
  : `<SolidColor colorValue="${color}" name="C"/>`;
// A soft halo behind adaptive text, in the opposite tone (a faint shadow
// behind white text, a faint glow behind dark), so it keeps its contrast on
// mid-grey skies and passing clouds. Colour from Weather.textHalo.
const halo = (size) => `
        <Stroke thickness="${f(Math.max(1, size * 0.06))}" join="round" name="Halo"><SolidColor colorValue="18000000" name="C"><DataBindContext sourcePathIds="0:600-0:645" propertyKey="37"/></SolidColor><Feather strength="${f(Math.max(1.5, size * 0.1))}" name="F"/></Stroke>`;
const text = (tid, styleId, name, size, color, path, literal, truncate = false) => `
<Text ${truncate ? 'wrapValue="noWrap" ' : ""}${truncate === true ? 'overflowValue="ellipsis" ' : ""}name="${name}" id="${tid}">
    <LayoutParticipant layoutWidthScaleType="${truncate === true ? "fill" : "hug"}" layoutHeightScaleType="hug" name="${name} Layout"/>
    <TextStylePaint fontSize="${size}" fontAssetId="0:900" name="${name} Style" id="${styleId}">
${INK_PATHS[color] ? halo(size) : ""}
        <Fill name="Fill">${solid(color)}</Fill>
        ${weightAxis}
    </TextStylePaint>
    <TextValueRun styleId="${styleId}" text="${literal}" name="${name} Run">
        <DataBindContext sourcePathIds="${path}" propertyKey="268"/>
    </TextValueRun>
</Text>`;

// Sample forecast shown before the card writes real data (and in the
// Playground). Graph heights are computed from the highs like the card does
// (coldest 0, warmest 1), so line and numbers always agree.
const days = [
  ["Sun", "7°", "2°", "partlyCloudy"], ["Mon", "10°", "3°", "partlyCloudy"], ["Tue", "9°", "3°", "rainy"],
  ["Wed", "5°", "1°", "sunny"], ["Thu", "4°", "1°", "cloudy"],
];
const sampleHighs = days.map(([, high]) => parseFloat(high));
const graphHeight = (i) => {
  const lo = Math.min(...sampleHighs);
  const hi = Math.max(...sampleHighs);
  return hi > lo ? f((sampleHighs[i] - lo) / (hi - lo)) : 0.5;
};
const dayCol = (i) => {
  const b = 100 + i * 10;
  const p = `0:600-0:${610 + i}`;
  return `
<LayoutComponent clip="false" styleId="0:${b + 1}" name="Day ${i}" id="0:${b}">
    <LayoutComponentStyle flexDirectionValue="column" layoutAlignmentType="topCenter"
        gapVertical="6" layoutWidthScaleType="fill" layoutHeightScaleType="hug" name="Day ${i} Style" id="0:${b + 1}"/>
    <DataBindContext sourcePathIds="${p}-0:705" propertyKey="18" converterId="0:850"/>
    ${text(`0:${b + 2}`, `0:${b + 3}`, `Day ${i} Name`, 13, INK, `${p}-0:701`, `D${i}NAME`)}
    ${iconSlot(`Day ${i} Icon`, `0:${b + 4}`, `0:${b + 5}`, 26, 26, `${p}-0:704`, `${p}-0:706`)}
    ${text(`0:${b + 6}`, `0:${b + 7}`, `Day ${i} High`, 13, INK, `${p}-0:702`, `D${i}HI`)}
    ${text(`0:${b + 8}`, `0:${b + 9}`, `Day ${i} Low`, 13, INK_MUTED, `${p}-0:703`, `D${i}LO`)}
</LayoutComponent>`;
};

// Temperature graph: a smooth line through the day columns, between the high and
// low rows. Drawn by tempgraph.luau, which takes its width from the layout, so
// it lines up with the columns at any card width. Listed after the columns so
// it draws behind their text.
const GRAPH_TOP = 58; // points below the top of the Days row's content
// Absolute boxes ignore the row's padding, so while the current weather shows
// (and the row has CURRENT_GAP's 20 points of top padding) the graph moves
// down with the text.
const GRAPH_TOP_SHIFT = group("Graph Top", [TO_NUMBER, formula("Graph Top Points", [T.v(GRAPH_TOP), T.op("+"), T.open, T.input, T.op("*"), T.v(20), T.close])]);
const GRAPH_HEIGHT = 24;
const tempGraph = (() => {
  const sid = id();
  return `<LayoutComponent clip="false" width="100" height="${GRAPH_HEIGHT}" styleId="${sid}" name="Temperature Graph" id="${id()}">
    <LayoutComponentStyle positionTypeValue="absolute" widthUnitsValue="percent"
        positionLeft="0" positionLeftUnitsValue="points" positionRight="0" positionRightUnitsValue="points"
        positionTop="${GRAPH_TOP}" positionTopUnitsValue="points"
        layoutWidthScaleType="fixed" layoutHeightScaleType="fixed" name="Temperature Graph Style" id="${sid}">
        <DataBindContext sourcePathIds="0:600-0:609" propertyKey="518" converterId="${GRAPH_TOP_SHIFT}"/></LayoutComponentStyle>
    <ScriptedLayout scriptAssetId="${GRAPH_SCRIPT}" name="Graph" id="${id()}">
        ${[1, 2, 3, 4, 5].map((i) => `<ScriptInputNumber propertyValue="-1" name="t${i}">
            <DataBindContext sourcePathIds="0:600-0:${610 + i}-0:707" propertyKey="243"/>
        </ScriptInputNumber>`).join("\n        ")}
        <ScriptInputColor propertyValue="FFFFFFFF" name="color">
            <DataBindContext sourcePathIds="${INK_PATHS[INK]}" propertyKey="836"/>
        </ScriptInputColor>
    </ScriptedLayout>
</LayoutComponent>`;
})();

// ---- third row: wind (arrow + speed), humidity, pressure, UV -------------------------
const W_ = (n) => `0:600-0:${n}`;
const ROW_WIND_ARROW = group("Row Wind Arrow", [
  formula("Row Bearing To Radians", [T.open, T.input, T.op("+"), T.v(180), T.close, T.op("*"), T.v(0.017453292)]),
  EASE,
]);
const ROW_HIDE_IF_NEGATIVE = formula("Row Hide If Negative", clamp01([T.open, T.input, T.op("+"), T.v(0.5), T.close, T.op("*"), T.v(1000)]));
const MUTED = "B3FFFFFF";
// Frosted glass for a rounded box `h` points tall. Rive has no backdrop blur,
// so it is suggested instead: a milky fill that is brighter at the top, a
// hairline rim catching the light along the top edge, and a faint shadow rim
// along the bottom.
const glass = (h) => `<Fill name="Glass"><LinearGradient startX="0" startY="0" endX="0" endY="${h}" name="G">
        <GradientStop colorValue="38FFFFFF" position="0"/>
        <GradientStop colorValue="1AFFFFFF" position="1"/>
    </LinearGradient></Fill>
    <Stroke thickness="1" name="Rim"><LinearGradient startX="0" startY="0" endX="0" endY="${h}" name="G">
        <GradientStop colorValue="73FFFFFF" position="0"/>
        <GradientStop colorValue="14FFFFFF" position="0.55"/>
        <GradientStop colorValue="1A000000" position="1"/>
    </LinearGradient></Stroke>`;
const PILL_H = 26;
// (Unused while the pills are liquid glass, drawn by glass.wgsl.) Each
// pill's rim highlight faces the sun / moon: the card writes the unit
// vector from the pill to the light (pillNLightX / Y), and the rim gradient
// runs from the side facing the light (bright) to the far side (shadow).
// The box's middle is assumed (pills hug their text, so widths vary a little).
const PILL_MID = { x: 38, y: PILL_H / 2 };
const PILL_REACH = 50;
const pillRimConverter = (name, mid, sign) => group(`${name} Eased`, [
  formula(name, [T.v(mid), T.op("+"), T.open, T.input, T.op("*"), T.v(sign * PILL_REACH), T.close]),
  EASE,
]);
const PILL_RIM = {
  startX: pillRimConverter("Pill Rim Start X", PILL_MID.x, 1),
  startY: pillRimConverter("Pill Rim Start Y", PILL_MID.y, 1),
  endX: pillRimConverter("Pill Rim End X", PILL_MID.x, -1),
  endY: pillRimConverter("Pill Rim End Y", PILL_MID.y, -1),
};
const pillLightPath = (n, axis) => `0:600-0:${690 + n * 2 + (axis === "y" ? 1 : 0)}`;
const pillGlass = (n) => {
  const bind = (key, axis, conv) => `<DataBindContext sourcePathIds="${pillLightPath(n, axis)}" propertyKey="${key}" converterId="${conv}"/>`;
  return `<Fill name="Glass"><LinearGradient startX="0" startY="0" endX="0" endY="${PILL_H}" name="G">
        <GradientStop colorValue="14FFFFFF" position="0"/>
        <GradientStop colorValue="08FFFFFF" position="1"/>
    </LinearGradient></Fill>
    <Stroke thickness="1" name="Rim"><LinearGradient startX="${PILL_MID.x}" startY="${PILL_MID.y - PILL_REACH}" endX="${PILL_MID.x}" endY="${PILL_MID.y + PILL_REACH}" name="G">
        ${bind(42, "x", PILL_RIM.startX)}
        ${bind(33, "y", PILL_RIM.startY)}
        ${bind(34, "x", PILL_RIM.endX)}
        ${bind(35, "y", PILL_RIM.endY)}
        <GradientStop colorValue="8CFFFFFF" position="0.3"><DataBindContext sourcePathIds="0:600-0:646" propertyKey="38"/></GradientStop>
        <GradientStop colorValue="14FFFFFF" position="0.5"/>
        <GradientStop colorValue="409CC4FF" position="0.7"><DataBindContext sourcePathIds="0:600-0:648" propertyKey="38"/></GradientStop>
    </LinearGradient><Feather strength="0.3" name="Soft"><DataBindContext sourcePathIds="0:600-0:647" propertyKey="749"/></Feather></Stroke>`;
};
// Each pill's glass capsule is drawn by glass.wgsl, which can't see the
// pill's opacity (scripts read transforms only). So each pill carries an
// empty marker whose x scale is animated in step with the pill's opacity;
// glass.luau reads that as how much of the capsule to show.
const PILL_FADES = [id(), id(), id(), id()];
const itemBox = (name, body, lid = id(), pill = 0) => {
  const sid = id();
  const radius = PILL_H / 2;
  // Sized to its contents. A zero-size marker pinned to its right edge lets
  // glass.luau read the pill's width (scripts see positions, not sizes) to
  // draw it as liquid glass.
  const endSid = id();
  return `<LayoutComponent clip="false" height="${PILL_H}" styleId="${sid}" name="${name}" id="${lid}">
    <LayoutComponentStyle flexDirectionValue="row" layoutAlignmentType="centerLeft" gapHorizontal="5"
        paddingLeft="11" paddingRight="12"
        cornerRadiusTL="${radius}" cornerRadiusTR="${radius}" cornerRadiusBL="${radius}" cornerRadiusBR="${radius}"
        layoutWidthScaleType="hug" layoutHeightScaleType="fixed" name="${name} Style" id="${sid}"/>
    <LayoutComponent clip="false" width="0" height="0" styleId="${endSid}" name="${name} End" id="${id()}">
        <LayoutComponentStyle positionTypeValue="absolute" positionRight="0" positionRightUnitsValue="points"
            positionTop="0" positionTopUnitsValue="points"
            layoutWidthScaleType="fixed" layoutHeightScaleType="fixed" name="${name} End Style" id="${endSid}"/>
    </LayoutComponent>
    ${pill ? node(`${name} Fade`, "", "", PILL_FADES[pill - 1]) : glass(PILL_H)}
    ${body}
</LayoutComponent>`;
};
const iconBox = (name, art, width = 14, artId = id()) => {
  const sid = id();
  return `<LayoutComponent clip="false" width="${width}" height="14" styleId="${sid}" name="${name}" id="${id()}">
    <LayoutComponentStyle layoutWidthScaleType="fixed" layoutHeightScaleType="fixed" name="${name} Style" id="${sid}"/>
    ${node(`${name} Art`, art, "", artId)}
</LayoutComponent>`;
};
// Icon parts the reveal animates once their pill has landed.
const WIND_ART = id();
const DROP_NODES = [id(), id(), id()]; // small, big, side: the order they pop up in
const NEEDLE = id();
const NEEDLE_REST = 0.7; // radians: pointing up and to the right
const windArrowIcon = iconBox("Wind Icon", node("Wind Arrow", `
    <DataBindContext sourcePathIds="${W_(632)}" propertyKey="18" converterId="${ROW_HIDE_IF_NEGATIVE}"/>
    <DataBindContext sourcePathIds="${W_(632)}" propertyKey="15" converterId="${ROW_WIND_ARROW}"/>
    ${shape("Head", `<PointsPath isClosed="true" name="P"><StraightVertex x="0" y="-6.5"/><StraightVertex x="4" y="0.5"/><StraightVertex x="0" y="-1.5"/><StraightVertex x="-4" y="0.5"/></PointsPath><Fill name="Fill">${solid(INK)}</Fill>`)}
    ${shape("Tail", rect(-0.75, -1.5, 1.5, 7.5, 0.75) + `<Fill name="Fill">${solid(INK_MUTED)}</Fill>`)}`, `x="7" y="7"`), 14, WIND_ART);
// Humidity as a cluster of three drops that fill in thirds, left to right:
//   under 33 %: the small drop filled, the big one outlined, the side one hidden
//   33–66 %:    small and big filled, the side one outlined
//   66 % up:    all three filled
// Each step crossfades (eased) as humidity crosses it.
const humidityStep = (name, at) => group(`${name} Eased`, [
  formula(name, clamp01([T.open, T.input, T.op("-"), T.v(at - 0.5), T.close, T.op("*"), T.v(2)])),
  EASE,
]);
const HUMIDITY_33 = humidityStep("Humidity Over 33", 33);
const HUMIDITY_66 = humidityStep("Humidity Over 66", 66);
// A drop `scale` × 9 wide and × 12 tall, its origin at the bottom middle (so
// it grows up from where it sits when scaled).
const dropPath = (k) => `<PointsPath isClosed="true" name="P">
        <StraightVertex x="0" y="${f(-12 * k)}"/>
        <CubicDetachedVertex x="${f(4.5 * k)}" y="${f(-4.5 * k)}" inRotation="-2.0" inDistance="${f(3 * k)}" outRotation="1.5707964" outDistance="${f(2.5 * k)}"/>
        <CubicMirroredVertex x="0" y="0" rotation="3.1415927" distance="${f(2.5 * k)}"/>
        <CubicDetachedVertex x="${f(-4.5 * k)}" y="${f(-4.5 * k)}" inRotation="1.5707964" inDistance="${f(2.5 * k)}" outRotation="-1.1415927" outDistance="${f(3 * k)}"/>
    </PointsPath>`;
const humidityOpacity = (conv) => conv ? `<DataBindContext sourcePathIds="${W_(641)}" propertyKey="18" converterId="${conv}"/>` : "";
// Drawn like the other pill icons: flat, in the card's ink. A full drop is
// solid; an empty one is its outline. Where one drop passes in front of
// another, the one behind stops short of it, leaving a hairline gap (it is
// clipped to everywhere but a slightly enlarged copy of the one in front),
// so the three read apart in a single colour.
// outlineOn / fillOn: the converter that shows each (null: always shown).
const DROP_GAP = 1.0;   // points between a drop and the one behind it
const humidityDrop = (name, nid, x, y, k, outlineOn, fillOn, behind = "") => node(name, `
    ${behind ? `<ClippingShape sourceId="${behind}" fillRule="evenOdd" name="Clip"/>` : ""}
    ${shape(`${name} Water`, humidityOpacity(fillOn) + dropPath(k) + `<Fill name="Fill">${solid(INK)}</Fill>`)}
    ${shape(`${name} Outline`, humidityOpacity(outlineOn) + dropPath(k) + `<Stroke thickness="1.1" join="round" name="S">${solid(INK)}</Stroke>`)}`,
  `x="${x}" y="${y}"`, nid);
/** Everywhere except a drop (at x, y, size k) enlarged by the gap: what a drop behind it is clipped to. */
const outsideDrop = (name, x, y, k) => {
  const sid = id();
  const grown = k + (2 * DROP_GAP + 1.1) / 9;                // its outline's half-width and the gap, each side
  return [sid, shape(name, `<PointsPath isClosed="true" name="All">
        <StraightVertex x="-40" y="-40"/><StraightVertex x="40" y="-40"/><StraightVertex x="40" y="40"/><StraightVertex x="-40" y="40"/>
    </PointsPath>` + dropPath(grown), `x="${x}" y="${f(y + 6 * (grown - k))}"`, sid)];
};
// Arranged as a cluster: the big drop in the middle; the small one in front
// of its left shoulder; the side one behind its right shoulder, raised.
// They fill from left to right: the small one always, the big one from a
// third, the side one from two thirds (each shows as an outline one step
// before it fills).
const DROPS = { small: [3.0, 11.4, 0.5], big: [8.8, 13.9, 0.95], side: [14.4, 9.8, 0.68] };
const [outsideSmall, outsideSmallShape] = outsideDrop("Outside Small Drop", ...DROPS.small);
const [outsideBig, outsideBigShape] = outsideDrop("Outside Big Drop", ...DROPS.big);
const dropIcon = iconBox("Humidity Icon", `
    ${humidityDrop("Small Drop", DROP_NODES[0], ...DROPS.small, null, null)}
    ${humidityDrop("Big Drop", DROP_NODES[1], ...DROPS.big, null, HUMIDITY_33, outsideSmall)}
    ${humidityDrop("Side Drop", DROP_NODES[2], ...DROPS.side, HUMIDITY_33, HUMIDITY_66, outsideBig)}
    ${outsideSmallShape}
    ${outsideBigShape}`, 18);
const gaugeIcon = iconBox("Pressure Icon", `
    ${node("Needle Pivot", shape("Needle", `<Rectangle x="-0.6" y="-4" width="1.2" height="5" originX="0" originY="0" cornerRadiusTL="0.6" name="R"/><Fill name="Fill">${solid(INK)}</Fill>`), `rotation="${NEEDLE_REST}" x="7" y="7"`, NEEDLE)}
    ${shape("Dial", `${ellipse(7, 7, 11)}<Stroke thickness="1.4" name="S">${solid(INK_MUTED)}</Stroke>`)}`);
const rowText = (tid, sid, name, path, literal, color = INK) => text(tid, sid, name, 12, color, path, literal, "nowrap");
const detailsRow = (() => {
  const sid = "0:661";
  return `<LayoutComponent clip="false" styleId="${sid}" name="Details Row" id="0:660">
    <LayoutComponentStyle flexDirectionValue="row" layoutAlignmentType="spaceBetweenCenter" paddingTop="8"
        layoutWidthScaleType="fill" layoutHeightScaleType="hug" name="Details Row Style" id="${sid}">${showBind(W_(636))}</LayoutComponentStyle>
    ${itemBox("Wind Item", windArrowIcon + rowText("0:670", "0:671", "Wind Value", W_(631), "8 km/h"), "0:680", 1)}

    ${itemBox("Humidity Item", dropIcon + rowText("0:672", "0:673", "Humidity Value", W_(633), "85%"), "0:681", 2)}

    ${itemBox("Pressure Item", gaugeIcon + rowText("0:674", "0:675", "Pressure Value", W_(634), "1030 hPa"), "0:682", 3)}

    ${itemBox("UV Item", text("0:676", "0:677", "UV Label", 11, INK_MUTED, W_(637), "UV", "nowrap") + rowText("0:678", "0:679", "UV Value", W_(635), "2"), "0:683", 4)}
</LayoutComponent>`;
})();

// Physical layers, drawn separately by glass.luau (Weather.layerMode: 0 all,
// 1 the world behind the window, 2 what's on the glass) so its shader can
// refract each correctly.
const WORLD_VISIBLE = formula("World Visible", clamp01([T.open, T.v(1.5), T.op("-"), T.input, T.close, T.op("*"), T.v(10)]));
const GLASS_VISIBLE = formula("Glass Visible", clamp01([T.fn("sqrt"), T.fn("pow"), T.input, T.op("-"), T.v(1), T.sep, T.v(2), T.close, T.close, T.op("*"), T.v(10)]));
const layerBox = (name, conv, body) => {
  const sid = id();
  return `<LayoutComponent clip="false" width="100" height="100" styleId="${sid}" name="${name}" id="${id()}">
    <LayoutComponentStyle positionTypeValue="absolute" widthUnitsValue="percent" heightUnitsValue="percent"
        positionLeft="0" positionLeftUnitsValue="points" positionRight="0" positionRightUnitsValue="points"
        positionTop="0" positionTopUnitsValue="points" positionBottom="0" positionBottomUnitsValue="points"
        name="${name} Style" id="${sid}"/>
    <DataBindContext sourcePathIds="0:600-0:642" propertyKey="18" converterId="${conv}"/>
    ${body}
</LayoutComponent>`;
};
const worldLayer = (body) => layerBox("World Layer", WORLD_VISIBLE, body);
const glassLayer = (name, body) => layerBox(name, GLASS_VISIBLE, body);

// The card's corner radius (points) follows Weather.cornerRadius: in Home
// Assistant the card writes the dashboard theme's own card radius there, so
// it matches the cards around it; this is the value everywhere else (the
// previewer, the film).
const CARD_RADIUS = 26;
const CORNER_PATH = "0:600-0:659";
const card = `
    <LayoutComponent clip="true" width="400" height="262" styleId="0:21" name="Card" id="0:20">
        <LayoutComponentStyle flexDirectionValue="column"
            cornerRadiusTL="${CARD_RADIUS}" cornerRadiusTR="${CARD_RADIUS}" cornerRadiusBL="${CARD_RADIUS}" cornerRadiusBR="${CARD_RADIUS}"
            layoutWidthScaleType="fill" layoutHeightScaleType="fill" name="Card Style" id="0:21">
            ${[640, 641, 642, 643].map((key) => `<DataBindContext sourcePathIds="${CORNER_PATH}" propertyKey="${key}"/>`).join("")}
        </LayoutComponentStyle>
      ${glassLayer("Light Bleed Layer", buildLightBleed(CARD_LIGHT_BLEED))}
      <LayoutComponent clip="false" styleId="0:23" name="Content" id="0:22">
        <LayoutComponentStyle flexDirectionValue="column" layoutAlignmentType="spaceBetweenStart"
            paddingLeft="16" paddingRight="16" paddingTop="16" paddingBottom="16"
            layoutWidthScaleType="fill" layoutHeightScaleType="fill" name="Content Style" id="0:23"/>
        <DataBindContext sourcePathIds="0:600-0:642" propertyKey="18" converterId="${GLASS_VISIBLE}"/>

        <LayoutComponent clip="false" styleId="0:31" name="Top Row" id="0:30">
            <LayoutComponentStyle flexDirectionValue="row" layoutAlignmentType="centerLeft" gapHorizontal="14"
                layoutWidthScaleType="fill" layoutHeightScaleType="hug" name="Top Row Style" id="0:31">${showBind("0:600-0:609")}</LayoutComponentStyle>
            <LayoutComponent clip="false" styleId="0:35" name="Title" id="0:34">
                <LayoutComponentStyle flexDirectionValue="column" layoutAlignmentType="centerLeft" gapVertical="2"
                    layoutWidthScaleType="fill" layoutHeightScaleType="hug" name="Title Style" id="0:35"/>
                ${text("0:40", "0:41", "Condition", 24, INK, "0:600-0:603", "CONDITION", true)}
                ${text("0:42", "0:43", "Location", 14, INK_MUTED, "0:600-0:604", "LOCATION", true)}
                ${text(id(), id(), "Date Time", 12, INK_MUTED, "0:600-0:651", "Thu, Nov 12, 7:05 PM", true)}
            </LayoutComponent>
            <LayoutComponent clip="false" styleId="0:37" name="Temperature Block" id="0:36">
                <LayoutComponentStyle flexDirectionValue="column" layoutAlignmentType="centerRight" gapVertical="2"
                    layoutWidthScaleType="hug" layoutHeightScaleType="hug" name="Temperature Block Style" id="0:37"/>
                ${text("0:44", "0:45", "Temperature", 32, INK, "0:600-0:605", "TEMP")}
                ${text("0:46", "0:47", "High Low", 13, INK_MUTED, "0:600-0:606", "HILO")}
            </LayoutComponent>
        </LayoutComponent>

        <LayoutComponent clip="false" styleId="0:51" name="Days" id="0:50">
            <LayoutComponentStyle flexDirectionValue="row" layoutAlignmentType="topCenter"
                layoutWidthScaleType="fill" layoutHeightScaleType="hug" name="Days Style" id="0:51">${showBind("0:600-0:610")}
                <DataBindContext sourcePathIds="0:600-0:609" propertyKey="514" converterId="${CURRENT_GAP}"/></LayoutComponentStyle>
            ${[1, 2, 3, 4, 5].map(dayCol).join("\n")}
            ${tempGraph}
        </LayoutComponent>
        ${detailsRow}
      </LayoutComponent>
        ${worldLayer(buildScene(CARD_SCENE))}
    </LayoutComponent>`;

// ---- state machine: one layer per looping animation ---------------------------------
// ---- reveal: the card stays empty until it fires `reveal` --------------------------------
// The steps overlap, each starting before the last has finished: the
// background fades in, the top row fades in, the forecast row fades in while
// rising a little, and the third-row pills spring up one by one. Rows are
// offset with `y`, which layout boxes add on top of their laid-out position.
// Frames at 60 fps.
const TOP_ROW = "0:30";
const DAYS_ROW = "0:50";
const PILL_IDS = ["0:680", "0:681", "0:682", "0:683"];
const FPS = 60;
const hidden = { name: "Card Hidden", frames: 1, loop: "oneShot", keyed: [], id: id() };
const reveal = { name: "Card Reveal", frames: 0, loop: "oneShot", keyed: [], id: id() };
const revealKey = (objectId, prop, from, frames, ease = true) => {
  key(hidden, objectId, prop, [[0, from]], false);
  key(reveal, objectId, prop, frames, ease);
  reveal.frames = Math.max(reveal.frames, ...frames.map(([frame]) => frame));
};
const fadeIn = (objectId, start, length) => revealKey(objectId, "opacity", 0, [[0, 0], [start, 0, "out"], [start + length, 1]]);

/**
 * A pill launched upwards from `drop` points below its place by an
 * underdamped spring: it overshoots, swings back and settles, each swing
 * smaller. Sampled every other frame (the samples are close enough that
 * linear steps between them read as a smooth curve) until it is within
 * 0.1 point of rest. `period` is the swing time in seconds; `damping` the
 * damping ratio (below 1 bounces).
 */
const springKeys = (start, drop, period, damping) => {
  const w = (2 * Math.PI) / period; // damped angular frequency
  const decay = (damping * w) / Math.sqrt(1 - damping * damping);
  const keys = [[0, drop], [start, drop]];
  for (let frame = 2; ; frame += 2) {
    const t = frame / FPS;
    // Starts at rest at +drop: y = drop · e^(-decay t) · (cos wt + decay/w · sin wt)
    const y = drop * Math.exp(-decay * t) * (Math.cos(w * t) + (decay / w) * Math.sin(w * t));
    if (Math.exp(-decay * t) * drop < 0.1) {
      keys.push([start + frame, 0]);
      return keys;
    }
    keys.push([start + frame, f(y)]);
  }
};

// Everything below is timed at SLOW × its base length.
const SLOW = 1.6;
const slow = (frames) => Math.round(frames * SLOW);
fadeIn(CARD_SCENE, 0, slow(26));
fadeIn(TOP_ROW, slow(8), slow(22));
fadeIn(CARD_LIGHT_BLEED, slow(8), slow(22));
fadeIn(DAYS_ROW, slow(18), slow(24));
revealKey(DAYS_ROW, "y", 12, [[0, 12], [slow(18), 12, "out"], [slow(46), 0]]);
// Each pill starts a little later than the gap before, and springs softer and
// slower than the one before it.
// The pills' entrance: each springs up from `drop` points below, a little
// after the one before, softer and slower; once a pill has landed (most of
// a swing after it starts) its icon comes alive: the wind arrow blows in
// from the left, the humidity drops pop up one after another, the pressure
// needle swings over to its reading. `emit(objectId, prop, from, frames,
// ease)` receives each keyed property; `pace` stretches every timing.
const at = (keys, rest) => keys.map(([frame, v, kind]) => [frame, f(rest + v), kind]);
const pillEntrance = (emit, start, pace, drop) => {
  const t = (frames) => Math.round(frames * pace);
  const iconStarts = [];
  let pillStart = start;
  PILL_IDS.forEach((pill, i) => {
    const period = (0.34 + 0.07 * i) * pace;
    const fade = [[0, 0], [pillStart, 0, "out"], [pillStart + t(10), 1]];
    emit(pill, "opacity", 0, fade, true);
    emit(PILL_FADES[i], "scaleX", 0, fade, true);
    emit(pill, "y", drop, springKeys(pillStart, drop, period, 0.38), false);
    iconStarts.push(pillStart + Math.round(period * FPS * 0.8));
    pillStart += t(5 + 2 * i);
  });
  const [wind, humidity, pressure] = iconStarts;
  emit(WIND_ART, "x", -7, springKeys(wind, -7, 0.32 * pace, 0.45), false);
  emit(WIND_ART, "opacity", 0, [[0, 0], [wind, 0], [wind + t(8), 1]], true);
  DROP_NODES.forEach((dropNode, j) => {
    const keys = at(springKeys(humidity + t(5) * j, -1, 0.26 * pace, 0.4), 1);
    emit(dropNode, "scaleX", 0, keys, false);
    emit(dropNode, "scaleY", 0, keys, false);
  });
  const swing = -2.1; // starts pointing left, low
  emit(NEEDLE, "rotation", NEEDLE_REST + swing, at(springKeys(pressure, swing, 0.4 * pace, 0.35), NEEDLE_REST), false);
};
pillEntrance(revealKey, slow(30), SLOW, 18);

// The pills play their entrance again, slower than on load (a change of
// values is not an arrival: each pill takes its time, well apart from the
// last) and from a little less far, whenever what they show changes: the
// card fires `pillsRefresh`. On its own layer, which otherwise rests on an
// empty animation and leaves the pills alone.
const REFRESH_PACE = 2.8;
const pillsIdle = { name: "Pills Idle", frames: 1, loop: "oneShot", keyed: [], id: id() };
const pillsRefresh = { name: "Pills Refresh", frames: 0, loop: "oneShot", keyed: [], id: id() };
pillEntrance((objectId, prop, _from, frames, ease) => {
  key(pillsRefresh, objectId, prop, frames, ease);
  pillsRefresh.frames = Math.max(pillsRefresh.frames, ...frames.map(([frame]) => frame));
}, 0, REFRESH_PACE, 14);
const pillsIdleState = id();
const pillsPlayState = id();
const pillsLayer = `<StateMachineLayer name="Pills" id="${id()}">
                <AnyState x="200" y="-120">
                    <StateTransition stateToId="${pillsPlayState}">
                        <TransitionViewModelCondition opValue="equal">
                            <TransitionPropertyViewModelComparator>
                                <BindablePropertyTrigger>
                                    <DataBindContext sourcePathIds="0:600-0:663" propertyKey="686"/>
                                </BindablePropertyTrigger>
                            </TransitionPropertyViewModelComparator>
                            <TransitionValueTriggerComparator/>
                        </TransitionViewModelCondition>
                    </StateTransition>
                </AnyState>
                <ExitState x="400" y="-120"/>
                <EntryState><StateTransition stateToId="${pillsIdleState}"/></EntryState>
                <AnimationState x="200" y="0" animationId="${pillsIdle.id}" id="${pillsIdleState}"/>
                <AnimationState x="400" y="0" animationId="${pillsRefresh.id}" id="${pillsPlayState}">
                    <StateTransition stateToId="${pillsIdleState}" enableExitTime="true" exitTimeIsPercetange="true" exitTime="100"/>
                </AnimationState>
            </StateMachineLayer>`;
// Fallback: if nothing fires `reveal` within 3 s (the plain `rive .`
// previewer, or a card whose data never arrives) the card reveals itself.
// The card fires it well within that, so this never shows in Home Assistant.
const waiting = { name: "Card Waiting", frames: 180, loop: "oneShot", keyed: hidden.keyed, id: id() };
const hiddenState = id(); // initial: hidden, waits for the trigger (or the fallback)
const restartState = id(); // trigger lands here, hides texts, moves straight on
const revealState = id();
const revealLayer = `<StateMachineLayer name="Reveal" id="${id()}">
                <AnyState x="200" y="-120">
                    <StateTransition stateToId="${restartState}">
                        <TransitionViewModelCondition opValue="equal">
                            <TransitionPropertyViewModelComparator>
                                <BindablePropertyTrigger>
                                    <DataBindContext sourcePathIds="0:600-0:620" propertyKey="686"/>
                                </BindablePropertyTrigger>
                            </TransitionPropertyViewModelComparator>
                            <TransitionValueTriggerComparator/>
                        </TransitionViewModelCondition>
                    </StateTransition>
                </AnyState>
                <ExitState x="400" y="-120"/>
                <EntryState><StateTransition stateToId="${hiddenState}"/></EntryState>
                <AnimationState x="200" y="0" animationId="${waiting.id}" id="${hiddenState}">
                    <StateTransition stateToId="${revealState}" enableExitTime="true" exitTimeIsPercetange="true" exitTime="100"/>
                </AnimationState>
                <AnimationState x="400" y="0" animationId="${hidden.id}" id="${restartState}">
                    <StateTransition stateToId="${revealState}"/>
                </AnimationState>
                <AnimationState x="400" y="120" animationId="${reveal.id}" id="${revealState}"/>
            </StateMachineLayer>`;

const cardAnims = anims;

const loopLayers = (list) => list.map((a) => {
  const stateId = id();
  return `<StateMachineLayer name="${a.name}" id="${id()}">
                <AnyState x="200" y="-120"/>
                <ExitState x="400" y="-120"/>
                <EntryState><StateTransition stateToId="${stateId}"/></EntryState>
                <AnimationState x="200" animationId="${a.id}" id="${stateId}"/>
            </StateMachineLayer>`;
});
const layers = [revealLayer, pillsLayer, ...loopLayers(cardAnims)];

// =====================================================================================
// Details artboard: the dialog the card opens on tap. Same live sky, plus an
// hourly strip and tiles for wind, humidity, pressure, sun and UV.
// Contract (src/dialogs/rive-weather-details.ts), view model Details (0:1600):
//   condition, isNight, conditionLabel, location, temperature, windSpeed,
//   moonPhase, hour1..hour8 (Day VM: name, high, condition, visible),
//   windLabel, windValue, windDirection, windBearing (deg, -1 unknown),
//   humidityLabel, humidityValue, humidity (0..100, -1 unknown),
//   pressureLabel, pressureValue, uvLabel, uvValue,
//   sunriseLabel, sunrise, sunsetLabel, sunset, sunProgress (0..1, -1 down)
// =====================================================================================
resetAnims();
VM = DETAILS_VM;
H = 470;
const D = (n) => `0:1600-0:${n}`;
const dtext = (name, size, color, path, literal, truncate = false) => text(id(), id(), name, size, color, path, literal, truncate);
const box = (name, style, body, attrs = "") => {
  const sid = id();
  return `<LayoutComponent clip="false" ${attrs} styleId="${sid}" name="${name}" id="${id()}">
    <LayoutComponentStyle ${style} name="${name} Style" id="${sid}"/>
    ${body}
</LayoutComponent>`;
};
const slot = (name, w, h, body) =>
  box(name, `layoutWidthScaleType="fixed" layoutHeightScaleType="fixed"`, node(`${name} Art`, body), `width="${w}" height="${h}"`);
/** A fixed-size slot pinned to the parent's bottom-right (or bottom-centre) corner. */
const pinned = (name, w, h, body, { right = 10, bottom = 10, centre = false } = {}) => box(name,
  `positionTypeValue="absolute" layoutWidthScaleType="fixed" layoutHeightScaleType="fixed"
   ${centre ? 'positionLeft="0" positionLeftUnitsValue="points" positionRight="0" positionRightUnitsValue="points"' : `positionRight="${right}" positionRightUnitsValue="points"`}
   positionBottom="${bottom}" positionBottomUnitsValue="points"`,
  centre ? box(`${name} Centre`, `flexDirectionValue="row" layoutAlignmentType="center" layoutWidthScaleType="fill" layoutHeightScaleType="fill"`, body) : node(`${name} Art`, body),
  `width="${w}" height="${h}"`);
const WHITE60 = "99FFFFFF";
const WHITE75 = "BFFFFFFF";

// Number formulas used only here.
const HIDE_IF_NEGATIVE = formula("Hide If Negative", clamp01([T.open, T.input, T.op("+"), T.v(0.5), T.close, T.op("*"), T.v(1000)]));
const WIND_ARROW = group("Wind Arrow Angle", [
  formula("Bearing To Radians", [T.open, T.input, T.op("+"), T.v(180), T.close, T.op("*"), T.v(0.017453292)]),
  EASE,
]);
const HUMIDITY_RING = group("Humidity Ring", [formula("Humidity Fraction", [T.fn("max"), T.v(0), T.sep, T.input, T.close, T.op("/"), T.v(100)]), EASE]);
const ARC = { cx: 56, cy: 40, rx: 48, ry: 30 };
const SUN_X = group("Sun Arc X", [
  formula("Sun X", [T.v(ARC.cx), T.op("-"), T.v(ARC.rx), T.op("*"), T.fn("cos"), T.v(3.1415927), T.op("*"), T.fn("max"), T.v(0), T.sep, T.input, T.close, T.close]),
  EASE,
]);
const SUN_Y = group("Sun Arc Y", [
  formula("Sun Y", [T.v(ARC.cy), T.op("-"), T.v(ARC.ry), T.op("*"), T.fn("sin"), T.v(3.1415927), T.op("*"), T.fn("max"), T.v(0), T.sep, T.input, T.close, T.close]),
  EASE,
]);

const hourCol = (i) => {
  const p = D(1610 + i);
  return box(`Hour ${i}`, `flexDirectionValue="column" layoutAlignmentType="topCenter" gapVertical="6" layoutWidthScaleType="fill" layoutHeightScaleType="hug"`, `
    <DataBindContext sourcePathIds="${p}-0:705" propertyKey="18" converterId="0:850"/>
    ${dtext(`Hour ${i} Name`, 12, WHITE75, `${p}-0:701`, `H${i}`)}
    ${iconSlot(`Hour ${i} Icon`, id(), id(), 26, 26, `${p}-0:704`, `${p}-0:706`)}
    ${dtext(`Hour ${i} Temp`, 14, "FFFFFFFF", `${p}-0:702`, `T${i}`)}`);
};

// Tiles have fixed percentage widths; rows spread them with space-between,
// so every tile in a row is the same width whatever it contains.
const tile = (name, percent, body) => box(name,
  `flexDirectionValue="column" layoutAlignmentType="topLeft" gapVertical="6" paddingLeft="12" paddingRight="12" paddingTop="10" paddingBottom="10"
   cornerRadiusTL="14" cornerRadiusTR="14" cornerRadiusBL="14" cornerRadiusBR="14" layoutWidthScaleType="fixed" layoutHeightScaleType="fixed"
   widthUnitsValue="percent"`,
  `${glass(112)}${body}`,
  `width="${percent}" height="112"`);

const compassArt = (`
    ${node("Arrow", `<DataBindContext sourcePathIds="${D(1624)}" propertyKey="18" converterId="${HIDE_IF_NEGATIVE}"/>
        <DataBindContext sourcePathIds="${D(1624)}" propertyKey="15" converterId="${WIND_ARROW}"/>
        ${shape("Arrow Head", `<PointsPath isClosed="true" name="P">
            <StraightVertex x="0" y="-15"/><StraightVertex x="5" y="2"/><StraightVertex x="0" y="-2"/><StraightVertex x="-5" y="2"/>
        </PointsPath>${fill("FFFFFFFF")}`)}
        ${shape("Arrow Tail", rect(-1, -2, 2, 13, 1) + fill(WHITE60))}`, `x="19" y="19" scaleX="0.85" scaleY="0.85"`)}
    ${shape("Ring", `${ellipse(19, 19, 34)}<Stroke thickness="1.5" name="S"><SolidColor colorValue="66FFFFFF" name="C"/></Stroke>`)}
    ${shape("North", rect(18.25, 1, 1.5, 5, 0.75) + fill(WHITE75))}`);
const compass = pinned("Compass", 38, 38, compassArt);

const humidityRingArt = (`
    ${shape("Level", `${ellipse(0, 0, 32)}<Stroke thickness="3.5" cap="round" name="S"><SolidColor colorValue="FF8EC5FF" name="C"/>
            <TrimPath start="0" end="0" offset="0" name="Trim"><DataBindContext sourcePathIds="${D(1627)}" propertyKey="115" converterId="${HUMIDITY_RING}"/></TrimPath></Stroke>`, `x="19" y="19" rotation="-1.5707964"`)}
    ${shape("Track", `${ellipse(19, 19, 32)}<Stroke thickness="3.5" name="S"><SolidColor colorValue="2EFFFFFF" name="C"/></Stroke>`)}`);
const humidityRing = pinned("Humidity Ring", 38, 38, humidityRingArt);

const windTile = tile("Wind Tile", 31.5, `
    ${compass}
    ${dtext("Wind Label", 12, WHITE60, D(1621), "WIND", true)}
    ${dtext("Wind Value", 17, "FFFFFFFF", D(1622), "7 km/h", true)}
    ${dtext("Wind Direction", 12, WHITE75, D(1623), "WNW", true)}`);

const humidityTile = tile("Humidity Tile", 31.5, `
    ${humidityRing}
    ${dtext("Humidity Label", 12, WHITE60, D(1625), "HUMIDITY", true)}
    ${dtext("Humidity Value", 17, "FFFFFFFF", D(1626), "85 %", true)}`);

const pressureTile = tile("Pressure Tile", 31.5, `
    ${dtext("Pressure Label", 12, WHITE60, D(1628), "PRESSURE", true)}
    ${dtext("Pressure Value", 17, "FFFFFFFF", D(1629), "1029 hPa", true)}`);

const uvTile = tile("UV Tile", 31.5, `
    ${dtext("UV Label", 12, WHITE60, D(1630), "UV INDEX", true)}
    ${dtext("UV Value", 17, "FFFFFFFF", D(1631), "0", true)}`);

const sunArc = slot("Sun Arc", 112, 44, `
    ${node("Sun Dot", `<DataBindContext sourcePathIds="${D(1636)}" propertyKey="18" converterId="${HIDE_IF_NEGATIVE}"/>
        <DataBindContext sourcePathIds="${D(1636)}" propertyKey="13" converterId="${SUN_X}"/>
        <DataBindContext sourcePathIds="${D(1636)}" propertyKey="14" converterId="${SUN_Y}"/>
        ${shape("Sun Glow", ellipse(0, 0, 22) + fill("40FFD54F"))}
        ${shape("Sun Disc", ellipse(0, 0, 11) + fill("FFFFD54F"))}`, `x="${ARC.cx - ARC.rx}" y="${ARC.cy}"`)}
    ${shape("Arc", `<PointsPath isClosed="false" name="P">
            <CubicDetachedVertex x="${ARC.cx - ARC.rx}" y="${ARC.cy}" inRotation="1.5707964" inDistance="0" outRotation="-1.5707964" outDistance="${f(ARC.ry * 0.5523)}"/>
            <CubicMirroredVertex x="${ARC.cx}" y="${ARC.cy - ARC.ry}" rotation="0" distance="${f(ARC.rx * 0.5523)}"/>
            <CubicDetachedVertex x="${ARC.cx + ARC.rx}" y="${ARC.cy}" inRotation="-1.5707964" inDistance="${f(ARC.ry * 0.5523)}" outRotation="1.5707964" outDistance="0"/>
        </PointsPath><Stroke thickness="1.5" name="S"><SolidColor colorValue="59FFFFFF" name="C"/></Stroke>`)}
    ${shape("Horizon", rect(0, ARC.cy, 112, 1, 0) + fill("33FFFFFF"))}`);

const sunTile = tile("Sun Tile", 65.5, `
    ${box("Sun Row", `flexDirectionValue="row" layoutAlignmentType="spaceBetweenStart" layoutWidthScaleType="fill" layoutHeightScaleType="hug"`, `
        ${box("Sunrise", `flexDirectionValue="column" gapVertical="4" layoutWidthScaleType="hug" layoutHeightScaleType="hug"`, `
            ${dtext("Sunrise Label", 12, WHITE60, D(1632), "SUNRISE", "nowrap")}
            ${dtext("Sunrise Value", 16, "FFFFFFFF", D(1633), "07:02", "nowrap")}`)}
        ${box("Sunset", `flexDirectionValue="column" layoutAlignmentType="topRight" gapVertical="4" layoutWidthScaleType="hug" layoutHeightScaleType="hug"`, `
            ${dtext("Sunset Label", 12, WHITE60, D(1634), "SUNSET", "nowrap")}
            ${dtext("Sunset Value", 16, "FFFFFFFF", D(1635), "16:20", "nowrap")}`)}`)}
    ${box("Sun Arc Row", `flexDirectionValue="row" layoutAlignmentType="topCenter" layoutWidthScaleType="fill" layoutHeightScaleType="hug"`, sunArc)}`);

const detailsCardStyle = id();
const detailsCard = `
    <LayoutComponent clip="true" width="520" height="470" styleId="${detailsCardStyle}" name="Details Card" id="${id()}">
        <LayoutComponentStyle flexDirectionValue="column"
            cornerRadiusTL="16" cornerRadiusTR="16" cornerRadiusBL="16" cornerRadiusBR="16"
            layoutWidthScaleType="fill" layoutHeightScaleType="fill" name="Details Card Style" id="${detailsCardStyle}"/>
      ${buildLightBleed()}
      ${box("Details Content", `flexDirectionValue="column" layoutAlignmentType="topLeft" gapVertical="18"
            paddingLeft="20" paddingRight="20" paddingTop="20" paddingBottom="20" layoutWidthScaleType="fill" layoutHeightScaleType="fill"`, `
        ${box("Header", `flexDirectionValue="row" layoutAlignmentType="centerLeft" gapHorizontal="0" layoutWidthScaleType="fill" layoutHeightScaleType="hug"`, `
${(() => { const sid = id(); return `<LayoutComponent clip="false" width="0" height="80" styleId="${sid}" name="Header Height" id="${id()}">
                <LayoutComponentStyle layoutWidthScaleType="fixed" layoutHeightScaleType="fixed" name="Header Height Style" id="${sid}"/>
            </LayoutComponent>`; })()}
            ${box("Details Title", `flexDirectionValue="column" layoutAlignmentType="centerLeft" gapVertical="2" paddingRight="16" layoutWidthScaleType="fill" layoutHeightScaleType="hug"`, `
                ${dtext("Details Condition", 28, "FFFFFFFF", D(1603), "Cloudy", true)}
                ${dtext("Details Location", 15, "D9FFFFFF", D(1604), "Home", true)}`)}
            ${dtext("Details Temperature", 44, "FFFFFFFF", D(1605), "4 °C", "nowrap")}`)}
        ${box("Hours", `flexDirectionValue="row" layoutAlignmentType="topCenter" layoutWidthScaleType="fill" layoutHeightScaleType="hug"`,
          [1, 2, 3, 4, 5, 6, 7, 8].map(hourCol).join("\n"))}
        ${box("Tiles 1", `flexDirectionValue="row" layoutAlignmentType="spaceBetweenStart" layoutWidthScaleType="fill" layoutHeightScaleType="hug"`, windTile + humidityTile + pressureTile)}
        ${box("Tiles 2", `flexDirectionValue="row" layoutAlignmentType="spaceBetweenStart" layoutWidthScaleType="fill" layoutHeightScaleType="hug"`, sunTile + uvTile)}`)}
        ${buildScene()}
    </LayoutComponent>`;
const detailsAnims = anims;
const DETAIL_STRINGS = [
  ["windLabel", 1621, "Wind speed"], ["windValue", 1622, "7.6 km/h"], ["windDirection", 1623, "WNW"],
  ["humidityLabel", 1625, "Humidity"], ["humidityValue", 1626, "85 %"],
  ["pressureLabel", 1628, "Pressure"], ["pressureValue", 1629, "1029 hPa"],
  ["uvLabel", 1630, "UV index"], ["uvValue", 1631, "0"],
  ["sunriseLabel", 1632, "Next rising"], ["sunrise", 1633, "7:02 AM"],
  ["sunsetLabel", 1634, "Next setting"], ["sunset", 1635, "4:20 PM"],
];

// ---- Playground: a dev-only artboard for trying states in `rive .` ---------------
// The real Weather card nested at card size, bound to the same view model
// instance, with tappable chips under it that write straight into that
// instance: condition, time of day, moon phase and position, fog, wind. Listed after Weather and Details, so the card (which asks for
// "Weather" by name) never sees it. In the `rive .` window type
// `a Playground` to switch to it.
const PG_VM = "0:1800";
const PG_WEATHER = "0:1801";
const PG_INSTANCE = "0:1850";
const PG_W = (prop) => `${PG_VM}-${PG_WEATHER}-0:${prop}`;
const pgListeners = [];
const write = {
  enum: (prop, valueId) => `<BindablePropertyEnum propertyValue="${valueId}"><DataBindContext sourcePathIds="${PG_W(prop)}" propertyKey="637" direction="true"/></BindablePropertyEnum>`,
  number: (prop, v) => `<BindablePropertyNumber propertyValue="${v}"><DataBindContext sourcePathIds="${PG_W(prop)}" propertyKey="636" direction="true"/></BindablePropertyNumber>`,
  bool: (prop, v) => `<BindablePropertyBoolean propertyValue="${v}"><DataBindContext sourcePathIds="${PG_W(prop)}" propertyKey="634" direction="true"/></BindablePropertyBoolean>`,
  color: (prop, v) => `<BindablePropertyColor propertyValue="${v}"><DataBindContext sourcePathIds="${PG_W(prop)}" propertyKey="638" direction="true"/></BindablePropertyColor>`,
  string: (prop, v) => `<BindablePropertyString propertyValue="${v}"><DataBindContext sourcePathIds="${PG_W(prop)}" propertyKey="635" direction="true"/></BindablePropertyString>`,
};
const staticText = (name, size, color, literal) => {
  const sid = id();
  return `<Text wrapValue="noWrap" name="${name}" id="${id()}">
    <LayoutParticipant layoutWidthScaleType="hug" layoutHeightScaleType="hug" name="${name} Layout"/>
    <TextStylePaint fontSize="${size}" fontAssetId="0:900" name="${name} Style" id="${sid}">
        <Fill name="Fill"><SolidColor colorValue="${color}" name="C"/></Fill>
        ${weightAxis}
    </TextStylePaint>
    <TextValueRun styleId="${sid}" text="${literal}" name="${name} Run"/>
</Text>`;
};
// A chip shows as selected while the value it writes is the current one:
// `selectedWhen(path, value, isEnum)` is an opacity bind that is 1 when the
// property at `path` equals `value` (an enum compares by its index).
const PG_OWN = (prop) => `${PG_VM}-${prop}`;
const equalsConverters = new Map();
const selectedWhen = (path, value, isEnum = false, key = 46) => {
  const keyName = `${isEnum ? "e" : "n"}${value}`;
  if (!equalsConverters.has(keyName)) {
    const eq = formula(`Equals ${value}`, clamp01([
      T.v(1), T.op("-"), T.open, T.fn("sqrt"), T.fn("pow"), T.input, T.op("-"), T.v(value), T.sep, T.v(2), T.close, T.close,
      T.op("*"), T.v(100), T.close,
    ]));
    equalsConverters.set(keyName, isEnum ? group(`Equals Enum ${value}`, [TO_NUMBER, eq]) : eq);
  }
  return `<DataBindContext sourcePathIds="${path}" propertyKey="${key}" converterId="${equalsConverters.get(keyName)}"/>`;
};
// The selected look: an accent fill and outline over the chip's own, as
// gradients whose opacity (key 46) follows the selection. Paints sit behind
// the chip's text.
const selectedPaints = (bind) => `<Fill name="Selected Fill"><LinearGradient opacity="0" startX="0" startY="0" endX="0" endY="24" name="G">${bind}
        <GradientStop colorValue="FF3558C8" position="0"/><GradientStop colorValue="FF3558C8" position="1"/>
    </LinearGradient></Fill>
    <Stroke thickness="1" name="Selected Outline"><LinearGradient opacity="0" startX="0" startY="0" endX="0" endY="24" name="G">${bind}
        <GradientStop colorValue="FF8AB4FF" position="0"/><GradientStop colorValue="FF8AB4FF" position="1"/>
    </LinearGradient></Stroke>`;
/** A tappable chip; `actions` are `write.*` bindables applied on click, `selected` an optional `selectedWhen`. */
const chip = (label, actions, selected = "", listeners = pgListeners) => {
  const lid = id();
  const sid = id();
  listeners.push(`<StateMachineListenerSingle targetId="${lid}" listenerTypeValue="click" name="${label}" id="${id()}">
        ${actions.map((a) => `<ListenerViewModelChange>${a}</ListenerViewModelChange>`).join("\n        ")}
    </StateMachineListenerSingle>`);
  return `<LayoutComponent clip="false" styleId="${sid}" name="Chip ${label}" id="${lid}">
    <LayoutComponentStyle flexDirectionValue="row" layoutAlignmentType="center"
        paddingLeft="9" paddingRight="9" paddingTop="5" paddingBottom="5"
        cornerRadiusTL="11" cornerRadiusTR="11" cornerRadiusBL="11" cornerRadiusBR="11"
        layoutWidthScaleType="hug" layoutHeightScaleType="hug" name="Chip ${label} Style" id="${sid}"/>
    <Fill name="Fill"><SolidColor colorValue="FF2A3142" name="C"/></Fill>
    <Stroke thickness="1" name="S"><SolidColor colorValue="FF3D4660" name="C"/></Stroke>
    ${selected ? selectedPaints(selected) : ""}
    ${staticText(`${label} Label`, 11, "FFE6E8EE", label)}
</LayoutComponent>`;
};
const section = (title, chips) => {
  const sid = id();
  const rid = id();
  return `<LayoutComponent clip="false" styleId="${sid}" name="${title}" id="${id()}">
    <LayoutComponentStyle flexDirectionValue="column" gapVertical="4"
        layoutWidthScaleType="fill" layoutHeightScaleType="hug" name="${title} Style" id="${sid}"/>
    ${staticText(`${title} Title`, 10, "FF9AA1B2", title.toUpperCase())}
    <LayoutComponent clip="false" styleId="${rid}" name="${title} Chips" id="${id()}">
        <LayoutComponentStyle flexDirectionValue="row" flexWrapValue="wrap" gapHorizontal="5" gapVertical="5"
            layoutWidthScaleType="fill" layoutHeightScaleType="hug" name="${title} Chips Style" id="${rid}"/>
        ${chips.join("\n        ")}
    </LayoutComponent>
</LayoutComponent>`;
};

const PG_LABELS = {
  sunny: "Sunny", clearNight: "Clear night", partlyCloudy: "Partly cloudy", cloudy: "Cloudy", fog: "Fog",
  rainy: "Rainy", pouring: "Pouring", snowy: "Snowy", snowyRainy: "Sleet", hail: "Hail", lightning: "Lightning",
  lightningRainy: "Thunderstorm", windy: "Windy", windyVariant: "Windy, cloudy", exceptional: "Exceptional",
};
const DARK_TEXT = ["FF1A2230", "C21A2230"];
const LIGHT_TEXT = ["FFFFFFFF", "D9FFFFFF"];
const textColors = ([text, muted]) => [write.color(643, text), write.color(644, muted)];
const rim = (color, shade, blur) => [write.color(646, color), write.color(648, shade), write.number(647, blur)];
// Each preset has its own sun position on the arc, which marks it selected.
const timePreset = (label, tod, elevation, sunPath, moonPath, night, text, rimStyle) => chip(label, [
  write.enum(630, `0:${821 + ["morning", "day", "evening", "night"].indexOf(tod)}`),
  write.number(638, elevation), write.number(639, sunPath), write.number(640, moonPath),
  write.bool(602, night ? "true" : "false"), ...textColors(text),
  ...rim(...rimStyle),
], selectedWhen(PG_W(639), sunPath));

const playgroundControls = [
  // A condition brings its own fog (only "Fog" has any); the Fog row below
  // adds mist or fog to any condition, as low visibility does on the card.
  section("Condition", CONDS.map((c, i) => chip(PG_LABELS[c], [write.enum(601, condId(c)), write.string(603, PG_LABELS[c]),
    write.number(649, c === "fog" ? 1 : 0)],
    selectedWhen(PG_W(601), i, true)))),
  section("Time of day", [
    timePreset("Morning", "morning", 5, 0.08, 1.3, false, DARK_TEXT, ["6AFFCCA8", "38A89CE8", 0.9]),
    timePreset("Day", "day", 40, 0.5, 1.3, false, DARK_TEXT, ["8CFFFFFF", "409CC4FF", 0.3]),
    timePreset("Evening", "evening", 5, 0.92, -0.3, false, DARK_TEXT, ["6AFFA862", "38B088E0", 0.9]),
    timePreset("Blue hour", "evening", -3, 1.05, 0.05, false, LIGHT_TEXT, ["40C8D4FF", "2C5064A8", 1.6]),
    timePreset("Night", "night", -30, 1.3, 0.45, true, LIGHT_TEXT, ["40C8D4FF", "2C5064A8", 2.2]),
  ]),
  section("Moon phase", [["New", 0], ["Crescent", 0.12], ["1st qtr", 0.25], ["Gibbous", 0.38], ["Full", 0.5],
    ["Waning gib.", 0.62], ["3rd qtr", 0.75], ["Old crescent", 0.88]].map(([l, v]) =>
    chip(l, [write.number(608, v)], selectedWhen(PG_W(608), v)))),
  section("Moon position", [["Rising", 0.1], ["High", 0.5], ["Setting", 0.9]].map(([l, v]) =>
    chip(l, [write.number(640, v)], selectedWhen(PG_W(640), v)))),
  section("Fog", [["None", 0], ["Mist", 0.5], ["Fog", 1]].map(([l, v]) =>
    chip(l, [write.number(649, v)], selectedWhen(PG_W(649), v)))),
  section("Wind", [["Calm", 0], ["Light", 8], ["Breeze", 25], ["Gale", 70]].map(([l, v]) =>
    chip(l, [write.number(607, v), write.string(631, `${v} km/h`)], selectedWhen(PG_W(607), v)))),
];

// ---- the stage: the card with room round it, on a backdrop (dev only) ---------------
// So the card's rounded glass edge can be judged against what's behind it:
// a wallpaper (a soft abstract one, like a dashboard background) or, with
// that hidden, a solid colour picked from the swatches. Both live on the
// Playground view model (bgImage: 1 shows the wallpaper; bgColor).
const PG_BG_IMAGE = id();
const PG_BG_COLOR = id();
const PG_BG = (prop) => `${PG_VM}-${prop}`;
const STAGE_PAD = 32;
const STAGE = { w: 400 + 2 * STAGE_PAD, h: 262 + 2 * STAGE_PAD };
const fillBox = (name, body) => {
  const sid = id();
  return `<LayoutComponent clip="false" width="100" height="100" styleId="${sid}" name="${name}" id="${id()}">
    <LayoutComponentStyle positionTypeValue="absolute" widthUnitsValue="percent" heightUnitsValue="percent"
        positionLeft="0" positionLeftUnitsValue="points" positionRight="0" positionRightUnitsValue="points"
        positionTop="0" positionTopUnitsValue="points" positionBottom="0" positionBottomUnitsValue="points"
        name="${name} Style" id="${sid}"/>
    ${body}
</LayoutComponent>`;
};
const stage = () => {
  const sid = id();
  const blob = (name, x, y, w, h, color, soft) => shape(name, ellipse(x, y, w, h) + softFill(color, soft));
  return `<LayoutComponent clip="true" width="${STAGE.w}" height="${STAGE.h}" styleId="${sid}" name="Stage" id="${id()}">
    <LayoutComponentStyle flexDirectionValue="column" layoutAlignmentType="center"
        paddingLeft="${STAGE_PAD}" paddingRight="${STAGE_PAD}" paddingTop="${STAGE_PAD}" paddingBottom="${STAGE_PAD}"
        layoutWidthScaleType="fixed" layoutHeightScaleType="fixed" name="Stage Style" id="${sid}"/>
    <NestedArtboardLayout artboardId="0:1900" dataBindPathIds="${PG_VM}-${PG_WEATHER}"
        instanceWidth="400" instanceHeight="262" name="Card" id="${id()}">
        <NestedStateMachine animationId="0:1901" name="Weather SM" id="${id()}"/>
    </NestedArtboardLayout>
    ${fillBox("Wallpaper", `<DataBindContext sourcePathIds="${PG_BG(PG_BG_IMAGE)}" propertyKey="18"/>
        ${blob("Glow Warm", STAGE.w * 0.82, STAGE.h * 0.2, 300, 240, "B3F2A36B", 60)}
        ${blob("Glow Rose", STAGE.w * 0.2, STAGE.h * 0.95, 320, 260, "99C8588F", 70)}
        ${blob("Glow Teal", STAGE.w * 0.1, STAGE.h * 0.1, 300, 260, "A62F9E9A", 70)}
        ${blob("Glow Blue", STAGE.w * 0.9, STAGE.h * 0.95, 320, 280, "B33A5BD0", 70)}
        ${shape("Base", rect(0, 0, STAGE.w, STAGE.h) + `<Fill name="Fill">${grad([["FF232A4A", 0], ["FF3A2A52", 1]], 0, 0, STAGE.w, STAGE.h)}</Fill>`)}`)}
    <Fill name="Solid"><SolidColor colorValue="FF1B2030" name="C"><DataBindContext sourcePathIds="${PG_BG(PG_BG_COLOR)}" propertyKey="37"/></SolidColor></Fill>
</LayoutComponent>`;
};
const SWATCHES = ["FF000000", "FF1B2030", "FF2F343E", "FF5A6272", "FFA9B0BD", "FFE9EBF0", "FFFFFFFF", "FFE7D8C4", "FF2E5B4E",
  "FF2B5FB8", "FF5A3F9B", "FFA8443F"];
const writeBg = {
  image: (v) => `<BindablePropertyNumber propertyValue="${v}"><DataBindContext sourcePathIds="${PG_BG(PG_BG_IMAGE)}" propertyKey="636" direction="true"/></BindablePropertyNumber>`,
  color: (v) => `<BindablePropertyColor propertyValue="${v}"><DataBindContext sourcePathIds="${PG_BG(PG_BG_COLOR)}" propertyKey="638" direction="true"/></BindablePropertyColor>`,
};
/** A round colour swatch: tapping it hides the wallpaper and sets the solid colour. */
const swatch = (color, listeners) => {
  const lid = id();
  const sid = id();
  listeners.push(`<StateMachineListenerSingle targetId="${lid}" listenerTypeValue="click" name="Swatch ${color}" id="${id()}">
        <ListenerViewModelChange>${writeBg.color(color)}</ListenerViewModelChange>
        <ListenerViewModelChange>${writeBg.image(0)}</ListenerViewModelChange>
    </StateMachineListenerSingle>`);
  return `<LayoutComponent clip="false" width="22" height="22" styleId="${sid}" name="Swatch ${color}" id="${lid}">
    <LayoutComponentStyle cornerRadiusTL="11" cornerRadiusTR="11" cornerRadiusBL="11" cornerRadiusBR="11"
        layoutWidthScaleType="fixed" layoutHeightScaleType="fixed" name="Swatch ${color} Style" id="${sid}"/>
    <Fill name="Fill"><SolidColor colorValue="${color}" name="C"/></Fill>
    <Stroke thickness="1" name="S"><SolidColor colorValue="FF6B7388" name="C"/></Stroke>
</LayoutComponent>`;
};
const backgroundSection = (listeners) => section("Background", [
  chip("Wallpaper", [writeBg.image(1)], selectedWhen(PG_BG(PG_BG_IMAGE), 1), listeners),
  chip("Solid", [writeBg.image(0)], selectedWhen(PG_BG(PG_BG_IMAGE), 0), listeners),
  ...SWATCHES.map((c) => swatch(c, listeners)),
]);

// A place to type: the preview script watches placeQuery / placeGo on the
// Playground view model and, when Go (or Enter) sets placeGo, reopens the
// preview with that place's live weather.
const PG_PLACE = id();
const PG_GO = id();
const PG_STATUS = id();   // what is shown, or why the last place wasn't found
const writeGo = `<BindablePropertyNumber propertyValue="1"><DataBindContext sourcePathIds="${PG_BG(PG_GO)}" propertyKey="636" direction="true"/></BindablePropertyNumber>`;
const locationSection = (listeners) => {
  const field = id();
  const fs = id();
  const input = id();
  const ts = id();
  // The input only receives typed characters (as opposed to keys such as
  // Backspace) if a listener on it asks for text input.
  listeners.push(`<StateMachineListener targetId="${input}" name="Place Typing" id="${id()}">
        <ListenerInputTypeKeyboard listenerTypeValue="keyboard"/>
        <ListenerInputTypeText listenerTypeValue="textInput"/>
    </StateMachineListener>`);
  listeners.push(`<StateMachineListener targetId="${input}" name="Place Enter" id="${id()}">
        <ListenerInputTypeKeyboard listenerTypeValue="keyboard">
            <KeyboardInput keyType="enter" keyPhase="1"/>
        </ListenerInputTypeKeyboard>
        <ListenerViewModelChange>${writeGo}</ListenerViewModelChange>
    </StateMachineListener>`);
  return section("Location (type a town or city, then Enter)", [`<LayoutComponent clip="true" width="250" height="24" styleId="${fs}" name="Place Field" id="${field}">
    <LayoutComponentStyle flexDirectionValue="row" layoutAlignmentType="centerLeft" paddingLeft="10" paddingRight="10"
        cornerRadiusTL="11" cornerRadiusTR="11" cornerRadiusBL="11" cornerRadiusBR="11"
        layoutWidthScaleType="fixed" layoutHeightScaleType="fixed" name="Place Field Style" id="${fs}"/>
    <Fill name="Fill"><SolidColor colorValue="FF1B202C" name="C"/></Fill>
    <Stroke thickness="1" name="S"><SolidColor colorValue="FF5B6B9A" name="C"/></Stroke>
    <LayoutComponent clip="true" width="228" height="16" styleId="${ts}" name="Place Text" id="${id()}">
    <LayoutComponentStyle layoutWidthScaleType="fixed" layoutHeightScaleType="fixed" name="Place Text Style" id="${ts}"/>
    <TextInput multiline="false" verticalAlignValue="2" name="Place Input" id="${input}">
        <TextStyle fontSize="12" fontAssetId="0:900" name="Place Style" id="${id()}">
            <TextStyleAxis tag="${WGHT_TAG}" axisValue="500" name="Weight"/>
        </TextStyle>
        <TextInputText name="Text" id="${id()}"><Fill name="Fill"><SolidColor colorValue="FFE6E8EE" name="C"/></Fill></TextInputText>
        <TextInputSelection name="Selection" id="${id()}"><Fill name="Fill"><SolidColor colorValue="663558C8" name="C"/></Fill></TextInputSelection>
        <TextInputCursor name="Cursor" id="${id()}"><Fill name="Fill"><SolidColor colorValue="FFFFFFFF" name="C"/></Fill></TextInputCursor>
        <FocusData/>
        <DataBindContext sourcePathIds="${PG_BG(PG_PLACE)}" propertyKey="817" twoWay="true" sourceToTargetRunsFirst="true"/>
    </TextInput>
    </LayoutComponent>
</LayoutComponent>`,
    chip("Go", [writeGo], "", listeners),
    text(id(), id(), "Place Status", 11, "FF9AA1B2", PG_BG(PG_STATUS), "", "nowrap")]);
};

// ---- Preview: the card on the stage, with only the background controls ---------------
// What `npm run rive:preview` opens: the real card (bound to the Playground
// view model's weather, which the script fills) with room round it.
const PV_HEIGHT = STAGE.h + 142;
// feed.luau fills this artboard's view model from preview_feed.luau, which
// the preview script rewrites: how an open window gets a new place's data.
const FEED_SCRIPT = id();
const previewArtboard = (() => {
  const listeners = [];
  const ps = id();
  const cs = id();
  return `<Artboard defaultStateMachineId="0:1811" styleId="0:1812" viewModelId="${PG_VM}" viewModelInstanceId="${PG_INSTANCE}" x="1700" y="0" width="${STAGE.w}" height="${PV_HEIGHT}" name="Preview" id="0:1810">
    <LayoutComponentStyle name="Preview Artboard Style" id="0:1812"/>
    <LayoutComponent clip="true" width="${STAGE.w}" height="${PV_HEIGHT}" styleId="${ps}" name="Panel" id="${id()}">
        <LayoutComponentStyle flexDirectionValue="column"
            layoutWidthScaleType="fill" layoutHeightScaleType="fill" name="Panel Style" id="${ps}"/>
        <Fill name="Fill"><SolidColor colorValue="FF111318" name="C"/></Fill>
        ${stage()}
        ${fillBox("Feed", `<ScriptedLayout scriptAssetId="${FEED_SCRIPT}" name="Feed Script" id="${id()}"/>`)}
        <LayoutComponent clip="false" styleId="${cs}" name="Controls" id="${id()}">
            <LayoutComponentStyle flexDirectionValue="column" gapVertical="9" paddingLeft="10" paddingRight="10" paddingTop="10" paddingBottom="10"
                layoutWidthScaleType="fill" layoutHeightScaleType="hug" name="Controls Style" id="${cs}"/>
            ${locationSection(listeners)}
            ${backgroundSection(listeners)}
        </LayoutComponent>
    </LayoutComponent>
    <StateMachine name="Preview SM" id="0:1811">
        <StateMachineLayer name="Layer" id="${id()}"><AnyState x="0" y="0"/><ExitState x="200" y="0"/><EntryState x="0" y="120"/></StateMachineLayer>
        ${listeners.join("\n        ")}
    </StateMachine>
</Artboard>`;
})();

const playground = (() => {
  const bg = id();
  const bgs = id();
  const col = id();
  const cols = id();
  return `<Artboard defaultStateMachineId="0:1802" styleId="0:1803" viewModelId="${PG_VM}" viewModelInstanceId="${PG_INSTANCE}" x="1200" y="0" width="${STAGE.w}" height="820" name="Playground" id="0:1804">
    <LayoutComponentStyle name="Playground Artboard Style" id="0:1803"/>
    <LayoutComponent clip="true" width="${STAGE.w}" height="820" styleId="${bgs}" name="Panel" id="${bg}">
        <LayoutComponentStyle flexDirectionValue="column"
            layoutWidthScaleType="fill" layoutHeightScaleType="fill" name="Panel Style" id="${bgs}"/>
        <Fill name="Fill"><SolidColor colorValue="FF111318" name="C"/></Fill>
        ${stage()}
        <LayoutComponent clip="false" styleId="${cols}" name="Controls" id="${col}">
            <LayoutComponentStyle flexDirectionValue="column" gapVertical="9"
                paddingLeft="10" paddingRight="10" paddingTop="10" paddingBottom="10"
                layoutWidthScaleType="fill" layoutHeightScaleType="hug" name="Controls Style" id="${cols}"/>
            ${[backgroundSection(pgListeners), ...playgroundControls].join("\n            ")}
        </LayoutComponent>
    </LayoutComponent>
    <StateMachine name="Playground SM" id="0:1802">
        <StateMachineLayer name="Layer" id="0:1807"><AnyState x="0" y="0"/><ExitState x="200" y="0"/><EntryState x="0" y="120"/></StateMachineLayer>
        ${pgListeners.join("\n        ")}
    </StateMachine>
</Artboard>`;
})();

// ---- Weather: the card's glass ---------------------------------------------------------
// The card's artboard. It holds only glass.luau, which draws Weather Scene
// (bound to this same view model instance) and, in rain, water on the glass
// that refracts it: drops that land, merge and slide. See glass.luau.
const DAYLIGHT = group("Daylight Eased", [
  formula("Daylight", clamp01([T.open, T.input, T.op("+"), T.v(6), T.close, T.op("/"), T.v(10)])),
  EASE,
]);
const glassArtboard = `<Artboard defaultStateMachineId="0:1901" styleId="0:1902" viewModelId="0:600" viewModelInstanceId="0:650" x="0" y="-320" width="400" height="262" isComponent="true" name="Weather" id="0:1900">
    <LayoutComponentStyle name="Glass Artboard Style" id="0:1902"/>
    <LayoutComponent clip="true" width="400" height="262" styleId="0:1904" name="Glass" id="0:1903">
        <LayoutComponentStyle layoutWidthScaleType="fill" layoutHeightScaleType="fill"
            widthUnitsValue="auto" heightUnitsValue="auto" name="Glass Style" id="0:1904"/>
        <ScriptedLayout scriptAssetId="0:1910" name="Glass Script" id="0:1905">
            <ScriptInputArtboard artboardId="0:2" name="scene"/>
            <ScriptInputNumber propertyValue="0" name="rain">
                <DataBindContext sourcePathIds="0:600-0:601" propertyKey="243" converterId="${setConverter.rain}"/>
            </ScriptInputNumber>
            <ScriptInputNumber propertyValue="0" name="pour">
                <DataBindContext sourcePathIds="0:600-0:601" propertyKey="243" converterId="${setConverter.pour}"/>
            </ScriptInputNumber>
            <ScriptInputNumber propertyValue="0" name="snow">
                <DataBindContext sourcePathIds="0:600-0:601" propertyKey="243" converterId="${setConverter.snow}"/>
            </ScriptInputNumber>
            <ScriptInputNumber propertyValue="1" name="pills">
                <DataBindContext sourcePathIds="0:600-0:636" propertyKey="243" converterId="0:850"/>
            </ScriptInputNumber>
            <ScriptInputNumber propertyValue="1" name="daylight">
                <DataBindContext sourcePathIds="0:600-0:638" propertyKey="243" converterId="${DAYLIGHT}"/>
            </ScriptInputNumber>
        </ScriptedLayout>
    </LayoutComponent>
    <StateMachine name="Weather SM" id="0:1901">
        <StateMachineLayer name="Layer" id="0:1906"><AnyState x="0" y="0"/><ExitState x="200" y="0"/><EntryState x="0" y="120"/></StateMachineLayer>
    </StateMachine>
</Artboard>`;

const out = `<Rive version="1" kind="fragment">
${glassArtboard}

<Artboard defaultStateMachineId="0:7" styleId="0:5" viewModelId="0:600" viewModelInstanceId="0:650" width="400" height="262" isComponent="true" name="Weather Scene" id="0:2">
    <LayoutComponentStyle name="Artboard Style" id="0:5"/>
${card}

    <StateMachine name="Weather Scene SM" id="0:7">
            ${layers.join("\n            ")}
    </StateMachine>
    ${[hidden, waiting, reveal, pillsIdle, pillsRefresh, ...cardAnims].map(renderAnim).join("\n    ")}
</Artboard>

<Artboard defaultStateMachineId="0:1502" styleId="0:1501" viewModelId="0:1600" viewModelInstanceId="0:1650" x="600" y="0" width="520" height="470" name="Details" id="0:1500">
    <LayoutComponentStyle name="Details Artboard Style" id="0:1501"/>
${detailsCard}

    <StateMachine name="Details SM" id="0:1502">
            ${loopLayers(detailsAnims).join("\n            ")}
    </StateMachine>
    ${detailsAnims.map(renderAnim).join("\n    ")}
</Artboard>

${playground}
${previewArtboard}
<ComponentAsset artboardId="0:2" name="Weather Scene"/>
<ComponentAsset artboardId="0:1900" name="Weather"/>

<FontAsset file="fonts/Roboto.ttf" exportTypeValue="referenced" name="Roboto" id="0:900"/>
<ScriptAsset file="clouds.luau" name="clouds" id="${CLOUDS_SCRIPT}"/>
<ScriptAsset file="tempgraph.luau" name="tempgraph" id="${GRAPH_SCRIPT}"/>
<ScriptAsset file="glass.luau" name="glass" id="0:1910"/>
<ScriptAsset file="preview_feed.luau" isModule="true" name="preview_feed" id="${id()}"/>
<ScriptAsset file="feed.luau" name="feed" id="${FEED_SCRIPT}"/>

<DataConverterToNumber name="To Number" id="0:850"/>
${converters.join("\n")}

<DataEnumCustom name="TimeOfDay" id="0:820">
    <DataEnumValue key="morning" value="morning" id="0:821"/>
    <DataEnumValue key="day" value="day" id="0:822"/>
    <DataEnumValue key="evening" value="evening" id="0:823"/>
    <DataEnumValue key="night" value="night" id="0:824"/>
</DataEnumCustom>

<DataEnumCustom name="Condition" id="0:800">
${CONDS.map((c, i) => `    <DataEnumValue key="${c}" value="${c}" id="0:${801 + i}"/>`).join("\n")}
</DataEnumCustom>

<ViewModel defaultInstanceId="0:711" name="Day" id="0:700">
    <ViewModelPropertyString name="name" id="0:701"/>
    <ViewModelPropertyString name="high" id="0:702"/>
    <ViewModelPropertyString name="low" id="0:703"/>
    <ViewModelPropertyEnumCustom enumId="0:800" name="condition" id="0:704"/>
    <ViewModelPropertyBoolean name="visible" id="0:705"/>
    <ViewModelPropertyBoolean name="night" id="0:706"/>
    <ViewModelPropertyNumber name="graph" id="0:707"/>
${days.map(([n, h, l, c], i) => `    <ViewModelInstance exports="true" name="Day ${i + 1}" id="0:${711 + i}">
        <ViewModelInstanceString propertyValue="${n}" viewModelPropertyId="0:701"/>
        <ViewModelInstanceString propertyValue="${h}" viewModelPropertyId="0:702"/>
        <ViewModelInstanceString propertyValue="${l}" viewModelPropertyId="0:703"/>
        <ViewModelInstanceEnum propertyValue="${condId(c)}" viewModelPropertyId="0:704"/>
        <ViewModelInstanceBoolean propertyValue="true" viewModelPropertyId="0:705"/>
        <ViewModelInstanceBoolean propertyValue="false" viewModelPropertyId="0:706"/>
        <ViewModelInstanceNumber propertyValue="${graphHeight(i)}" viewModelPropertyId="0:707"/>
    </ViewModelInstance>`).join("\n")}
${[1, 2, 3, 4, 5, 6, 7, 8].map((i) => `    <ViewModelInstance exports="true" name="Hour ${i}" id="0:${720 + i}">
        <ViewModelInstanceString propertyValue="${(9 + i) % 24}" viewModelPropertyId="0:701"/>
        <ViewModelInstanceString propertyValue="${3 + (i % 3)}°" viewModelPropertyId="0:702"/>
        <ViewModelInstanceString propertyValue="" viewModelPropertyId="0:703"/>
        <ViewModelInstanceEnum propertyValue="${condId(i % 4 ? "cloudy" : "rainy")}" viewModelPropertyId="0:704"/>
        <ViewModelInstanceBoolean propertyValue="true" viewModelPropertyId="0:705"/>
        <ViewModelInstanceBoolean propertyValue="false" viewModelPropertyId="0:706"/>
    </ViewModelInstance>`).join("\n")}
</ViewModel>

<ViewModel defaultInstanceId="0:650" name="Weather" id="0:600">
    <ViewModelPropertyEnumCustom enumId="0:800" name="condition" id="0:601"/>
    <ViewModelPropertyBoolean name="isNight" id="0:602"/>
    <ViewModelPropertyString name="conditionLabel" id="0:603"/>
    <ViewModelPropertyString name="location" id="0:604"/>
    <ViewModelPropertyString name="temperature" id="0:605"/>
    <ViewModelPropertyString name="highLow" id="0:606"/>
    <ViewModelPropertyNumber name="windSpeed" id="0:607"/>
    <ViewModelPropertyNumber name="moonPhase" id="0:608"/>
    <ViewModelPropertyBoolean name="showCurrent" id="0:609"/>
    <ViewModelPropertyBoolean name="showForecast" id="0:610"/>
    <ViewModelPropertyEnumCustom enumId="0:820" name="timeOfDay" id="0:630"/>
    <ViewModelPropertyString name="windValue" id="0:631"/>
    <ViewModelPropertyNumber name="windBearing" id="0:632"/>
    <ViewModelPropertyString name="humidityValue" id="0:633"/>
    <ViewModelPropertyString name="pressureValue" id="0:634"/>
    <ViewModelPropertyString name="uvValue" id="0:635"/>
    <ViewModelPropertyBoolean name="showDetails" id="0:636"/>
    <ViewModelPropertyString name="uvLabel" id="0:637"/>
    <ViewModelPropertyNumber name="sunElevation" id="0:638"/>
    <ViewModelPropertyNumber name="fogAmount" id="0:649"/>
    <ViewModelPropertyNumber name="cloudCover" id="0:656"/>
    <ViewModelPropertyNumber name="highCloud" id="0:657"/>
    <ViewModelPropertyNumber name="clearing" id="0:658"/>
    <ViewModelPropertyNumber name="cornerRadius" id="0:659"/>
    <ViewModelPropertyNumber name="sunPath" id="0:639"/>
    <ViewModelPropertyNumber name="moonPath" id="0:640"/>
    <ViewModelPropertyColor name="textColor" id="0:643"/>
    <ViewModelPropertyColor name="textMuted" id="0:644"/>
    <ViewModelPropertyColor name="textHalo" id="0:645"/>
    <ViewModelPropertyNumber name="humidity" id="0:641"/>
    <ViewModelPropertyNumber name="layerMode" id="0:642"/>
    <ViewModelPropertyString name="dateTime" id="0:651"/>
    <ViewModelPropertyString name="clockPattern" id="0:652"/>
    <ViewModelPropertyNumber name="clockOffset" id="0:653"/>
    <ViewModelPropertyString name="clockNames" id="0:654"/>
    <ViewModelPropertyNumber name="clockHour12" id="0:655"/>
    <ViewModelPropertyColor name="pillRimColor" id="0:646"/>
    <ViewModelPropertyNumber name="pillRimBlur" id="0:647"/>
    <ViewModelPropertyColor name="pillRimShade" id="0:648"/>
${[1, 2, 3, 4].map((n) => `    <ViewModelPropertyNumber name="pill${n}LightX" id="0:${690 + n * 2}"/>
    <ViewModelPropertyNumber name="pill${n}LightY" id="0:${691 + n * 2}"/>`).join("\n")}
${[1, 2, 3, 4, 5].map((i) => `    <ViewModelPropertyViewModel viewModelReferenceId="0:700" name="day${i}" id="0:${610 + i}"/>`).join("\n")}
    <ViewModelPropertyTrigger name="reveal" id="0:620"/>
    <ViewModelPropertyTrigger name="pillsRefresh" id="0:663"/>
    <ViewModelInstance exports="true" name="Default" id="0:650">
        <ViewModelInstanceEnum propertyValue="${condId("cloudy")}" viewModelPropertyId="0:601"/>
        <ViewModelInstanceBoolean propertyValue="false" viewModelPropertyId="0:602"/>
        <ViewModelInstanceString propertyValue="Cloudy" viewModelPropertyId="0:603"/>
        <ViewModelInstanceString propertyValue="Home" viewModelPropertyId="0:604"/>
        <ViewModelInstanceString propertyValue="4 °C" viewModelPropertyId="0:605"/>
        <ViewModelInstanceString propertyValue="4 °C / 4 °C" viewModelPropertyId="0:606"/>
        <ViewModelInstanceNumber propertyValue="-1" viewModelPropertyId="0:607"/>
        <ViewModelInstanceNumber propertyValue="0.3" viewModelPropertyId="0:608"/>
        <ViewModelInstanceBoolean propertyValue="true" viewModelPropertyId="0:609"/>
        <ViewModelInstanceBoolean propertyValue="true" viewModelPropertyId="0:610"/>
        <ViewModelInstanceEnum propertyValue="0:822" viewModelPropertyId="0:630"/>
        <ViewModelInstanceString propertyValue="8 km/h" viewModelPropertyId="0:631"/>
        <ViewModelInstanceNumber propertyValue="283" viewModelPropertyId="0:632"/>
        <ViewModelInstanceString propertyValue="85%" viewModelPropertyId="0:633"/>
        <ViewModelInstanceString propertyValue="1030 hPa" viewModelPropertyId="0:634"/>
        <ViewModelInstanceString propertyValue="2" viewModelPropertyId="0:635"/>
        <ViewModelInstanceBoolean propertyValue="true" viewModelPropertyId="0:636"/>
        <ViewModelInstanceString propertyValue="UV" viewModelPropertyId="0:637"/>
        <ViewModelInstanceNumber propertyValue="35" viewModelPropertyId="0:638"/>
        <ViewModelInstanceNumber propertyValue="0" viewModelPropertyId="0:649"/>
        <ViewModelInstanceNumber propertyValue="-1" viewModelPropertyId="0:656"/>
        <ViewModelInstanceNumber propertyValue="-1" viewModelPropertyId="0:657"/>
        <ViewModelInstanceNumber propertyValue="0" viewModelPropertyId="0:658"/>
        <ViewModelInstanceNumber propertyValue="${CARD_RADIUS}" viewModelPropertyId="0:659"/>
        <ViewModelInstanceNumber propertyValue="0.4" viewModelPropertyId="0:639"/>
        <ViewModelInstanceNumber propertyValue="1.3" viewModelPropertyId="0:640"/>
        <ViewModelInstanceColor propertyValue="FFFFFFFF" viewModelPropertyId="0:643"/>
        <ViewModelInstanceColor propertyValue="D9FFFFFF" viewModelPropertyId="0:644"/>
        <ViewModelInstanceColor propertyValue="18000000" viewModelPropertyId="0:645"/>
        <ViewModelInstanceNumber propertyValue="85" viewModelPropertyId="0:641"/>
        <ViewModelInstanceNumber propertyValue="0" viewModelPropertyId="0:642"/>
        <ViewModelInstanceString propertyValue="Thu, Nov 12, 7:05 PM" viewModelPropertyId="0:651"/>
        <ViewModelInstanceString propertyValue="" viewModelPropertyId="0:652"/>
        <ViewModelInstanceNumber propertyValue="0" viewModelPropertyId="0:653"/>
        <ViewModelInstanceString propertyValue="" viewModelPropertyId="0:654"/>
        <ViewModelInstanceNumber propertyValue="0" viewModelPropertyId="0:655"/>
        <ViewModelInstanceColor propertyValue="8CFFFFFF" viewModelPropertyId="0:646"/>
        <ViewModelInstanceNumber propertyValue="0.3" viewModelPropertyId="0:647"/>
        <ViewModelInstanceColor propertyValue="409CC4FF" viewModelPropertyId="0:648"/>
${[1, 2, 3, 4].map((n) => `        <ViewModelInstanceNumber propertyValue="0" viewModelPropertyId="0:${690 + n * 2}"/>
        <ViewModelInstanceNumber propertyValue="-1" viewModelPropertyId="0:${691 + n * 2}"/>`).join("\n")}
        <ViewModelInstanceTrigger viewModelPropertyId="0:620"/>
        <ViewModelInstanceTrigger viewModelPropertyId="0:663"/>
${[1, 2, 3, 4, 5].map((i) => `        <ViewModelInstanceViewModel propertyValue="0:${710 + i}" viewModelPropertyId="0:${610 + i}"/>`).join("\n")}
    </ViewModelInstance>
</ViewModel>

<ViewModel defaultInstanceId="0:1650" name="Details" id="0:1600">
    <ViewModelPropertyEnumCustom enumId="0:800" name="condition" id="0:1601"/>
    <ViewModelPropertyBoolean name="isNight" id="0:1602"/>
    <ViewModelPropertyString name="conditionLabel" id="0:1603"/>
    <ViewModelPropertyString name="location" id="0:1604"/>
    <ViewModelPropertyString name="temperature" id="0:1605"/>
    <ViewModelPropertyNumber name="windSpeed" id="0:1606"/>
    <ViewModelPropertyNumber name="moonPhase" id="0:1607"/>
    <ViewModelPropertyEnumCustom enumId="0:820" name="timeOfDay" id="0:1640"/>
    <ViewModelPropertyNumber name="sunElevation" id="0:1641"/>
    <ViewModelPropertyNumber name="fogAmount" id="0:1644"/>
    <ViewModelPropertyNumber name="cloudCover" id="0:1645"/>
    <ViewModelPropertyNumber name="highCloud" id="0:1646"/>
    <ViewModelPropertyNumber name="clearing" id="0:1647"/>
    <ViewModelPropertyNumber name="sunPath" id="0:1642"/>
    <ViewModelPropertyNumber name="moonPath" id="0:1643"/>
${[1, 2, 3, 4, 5, 6, 7, 8].map((i) => `    <ViewModelPropertyViewModel viewModelReferenceId="0:700" name="hour${i}" id="0:${1610 + i}"/>`).join("\n")}
${DETAIL_STRINGS.map(([name, n]) => `    <ViewModelPropertyString name="${name}" id="0:${n}"/>`).join("\n")}
    <ViewModelPropertyNumber name="windBearing" id="0:1624"/>
    <ViewModelPropertyNumber name="humidity" id="0:1627"/>
    <ViewModelPropertyNumber name="sunProgress" id="0:1636"/>
    <ViewModelInstance exports="true" name="Default" id="0:1650">
        <ViewModelInstanceEnum propertyValue="${condId("cloudy")}" viewModelPropertyId="0:1601"/>
        <ViewModelInstanceBoolean propertyValue="false" viewModelPropertyId="0:1602"/>
        <ViewModelInstanceString propertyValue="Cloudy" viewModelPropertyId="0:1603"/>
        <ViewModelInstanceString propertyValue="Home" viewModelPropertyId="0:1604"/>
        <ViewModelInstanceString propertyValue="4 °C" viewModelPropertyId="0:1605"/>
        <ViewModelInstanceNumber propertyValue="-1" viewModelPropertyId="0:1606"/>
        <ViewModelInstanceNumber propertyValue="0.3" viewModelPropertyId="0:1607"/>
        <ViewModelInstanceEnum propertyValue="0:822" viewModelPropertyId="0:1640"/>
        <ViewModelInstanceNumber propertyValue="35" viewModelPropertyId="0:1641"/>
        <ViewModelInstanceNumber propertyValue="0" viewModelPropertyId="0:1644"/>
        <ViewModelInstanceNumber propertyValue="-1" viewModelPropertyId="0:1645"/>
        <ViewModelInstanceNumber propertyValue="-1" viewModelPropertyId="0:1646"/>
        <ViewModelInstanceNumber propertyValue="0" viewModelPropertyId="0:1647"/>
        <ViewModelInstanceNumber propertyValue="0.4" viewModelPropertyId="0:1642"/>
        <ViewModelInstanceNumber propertyValue="1.3" viewModelPropertyId="0:1643"/>
${[1, 2, 3, 4, 5, 6, 7, 8].map((i) => `        <ViewModelInstanceViewModel propertyValue="0:${720 + i}" viewModelPropertyId="0:${1610 + i}"/>`).join("\n")}
${DETAIL_STRINGS.map(([, n, v]) => `        <ViewModelInstanceString propertyValue="${v}" viewModelPropertyId="0:${n}"/>`).join("\n")}
        <ViewModelInstanceNumber propertyValue="283" viewModelPropertyId="0:1624"/>
        <ViewModelInstanceNumber propertyValue="85" viewModelPropertyId="0:1627"/>
        <ViewModelInstanceNumber propertyValue="0.4" viewModelPropertyId="0:1636"/>
    </ViewModelInstance>
</ViewModel>
<ViewModel defaultInstanceId="${PG_INSTANCE}" name="Playground" id="${PG_VM}">
    <ViewModelPropertyViewModel viewModelReferenceId="0:600" name="weather" id="${PG_WEATHER}"/>
    <ViewModelPropertyNumber name="bgImage" id="${PG_BG_IMAGE}"/>
    <ViewModelPropertyColor name="bgColor" id="${PG_BG_COLOR}"/>
    <ViewModelPropertyString name="placeQuery" id="${PG_PLACE}"/>
    <ViewModelPropertyNumber name="placeGo" id="${PG_GO}"/>
    <ViewModelPropertyString name="placeStatus" id="${PG_STATUS}"/>
    <ViewModelInstance exports="true" name="Playground" id="${PG_INSTANCE}">
        <ViewModelInstanceViewModel propertyValue="0:650" viewModelPropertyId="${PG_WEATHER}"/>
        <ViewModelInstanceNumber propertyValue="1" viewModelPropertyId="${PG_BG_IMAGE}"/>
        <ViewModelInstanceColor propertyValue="FF1B2030" viewModelPropertyId="${PG_BG_COLOR}"/>
        <ViewModelInstanceString propertyValue="" viewModelPropertyId="${PG_PLACE}"/>
        <ViewModelInstanceNumber propertyValue="0" viewModelPropertyId="${PG_GO}"/>
        <ViewModelInstanceString propertyValue="" viewModelPropertyId="${PG_STATUS}"/>
    </ViewModelInstance>
</ViewModel>
</Rive>
`;
// `--release`: the scene as it is published, without the dev-only parts
// (the Playground and Preview artboards, their view model, and the preview's
// feed scripts). scene.rml in the repo is the full one, for the previewer.
const release = (scene) => scene
  .replace(/<Artboard [^>]*name="(Playground|Preview)"[^>]*>[\s\S]*?<\/Artboard>\n?/g, "")
  .replace(/<ViewModel [^>]*name="Playground"[^>]*>[\s\S]*?<\/ViewModel>\n?/, "")
  .replace(/<ScriptAsset file="(preview_feed|feed)\.luau"[^>]*\/>\n?/g, "");
process.stdout.write(process.argv.includes("--release") ? release(out) : out);
