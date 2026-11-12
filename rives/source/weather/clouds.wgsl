// Procedural sky clouds for the weather card background.
//
// Draws the light source and the clouds in front of it:
// - the sun (or, at night, the moon with its phase) travels an arc across the
//   card from sunrise to sunset (the moon from sunset to sunrise);
// - two layers of soft fractal-noise clouds drift left to right forever (a far
//   layer slower than a near one, for depth), lit towards that light: a short
//   march through the cloud (Beer's law plus a softer multiple-scattering
//   term) and a gentle forward-scattering glow near the light. The script (clouds.luau) hands over the
// time and three eased weather inputs; this file only draws.
//
// Output is premultiplied alpha over the sky gradient drawn underneath.

struct U {
    // x, y: render target size in pixels; z: pixels per point;
    // w: drift (seconds at normal speed; the script scales it by wind)
    a: vec4<f32>,
    // x: coverage 0..1 (how much of the sky is cloud)
    // y: darkness 0..1 (0 white fair-weather clouds, 1 storm slate)
    // z: night 0..1
    // w: overlay mode (1): draw only what sits over the text: the sun's light
    //    bleeding onto it, and water drops on the glass in rain
    b: vec4<f32>,
    // x: morning 0..1, y: evening 0..1 (hue of the low-angle light)
    // z: lightning (how stormy the condition is), w: flash (animated strikes)
    c: vec4<f32>,
    // x: sun elevation in degrees, y: moon phase 0..1 (0 new, 0.5 full)
    // z: sun path, w: moon path (0 rise .. 0.5 top .. 1 set, see arcPos)
    d: vec4<f32>,
    // x: rain 0..1, y: downpour 0..1, z: snow 0..1,
    // w: seconds (real time, wraps every 10 minutes)
    e: vec4<f32>,
    // x: how far rain slants sideways per point fallen (from the wind)
    // y: lightning strike number (a new bolt shape and place for each strike)
    // z: night sky base angle (radians; the dome turns with the moon from there)
    // w: fog 0..1
    f: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: U;

// Drift, in points per second.
const FAR_SPEED: f32 = 6.0;
const NEAR_SPEED: f32 = 14.0;

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {
    // One triangle that covers the whole target.
    var corners = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
    return vec4(corners[vi], 0.0, 1.0);
}

// Integer hash of a lattice point → 0..1. Integer maths is exact and the same
// on every GPU; the usual fract(p * big) float hash streaked and blocked on
// mobile GPUs (Adreno), whose float rounding differs from desktop GPUs.
fn hash(i: vec2<i32>) -> f32 {
    var h = (u32(i.x) * 0x8da6b343u) ^ (u32(i.y) * 0xd8163841u);
    h = (h ^ (h >> 15u)) * 0x2c1b3c6du;
    h = (h ^ (h >> 12u)) * 0x297a2d39u;
    h = h ^ (h >> 15u);
    return f32(h >> 8u) * (1.0 / 16777216.0);
}

fn noise(p: vec2<f32>) -> f32 {
    let cell = floor(p);
    let f = p - cell;
    let i = vec2<i32>(cell);
    let w = f * f * (3.0 - 2.0 * f);
    let a = hash(i);
    let b = hash(i + vec2<i32>(1, 0));
    let c = hash(i + vec2<i32>(0, 1));
    let d = hash(i + vec2<i32>(1, 1));
    return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

// Fractal noise with `octaves` octaves (at most 5), normalised to about 0..1.
fn fbm(p: vec2<f32>, octaves: i32) -> f32 {
    var sum = 0.0;
    var amp = 0.5;
    var total = 0.0;
    var q = p;
    for (var k = 0; k < 5; k++) {
        if (k >= octaves) {
            break;
        }
        sum += amp * noise(q);
        total += amp;
        q = q * 2.03 + vec2(17.1, 9.2);
        amp *= 0.47;
    }
    return sum / total;
}

// Cloud density 0..1 at warped coordinates `qw`: a wide, smooth ramp so clouds
// thin out softly at their edges, and gentle low-amplitude erosion (no sharp
// ridges, which looked chrome-like).
fn density(qw: vec2<f32>, coverage: f32, octaves: i32) -> f32 {
    let base = fbm(qw, octaves);
    let detail = noise(qw * 3.1 + vec2(3.7, 1.9));
    let n = base - (detail - 0.5) * 0.06;
    let threshold = mix(0.70, 0.26, coverage);
    let x = clamp((n - threshold) / 0.34, 0.0, 1.0);
    return x * x * (3.0 - 2.0 * x);
}

// Domain warp: a second, slowly changing noise field bends the first, so
// clouds swell, merge and tear apart as they drift. `evolve` runs on the
// wind-scaled drift, so windier skies churn faster.
fn warped(q: vec2<f32>, evolve: f32) -> vec2<f32> {
    let warp = vec2(
        fbm(q * 0.6 + vec2(evolve * 0.031, evolve * 0.017), 4),
        fbm(q * 0.6 + vec2(5.2 - evolve * 0.023, 1.3 + evolve * 0.029), 4),
    );
    return q + (warp - 0.5) * 0.75 + vec2(0.0, evolve * 0.012);
}

/// Premultiplied "over".
fn over(top: vec4<f32>, below: vec4<f32>) -> vec4<f32> {
    return vec4(top.rgb + below.rgb * (1.0 - top.a), top.a + below.a * (1.0 - top.a));
}

// ---- rain and snow ---------------------------------------------------------------
// Both fall in three layers for depth: far layers are smaller, fainter, denser
// and slower; near ones larger and faster. Each layer is a grid of cells that
// slides down over time; a hash decides whether a cell holds a drop / flake
// and where. `depth` runs from 0 (far) to 1 (near).

/// Rain: thin motion-blurred streaks, slanted by the wind, brighter at the head.
fn rainLayer(p: vec2<f32>, time: f32, depth: f32, density: f32, slant: f32, seed: i32, px: f32) -> f32 {
    // Rotate so y runs along the fall direction.
    let dir = normalize(vec2(slant, 1.0));
    let q = vec2(p.x * dir.y - p.y * dir.x, p.x * dir.x + p.y * dir.y);
    let cellW = 6.0 + 8.0 * depth;
    let cellH = 60.0 + 90.0 * depth;
    let speed = 420.0 + 520.0 * depth;
    let len = 14.0 + 20.0 * depth;
    let halfWidth = 0.35 + 0.45 * depth;
    let y = q.y - time * speed;
    let cx = i32(floor(q.x / cellW));
    var a = 0.0;
    for (var k = 0; k < 2; k++) {
        let cell = vec2<i32>(cx, i32(floor(y / cellH)) - k);
        let cellKey = cell + vec2(seed * 7919, seed * 104729);
        if (hash(cellKey) > density) {
            continue;
        }
        let ox = (0.15 + 0.7 * hash(cellKey + vec2(13, 7))) * cellW;
        let oy = hash(cellKey + vec2(5, 29)) * cellH;
        let local = vec2(q.x - (f32(cell.x) * cellW + ox), y - (f32(cell.y) * cellH + oy));
        let across = 1.0 - smoothstep(halfWidth, halfWidth + px, abs(local.x));
        let along = smoothstep(-len, 0.0, local.y) * (1.0 - smoothstep(0.0, 1.5, local.y));
        a = max(a, across * along * (0.55 + 0.45 * hash(cellKey + vec2(3, 3))));
    }
    return a;
}

/// Snow: soft round flakes swaying as they fall; near flakes are big and
/// out of focus, far ones small and sharp.
fn snowLayer(p: vec2<f32>, time: f32, depth: f32, density: f32, slant: f32, seed: i32, px: f32) -> f32 {
    let cellSize = 18.0 + 26.0 * depth;
    let speed = 14.0 + 34.0 * depth;
    let fallen = time * speed;
    let q = vec2(p.x - fallen * slant, p.y - fallen);
    let base = vec2<i32>(floor(q / cellSize));
    var a = 0.0;
    for (var j = -1; j <= 0; j++) {
        for (var i = -1; i <= 1; i++) {
            let cell = base + vec2(i, j);
            let cellKey = cell + vec2(seed * 7919, seed * 104729);
            if (hash(cellKey) > density) {
                continue;
            }
            let h = hash(cellKey + vec2(17, 3));
            let sway = sin(time * (0.7 + 0.6 * h) + h * 6.2831853) * (2.0 + 5.0 * depth);
            let centre = (vec2<f32>(cell) + vec2(0.15 + 0.7 * hash(cellKey + vec2(2, 9)), 0.15 + 0.7 * hash(cellKey + vec2(8, 1)))) * cellSize
                       + vec2(sway, 0.0);
            let radius = (0.7 + 2.0 * depth) * (0.6 + 0.8 * hash(cellKey + vec2(4, 4)));
            let blur = px + radius * 0.8 * depth * depth;
            let d = length(q - centre);
            let flake = 1.0 - smoothstep(max(radius - blur, 0.0), radius + blur, d);
            a = max(a, flake * mix(1.0, 0.55, depth * depth));
        }
    }
    return a;
}

/// Rain and snow over everything else in the sky (premultiplied).
fn precipitation(p: vec2<f32>, ppp: f32, night: f32) -> vec4<f32> {
    let rain = clamp(u.e.x, 0.0, 1.0);
    let pour = clamp(u.e.y, 0.0, 1.0);
    let snow = clamp(u.e.z, 0.0, 1.0);
    let time = u.e.w;
    let slant = u.f.x;
    let px = 1.0 / ppp;
    var acc = vec4(0.0);
    if (rain > 0.001) {
        let density = 0.30 + 0.45 * pour;
        var a = 0.0;
        a = max(a, rainLayer(p, time, 0.0, density, slant, 1, px) * 0.22);
        a = max(a, rainLayer(p, time, 0.5, density, slant, 2, px) * 0.32);
        a = max(a, rainLayer(p, time, 1.0, density * 0.8, slant, 3, px) * (0.42 + 0.12 * pour));
        a *= rain;
        let col = mix(vec3(0.86, 0.91, 1.0), vec3(0.62, 0.68, 0.80), night);
        acc = vec4(col * a, a);
    }
    if (snow > 0.001) {
        let drift = slant * 2.2;
        var a = 0.0;
        a = max(a, snowLayer(p, time, 0.0, 0.55, drift, 4, px) * 0.55);
        a = max(a, snowLayer(p, time, 0.5, 0.45, drift, 5, px) * 0.75);
        a = max(a, snowLayer(p, time, 1.0, 0.35, drift, 6, px) * 0.85);
        a *= snow;
        let col = mix(vec3(1.0), vec3(0.80, 0.84, 0.92), night);
        acc = over(vec4(col * a, a), acc);
    }
    return acc;
}

// ---- lightning ---------------------------------------------------------------------
// A bolt is a jagged channel: a 1-D noise with straight segments between
// random points (linear, not smoothed, so it kinks like real lightning) at
// three scales. The main channel runs from the cloud base off the bottom of
// the card, narrowing; a few branches split off it, thinner and fading out.

/// Jagged 1-D noise in -1..1: straight lines between random values.
fn jag(x: f32, seed: i32) -> f32 {
    let i = i32(floor(x));
    let f = x - floor(x);
    let a = hash(vec2(i, seed));
    let b = hash(vec2(i + 1, seed));
    return mix(a, b, f) * 2.0 - 1.0;
}

/// Sideways offset of a channel at distance `s` along it.
fn channel(s: f32, seed: i32, scale: f32) -> f32 {
    return (jag(s / 38.0, seed) * 16.0 + jag(s / 13.0, seed + 11) * 6.0 + jag(s / 4.5, seed + 23) * 2.0) * scale;
}

/// Light from one straight-ish channel starting at `start`, running along
/// `dir` for `len` points: returns (core, glow).
fn channelLight(p: vec2<f32>, start: vec2<f32>, dir: vec2<f32>, len: f32, width: f32, seed: i32, scale: f32, px: f32) -> vec2<f32> {
    let rel = p - start;
    let s = dot(rel, dir);
    if (s < -4.0 || s > len + 4.0) {
        return vec2(0.0);
    }
    let across = dot(rel, vec2(-dir.y, dir.x));
    // Distance to the channel, corrected for its local slope.
    let off = channel(s, seed, scale);
    let slope = (channel(s + 1.0, seed, scale) - off);
    let d = abs(across - off) / sqrt(1.0 + slope * slope);
    let taper = 1.0 - 0.6 * clamp(s / len, 0.0, 1.0);
    let fade = 1.0 - smoothstep(len * 0.7, len, s);
    let w = width * taper;
    let core = (1.0 - smoothstep(w, w + px * 1.2, d)) * fade;
    let glow = (exp(-d / (5.0 * taper)) * 0.55 + exp(-d / 24.0) * 0.22) * fade;
    return vec2(core, glow);
}

/// The whole bolt for strike number `strike` (premultiplied), at brightness `flash`.
fn lightningBolt(p: vec2<f32>, size: vec2<f32>, strike: f32, flash: f32, px: f32) -> vec4<f32> {
    let seed = i32(strike) * 97 + 5;
    let x0 = size.x * (0.18 + 0.64 * hash(vec2(seed, 3)));
    let lean = (hash(vec2(seed, 5)) - 0.5) * 0.5;
    let top = vec2(x0, 14.0);
    let mainDir = normalize(vec2(lean, 1.0));
    let mainLen = size.y + 20.0;
    var light = channelLight(p, top, mainDir, mainLen, 1.1, seed, 1.0, px);
    // Branches split off the main channel and angle away from it.
    for (var b = 0; b < 3; b++) {
        let bs = seed + 31 * (b + 1);
        let at = mainLen * (0.15 + 0.45 * hash(vec2(bs, 1)));
        let fork = top + mainDir * at + vec2(mainDir.y, -mainDir.x) * channel(at, seed, 1.0) * -1.0;
        let side = select(-1.0, 1.0, hash(vec2(bs, 2)) > 0.5);
        let angle = side * (0.35 + 0.55 * hash(vec2(bs, 4)));
        let ca = cos(angle);
        let sa = sin(angle);
        let dir = normalize(vec2(mainDir.x * ca - mainDir.y * sa, mainDir.x * sa + mainDir.y * ca));
        let len = 30.0 + 60.0 * hash(vec2(bs, 6));
        let branch = channelLight(p, fork, dir, len, 0.6, bs, 0.55, px) * vec2(0.8, 0.6);
        light = max(light, branch);
    }
    let core = light.x * flash;
    let glow = min(light.y * flash, 1.0);
    let rgb = vec3(1.0, 1.0, 1.0) * core + vec3(0.70, 0.74, 1.0) * glow * (1.0 - core);
    let a = clamp(core + glow * (1.0 - core), 0.0, 1.0);
    return vec4(rgb, a);
}

// ---- night sky: stars, the Milky Way, shooting stars --------------------------------
// Stars sit one per cell (when the cell's hash says so), away from the cell
// edges so each needs only its own cell. Brightness follows a steep power law
// (many faint, few bright); colour runs from blue-white to warm; each twinkles
// gently at its own rate; the brightest get a soft glow and faint spikes.

/// One layer of stars; `chance` of a star per cell, `boost` for the Milky Way.
fn starLayer(p: vec2<f32>, cellSize: f32, chance: f32, seed: i32, time: f32, px: f32) -> vec3<f32> {
    let cell = vec2<i32>(floor(p / cellSize));
    let k = cell + vec2(seed * 7919, seed * 3571);
    if (hash(k) > chance) {
        return vec3(0.0);
    }
    let centre = (vec2<f32>(cell) + vec2(0.25 + 0.5 * hash(k + vec2(1, 7)), 0.25 + 0.5 * hash(k + vec2(9, 2)))) * cellSize;
    let mag = pow(hash(k + vec2(4, 4)), 5.0);              // mostly faint
    let rel = p - centre;
    let d = length(rel);
    let sigma = max(0.35 + 0.55 * mag, px * 0.6);
    var b = exp(-d * d / (2.0 * sigma * sigma)) * (0.35 + 0.65 * mag);
    // Bright stars: a soft glow and faint diffraction spikes.
    let bright = smoothstep(0.55, 1.0, mag);
    b += bright * (exp(-d / 2.5) * 0.25
        + (exp(-abs(rel.y) / 0.45) * exp(-abs(rel.x) / 4.5) + exp(-abs(rel.x) / 0.45) * exp(-abs(rel.y) / 4.5)) * 0.18);
    let h = hash(k + vec2(13, 5));
    let twinkle = 0.78 + 0.22 * sin(time * (1.5 + 3.0 * h) + h * 40.0);
    let temp = hash(k + vec2(6, 11));
    let colour = select(
        mix(vec3(0.80, 0.87, 1.0), vec3(1.0), smoothstep(0.0, 0.5, temp)),
        mix(vec3(1.0), vec3(1.0, 0.86, 0.70), smoothstep(0.5, 1.0, temp)),
        temp > 0.5,
    );
    return colour * b * twinkle;
}

/// The Milky Way: how strong the band is here (0..1), and its glow (rgb, a).
fn milkyWay(p: vec2<f32>, size: vec2<f32>) -> vec4<f32> {
    // A band rising from lower left to upper right across the card.
    let centre = vec2(size.x * 0.55, size.y * 0.42);
    let dir = normalize(vec2(1.0, -0.42));
    let rel = p - centre;
    let along = dot(rel, dir);
    let across = dot(rel, vec2(-dir.y, dir.x));
    let wobble = (fbm(vec2(along * 0.006, 1.7), 3) - 0.5) * 40.0;
    let v = across - wobble;
    let band = exp(-(v * v) / (2.0 * 34.0 * 34.0));
    // Clumpy glow and a dark dust lane a little off the middle.
    let clumps = fbm(vec2(along, v) * 0.018 + vec2(4.3, 8.1), 4);
    let dust = smoothstep(0.5, 0.72, fbm(vec2(along * 0.012, v * 0.03) + vec2(1.1, 3.3), 4))
             * exp(-((v - 6.0) * (v - 6.0)) / (2.0 * 12.0 * 12.0));
    let glow = band * (0.5 + 0.8 * clumps) * (1.0 - 0.5 * dust);
    let core = exp(-(v * v) / (2.0 * 14.0 * 14.0));
    let colour = mix(vec3(0.78, 0.82, 1.0), vec3(1.0, 0.94, 0.86), core * 0.5);
    let a = clamp(glow * 0.1, 0.0, 1.0);
    return vec4(colour * a, band);
}

/// Shooting stars: in each 7-second slot there may be one, at a random time,
/// place and angle: a thin streak with a bright head and a fading tail.
fn shootingStar(p: vec2<f32>, size: vec2<f32>, time: f32, px: f32) -> f32 {
    let SLOT = 7.0;
    let slot = i32(floor(time / SLOT));
    let k = vec2(slot, 77);
    if (hash(k) > 0.45) {
        return 0.0;
    }
    let start = SLOT * f32(slot) + hash(k + vec2(1, 0)) * (SLOT - 1.0);
    let life = 0.55 + 0.35 * hash(k + vec2(2, 0));
    let t = (time - start) / life;
    if (t < 0.0 || t > 1.0) {
        return 0.0;
    }
    let origin = vec2(size.x * (0.1 + 0.8 * hash(k + vec2(3, 0))), size.y * (0.05 + 0.35 * hash(k + vec2(4, 0))));
    let side = select(-1.0, 1.0, hash(k + vec2(5, 0)) > 0.5);
    let angle = 0.35 + 0.45 * hash(k + vec2(6, 0));
    let dir = vec2(cos(angle) * side, sin(angle));
    let travel = 120.0 + 80.0 * hash(k + vec2(7, 0));
    let head = origin + dir * travel * t;
    let tail = 30.0 + 40.0 * t;
    let rel = p - head;
    let s = -dot(rel, dir);                    // distance back along the tail
    let off = abs(dot(rel, vec2(-dir.y, dir.x)));
    if (s < -1.5 || s > tail) {
        return 0.0;
    }
    let width = 0.5 + 0.4 * (1.0 - clamp(s / tail, 0.0, 1.0));
    let line = 1.0 - smoothstep(width, width + px, off);
    let fade = pow(1.0 - clamp(s / tail, 0.0, 1.0), 1.6);
    let headGlow = exp(-length(rel) / 1.6) * 0.6;
    let envelope = sin(3.14159265 * t);
    return clamp(line * fade + headGlow, 0.0, 1.0) * envelope;
}

/// How far the sky dome turns (radians) over the moon's whole crossing.
const SKY_TURN: f32 = 0.8;

/// The whole night sky over the sky gradient (premultiplied).
fn nightSkyLight(p: vec2<f32>, size: vec2<f32>, visible: f32, moonWash: f32, time: f32, px: f32) -> vec4<f32> {
    // The sky dome turns about a celestial pole above the card, in step with
    // the moon but the opposite way: as the moon crosses left to right the
    // stars and the Milky Way turn right to left, about a card width over the
    // moon's whole crossing. Looked up at rotated coordinates (a larger angle
    // moves them left).
    let pole = vec2(size.x * 0.3, -size.y * 1.4);
    let angle = u.f.z + u.d.w * SKY_TURN;
    let ca = cos(angle);
    let sa = sin(angle);
    let rel = p - pole;
    let sp = pole + vec2(rel.x * ca + rel.y * sa, -rel.x * sa + rel.y * ca);
    let mw = milkyWay(sp, size);
    var light = vec3(0.0);
    light += starLayer(sp, 16.0, 0.18, 1, time, px);
    light += starLayer(sp + vec2(5.0, 3.0), 12.0, 0.06, 2, time, px) * 0.7;
    // More faint stars inside the Milky Way, dimmed by moonlight.
    light += starLayer(sp + vec2(2.0, 7.0), 8.0, 0.15 * mw.w, 3, time, px) * 0.45 * (1.0 - moonWash * 0.8);
    light += vec3(0.85, 0.90, 1.0) * shootingStar(p, size, time, px);
    let a = clamp(max(light.r, max(light.g, light.b)), 0.0, 1.0);
    let stars = vec4(light, a) * visible;
    return over(stars, mw * (visible * (1.0 - moonWash * 0.85)));
}

// ---- lens flare ------------------------------------------------------------------
// A gentle camera-lens flare from the sun: faint coloured ghosts strung along
// the line from the sun through the middle of the card (and beyond it), and a
// soft horizontal streak through the sun. Drawn over the clouds, as a lens
// would, and faded by how much cloud covers the sky.

/// One ghost: a soft disc with a slightly brighter rim.
fn ghost(p: vec2<f32>, centre: vec2<f32>, radius: f32, colour: vec3<f32>, strength: f32) -> vec4<f32> {
    let d = length(p - centre) / radius;
    let body = (1.0 - smoothstep(0.55, 1.0, d)) * 0.55;
    let rim = exp(-pow((d - 0.92) / 0.08, 2.0)) * 0.45;
    let a = (body + rim) * strength;
    return vec4(colour * a, a);
}

fn lensFlare(p: vec2<f32>, size: vec2<f32>, sun: vec2<f32>, strength: f32) -> vec4<f32> {
    let centre = size * 0.5;
    let axis = centre - sun;
    var acc = vec4(0.0);
    acc = over(ghost(p, sun + axis * 0.55, 9.0, vec3(1.0, 0.80, 0.55), 0.24 * strength), acc);
    acc = over(ghost(p, sun + axis * 0.95, 5.0, vec3(0.75, 1.0, 0.80), 0.30 * strength), acc);
    acc = over(ghost(p, sun + axis * 1.35, 16.0, vec3(0.70, 0.78, 1.0), 0.17 * strength), acc);
    acc = over(ghost(p, sun + axis * 1.75, 7.0, vec3(0.95, 0.75, 1.0), 0.21 * strength), acc);
    // Horizontal streak.
    let rel = p - sun;
    let streak = exp(-abs(rel.y) / 1.6) * exp(-abs(rel.x) / 130.0) * 0.30 * strength;
    acc = over(vec4(vec3(1.0, 0.95, 0.85) * streak, streak), acc);
    return acc;
}

// ---- moon surface ------------------------------------------------------------------
// A simplified map of the near side (x right, y down, unit disc): the dark
// maria that make the "face" (Oceanus Procellarum, Imbrium, Serenitatis,
// Tranquillitatis, Crisium, Fecunditatis, Nectaris, Nubium, Humorum, Frigoris),
// with ragged edges from noise; crater grain on top; and the bright ray system
// of Tycho near the bottom. Returns albedo (highlands ~1, maria ~0.55).

/// Soft elliptical patch: `weight` inside, fading out gradually over a wide edge.
fn mare(q: vec2<f32>, c: vec2<f32>, r: vec2<f32>, ragged: f32, weight: f32) -> f32 {
    let d = length((q - c) / r) + ragged;
    return (1.0 - smoothstep(0.45, 1.25, d)) * weight;
}

fn moonAlbedo(q: vec2<f32>) -> f32 {
    let ragged = (fbm(q * 3.5 + vec2(2.3, 8.1), 4) - 0.5) * 0.9;
    var m = 0.0;
    m = max(m, mare(q, vec2(-0.56, -0.02), vec2(0.32, 0.50), ragged, 0.85));  // Oceanus Procellarum
    m = max(m, mare(q, vec2(-0.30, -0.40), vec2(0.27, 0.23), ragged, 1.0));   // Imbrium
    m = max(m, mare(q, vec2(0.12, -0.36), vec2(0.17, 0.16), ragged, 0.95));   // Serenitatis
    m = max(m, mare(q, vec2(0.32, -0.08), vec2(0.22, 0.19), ragged, 0.95));   // Tranquillitatis
    m = max(m, mare(q, vec2(0.70, -0.28), vec2(0.11, 0.13), ragged, 0.9));    // Crisium
    m = max(m, mare(q, vec2(0.56, 0.16), vec2(0.13, 0.17), ragged, 0.7));     // Fecunditatis
    m = max(m, mare(q, vec2(0.34, 0.30), vec2(0.09, 0.10), ragged, 0.65));    // Nectaris
    m = max(m, mare(q, vec2(-0.16, 0.38), vec2(0.19, 0.15), ragged, 0.7));    // Nubium
    m = max(m, mare(q, vec2(-0.47, 0.37), vec2(0.11, 0.10), ragged, 0.75));   // Humorum
    m = max(m, mare(q, vec2(-0.05, -0.68), vec2(0.42, 0.09), ragged, 0.45));  // Frigoris
    // Maria are darker, with their own slow variation; highlands carry fine
    // crater grain.
    let inner = (fbm(q * 6.0 + vec2(7.7, 3.1), 3) - 0.5) * 0.18;
    let grain = (noise(q * 26.0 + vec2(5.1, 1.7)) - 0.5) * 0.06 + (noise(q * 60.0 + vec2(9.3, 4.4)) - 0.5) * 0.04;
    var albedo = mix(1.0 + grain, 0.64 + inner + grain * 0.4, m);
    // Tycho: a small bright crater with long faint rays.
    let tycho = q - vec2(-0.12, 0.70);
    let td = length(tycho);
    let rays = pow(max(cos(atan2(tycho.y, tycho.x) * 9.0 + noise(q * 6.0) * 3.0), 0.0), 10.0) * exp(-td * 2.2) * 0.16;
    albedo += exp(-td * td / 0.0016) * 0.25 + rays;
    return albedo;
}

// ---- fog -----------------------------------------------------------------------------
/// An even, milky veil over the whole scene: a little denser towards the
/// ground, with only a faint, very slow drift so it never looks streaky. Lit
/// by the sky: pale grey by day, warm in twilight, dim blue-grey at night.
fn fogVeil(p: vec2<f32>, height: f32, t: f32, amount: f32, elevation: f32, twilight: f32, illum: f32) -> vec4<f32> {
    if (amount < 0.001) {
        return vec4(0.0);
    }
    let daylight = smoothstep(-6.0, 4.0, elevation);
    let nightCol = vec3(0.20, 0.23, 0.29) * (0.75 + 0.25 * illum);
    let dayCol = mix(vec3(0.80, 0.82, 0.85), vec3(0.92, 0.82, 0.72), twilight * 0.6);
    let col = mix(nightCol, dayCol, daylight);
    let depth = 0.52 + 0.28 * smoothstep(0.05, 1.0, p.y / height);
    let drift = fbm(vec2((p.x - t * 2.5) * 0.004, p.y * 0.006 + 3.7), 3) - 0.5;
    let a = clamp(amount * depth * (1.0 + drift * 0.12), 0.0, 1.0);
    return vec4(col * a, a);
}

// ---- water drops on the glass -------------------------------------------------------
// In rain the card looks like a window, drawn in the overlay pass so the
// water sits over the text. Everything is water shaded the same way, from a
// distance field: a body darkening towards a crisp outline, light refracted
// to a bright crescent low inside, and a glint on top.
// - a dense haze of tiny droplets;
// - clinging drops of widely varied size and irregular, tilted, egg-ish
//   outlines that form and dry off, each time somewhere new;
// - rivulets: a drop slips down in fits and starts, and the water it leaves
//   is part of it: a neck as wide as the drop that thins upwards into a
//   streak, merged into the drop, along a path of its own (wiggle, drift,
//   length and speed differ per rivulet).

/// Smooth minimum of two distances (blends shapes into one body).
fn smin(a: f32, b: f32, k: f32) -> f32 {
    let h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
}

/// Shading for water at signed distance `dist` (negative inside) from its
/// edge, where the water is `thick` points across at this spot; `low` is
/// how far down the drop the point is (-1 top .. 1 bottom) for the crescent.
fn waterShade(dist: f32, thick: f32, low: f32, glintAt: f32, px: f32, glint: f32) -> vec4<f32> {
    if (dist > 2.0 * px) {
        return vec4(0.0);
    }
    let cover = 1.0 - smoothstep(-px, px, dist);
    let depth = clamp(-dist / max(thick, 0.3), 0.0, 1.0);     // 0 at the edge, 1 deep inside
    let body = 0.18 + 0.22 * (1.0 - smoothstep(0.0, 0.9, depth));
    let outline = (1.0 - smoothstep(0.0, 0.18, depth)) * 0.3;
    let crescent = smoothstep(0.05, 0.6, low) * smoothstep(0.12, 0.45, depth) * 0.75;
    let spot = glintAt * glint;
    let darkA = clamp(body + outline, 0.0, 1.0);
    let lightA = clamp(crescent * 0.6 + spot, 0.0, 1.0);
    let a = clamp(darkA + lightA * (1.0 - darkA), 0.0, 1.0) * cover;
    let rgb = (vec3(0.05, 0.06, 0.08) * darkA * (1.0 - lightA) + vec3(0.92, 0.94, 0.97) * lightA) * cover;
    return vec4(rgb, a);
}

/// Distance to an irregular drop: radius `r`, taller by `stretch`, tilted by
/// `tilt`, its outline wobbling by `wobble` (phase `ph`). Returns (distance,
/// how low inside, glint).
fn dropField(rel: vec2<f32>, r: f32, stretch: f32, tilt: f32, wobble: f32, ph: f32) -> vec3<f32> {
    let c = cos(tilt);
    let s = sin(tilt);
    let t = vec2(rel.x * c - rel.y * s, rel.x * s + rel.y * c);
    let q = vec2(t.x, t.y / stretch);
    let ang = atan2(q.y, q.x);
    let rr = r * (1.0 + wobble * (0.6 * sin(2.0 * ang + ph) + 0.4 * sin(3.0 * ang + ph * 1.7)));
    let dist = length(q) - rr;
    let low = clamp(rel.y / (r * stretch), -1.0, 1.0);
    let g = q / r - vec2(-0.25, -0.5);
    return vec3(dist, low, exp(-dot(g, g) / 0.018));
}

/// The x of rivulet `seed`'s path at height y: its own wiggle and drift.
fn rivuletX(x0: f32, y: f32, seed: i32) -> f32 {
    let f1 = 0.03 + 0.08 * hash(vec2(seed, 51));
    let a1 = 0.5 + 2.5 * hash(vec2(seed, 52));
    let drift = (hash(vec2(seed, 53)) - 0.5) * 0.12;
    let jitter = (noise(vec2(y * (0.03 + 0.05 * hash(vec2(seed, 54))), f32(seed) * 0.37)) - 0.5) * (2.0 + 6.0 * hash(vec2(seed, 55)));
    return x0 + sin(y * f1 + hash(vec2(seed, 56)) * 6.28) * a1 + y * drift + jitter;
}

fn glassDrops(p: vec2<f32>, size: vec2<f32>, time: f32, amount: f32, glint: f32, px: f32) -> vec4<f32> {
    if (amount < 0.001) {
        return vec4(0.0);
    }
    var acc = vec4(0.0);

    // Tiny droplets: dense, long-lived, varied.
    let FINE = 7.0;
    let fc = vec2<i32>(floor(p / FINE));
    let fk = fc + vec2(17, 3);
    if (hash(fk) < 0.5 * amount) {
        let c = (vec2<f32>(fc) + vec2(0.2 + 0.6 * hash(fk + vec2(1, 1)), 0.2 + 0.6 * hash(fk + vec2(2, 2)))) * FINE;
        let r = 0.3 + 1.2 * pow(hash(fk + vec2(3, 3)), 1.5);
        let f = dropField(p - c, r, 1.0 + 0.15 * hash(fk + vec2(4, 4)), 0.0, 0.08, hash(fk + vec2(5, 5)) * 6.28);
        acc = over(waterShade(f.x, r, f.y, f.z, px, glint * 0.6) * 0.8, acc);
    }

    // Clinging drops: one candidate per cell, re-placed every life cycle.
    let CELL = 22.0;
    let base = vec2<i32>(floor(p / CELL));
    for (var j = -1; j <= 1; j++) {
        for (var i = -1; i <= 1; i++) {
            let cell = base + vec2(i, j);
            let h0 = hash(cell + vec2(311, 17));
            let period = 5.0 + 11.0 * h0;
            let shifted = time + h0 * 97.0;
            let cycle = i32(floor(shifted / period));
            let age = fract(shifted / period);
            let k = cell + vec2(cycle * 131, cycle * 71);
            if (hash(k) > 0.5 * amount) {
                continue;
            }
            let size01 = pow(hash(k + vec2(5, 1)), 2.6);
            let r = 0.9 + 5.6 * size01;
            let centre = (vec2<f32>(cell) + vec2(0.15 + 0.7 * hash(k + vec2(1, 9)), 0.15 + 0.7 * hash(k + vec2(7, 3)))) * CELL;
            let life = smoothstep(0.0, 0.05, age) * (1.0 - smoothstep(0.85, 1.0, age));
            let stretch = 1.0 + (0.05 + 0.3 * hash(k + vec2(8, 8))) * size01 * 2.0;
            let tilt = (hash(k + vec2(9, 2)) - 0.5) * 0.6;
            let wobble = 0.03 + 0.12 * hash(k + vec2(2, 6)) * (0.4 + size01);
            let f = dropField(p - centre, r * (0.8 + 0.2 * life), stretch, tilt, wobble, hash(k + vec2(6, 2)) * 6.28);
            acc = over(waterShade(f.x, r, f.y, f.z, px, glint) * life, acc);
        }
    }

    // Rivulets: unevenly spaced lanes. Drop and trail are one body.
    let LANE = 40.0;
    let lane = i32(floor(p.x / LANE));
    for (var i = -1; i <= 1; i++) {
        let l = lane + i;
        let hl = hash(vec2(l, 907));
        if (hl > 0.6 * amount) {
            continue;
        }
        let span = size.y + 120.0;
        let rate = 0.25 + 0.7 * hash(vec2(l, 13));               // slips per second
        let steps = time * rate + hl * 400.0;
        let slip = floor(steps) + smoothstep(0.45 + 0.3 * hash(vec2(l, 14)), 1.0, fract(steps));
        let travel = slip * (6.0 + 14.0 * hash(vec2(l, 21)));
        let lap = floor(travel / span);
        let seed = l * 37 + i32(lap) * 11;
        let y = travel - lap * span - 60.0;
        let x0 = (f32(l) + 0.1 + 0.8 * hash(vec2(seed, 29))) * LANE;
        let r = 2.2 + 2.8 * hash(vec2(seed, 41));
        let trailLen = 40.0 + 220.0 * hash(vec2(seed, 43));
        let dropX = rivuletX(x0, y, seed);
        // The drop, a bulb that hangs a little.
        let fd = dropField(p - vec2(dropX, y), r, 1.2 + 0.15 * hash(vec2(seed, 44)), 0.0,
                           0.05 + 0.06 * hash(vec2(seed, 45)), hash(vec2(seed, 46)) * 6.28);
        // The trail above it: as wide as the drop's neck where it joins,
        // thinning upwards, ending where this rivulet started.
        let above = y - p.y;
        var dTrail = 1e4;
        var tw = 0.5;
        if (above > 0.0 && above < trailLen) {
            let tx = rivuletX(x0, p.y, seed);
            let up = above / trailLen;
            tw = mix(r * 0.62, 0.45 + 0.3 * hash(vec2(seed, 47)), smoothstep(0.0, 0.35, up)) * (1.0 - 0.6 * smoothstep(0.75, 1.0, up))
               * (0.85 + 0.3 * noise(vec2(p.y * 0.15, f32(seed))));
            dTrail = abs(p.x - tx) - tw;
        }
        let dist = smin(fd.x, dTrail, 1.5 + r * 0.25);
        let thick = select(tw, r, fd.x < dTrail + 1.0);
        let low = select(0.0, fd.y, fd.x < dTrail + 1.0);
        let gl = select(0.0, fd.z, fd.x < dTrail + 1.0);
        acc = over(waterShade(dist, thick, low, gl, px, glint), acc);
    }
    return acc * min(amount * 1.3, 1.0);
}

// The sun and moon travel an arc across the card: rising at the left edge just
// above the forecast row, over the top centre, setting at the right edge.
// `t` is 0 at rise, 0.5 at the top, 1 at set; past either end the light sinks
// below the arc's ends.
const ARC_HORIZON: f32 = 108.0; // points from the top where the arc meets its ends
const ARC_PEAK: f32 = 30.0;     // points from the top at the arc's highest point
const ARC_INSET: f32 = 22.0;    // points between the card edge and the arc's ends

fn arcPos(t: f32, size: vec2<f32>) -> vec2<f32> {
    // On short (current-only) cards the arc stays clear of the bottom row.
    let horizon = min(ARC_HORIZON, size.y * 0.62);
    let a = 3.14159265 * t;
    let half = size.x * 0.5;
    return vec2(half - (half - ARC_INSET) * cos(a), horizon - (horizon - ARC_PEAK) * sin(a));
}

@fragment
fn fs(@builtin(position) fc: vec4<f32>) -> @location(0) vec4<f32> {
    let ppp = max(u.a.z, 0.0001);
    let size = u.a.xy / ppp;          // target size in points
    let t = u.a.w;
    let coverage = clamp(u.b.x, 0.0, 1.0);
    let darkness = clamp(u.b.y, 0.0, 1.0);
    let night = clamp(u.b.z, 0.0, 1.0);
    let morning = clamp(u.c.x, 0.0, 1.0);
    let evening = clamp(u.c.y, 0.0, 1.0);
    let elevation = u.d.x;
    // Warm, low-angle light through golden hour and early blue hour, following
    // the sun's elevation; morning / evening only pick the hue.
    let twilight = smoothstep(-7.0, -1.0, elevation) * (1.0 - smoothstep(4.0, 14.0, elevation));
    let phase = fract(u.d.y);

    let p = fc.xy / ppp;              // points, origin top-left
    let height = max(size.y, 1.0);

    // ---- the light: sun by day, moon by night ---------------------------------
    // Heavy overcast hides the light almost entirely.
    let overcast = 1.0 - darkness * 0.85 - smoothstep(0.7, 1.0, coverage) * 0.5;
    // Through a veil of cloud the sun / moon is a diffuse bright patch, not a
    // crisp disc: its edge (and the moon's surface) blur as coverage rises.
    // Fog veils them the same way.
    let veil = max(smoothstep(0.3, 0.8, coverage), clamp(u.f.w, 0.0, 1.0) * 0.85);
    // The sun's disc is gone once it has set (its afterglow is in the sky
    // gradient); the moon is up from around sunset, so blue hour has it.
    let sunVis = smoothstep(-1.0, 0.8, elevation) * max(overcast, 0.0);
    let moonVis = (1.0 - smoothstep(-1.5, 2.5, elevation)) * max(overcast, 0.0);
    let sunPos = arcPos(u.d.z, size);
    let moonPos = arcPos(u.d.w, size);
    let lightPos = select(moonPos, sunPos, elevation > -3.0);
    let lowSun = 1.0 - smoothstep(2.0, 22.0, elevation);
    let illum = 0.5 - 0.5 * cos(phase * 6.2831853); // lit fraction of the moon

    // ---- overlay mode: light bleeding over the text ------------------------------
    // A second copy of this shader sits above the card's text and draws only a
    // soft warm-white bloom where the sun is, so text crossing the sun washes
    // out at its edges like halation in a photo. Cloud in front of the sun (the
    // near layer's density right at the sun) holds it back.
    if (u.b.w > 0.5) {
        // Drops on the glass in rain, brighter by day.
        let wet = clamp(u.e.x, 0.0, 1.0) * (0.75 + 0.25 * clamp(u.e.y, 0.0, 1.0));
        let drops = glassDrops(p, size, u.e.w, wet, mix(0.45, 0.85, smoothstep(-6.0, 4.0, elevation)), 1.0 / ppp);
        let radius = mix(24.0, 29.0, lowSun);
        let dist = length(p - sunPos);
        if (sunVis < 0.001 || dist > radius * 4.0) {
            return drops;
        }
        let sunFall = mix(1.0, 0.4, smoothstep(0.2, 1.0, sunPos.y / height));
        let sunQ = (sunPos - vec2(t * NEAR_SPEED, 0.0) + vec2(310.0, 57.0)) * 0.012 * vec2(0.75, 1.0);
        let cover = density(warped(sunQ, t), coverage, 4) * sunFall;
        let clearView = (1.0 - cover * 0.85) * (1.0 - veil * 0.7) * (1.0 - darkness);
        let core = 1.0 - smoothstep(radius * 0.45, radius * 1.15, dist);
        let spill = exp(-max(dist - radius * 0.6, 0.0) / (radius * 0.45));
        let a = clamp(core * 0.42 + spill * 0.22, 0.0, 0.55) * sunVis * clearView;
        let col = mix(vec3(1.0, 0.98, 0.92), vec3(1.0, 0.86, 0.64), lowSun);
        return over(drops, vec4(col * a, a));
    }

    var sky = vec4(0.0);
    // Night sky: comes out as twilight deepens; haze and a bright moon wash
    // out the faint part (clouds simply cover it).
    let starsOut = (1.0 - smoothstep(-10.0, -3.0, elevation)) * (1.0 - veil * 0.85) * (1.0 - darkness * 0.8)
                 * (1.0 - clamp(u.f.w, 0.0, 1.0));
    if (starsOut > 0.001) {
        sky = nightSkyLight(p, size, starsOut, illum, u.e.w, 1.0 / ppp);
    }
    // Sun: a near-white disc that melts into a tight bloom and a wide haze.
    // Its coverage falls steadily from the centre and its colour is at least
    // as light as any sky, so brightness only ever falls away from the middle
    // (no ring, no dark "eclipse" disc) on clear, golden, grey or foggy skies.
    // Through cloud the disc edge blurs into a diffuse patch (`veil`). Near
    // the horizon it grows, turns gold and is squashed a little by refraction.
    if (sunVis > 0.001) {
        let radius = mix(24.0, 29.0, lowSun);
        let rel = (p - sunPos) * vec2(1.0, 1.0 + 0.12 * lowSun);
        let dist = length(rel);
        let edge = max(dist - radius, 0.0);
        let discCol = mix(vec3(1.0, 1.0, 0.97), vec3(1.0, 0.95, 0.82), lowSun);
        // Warmer than white: blended over a blue sky a white glow turns cyan,
        // a pale gold one stays a neutral, sunny white.
        let glowCol = mix(vec3(1.0, 0.91, 0.70), vec3(1.0, 0.76, 0.48), lowSun);
        let edgeSoft = mix(1.5, radius * 0.8, veil);
        let disc = smoothstep(radius + edgeSoft, radius - edgeSoft, dist);
        let bloom = exp(-edge / (radius * 0.35)) * 0.7;
        let halo = exp(-edge / (radius * 1.6)) * 0.24 + exp(-dist / 190.0) * 0.09;
        let a = clamp(disc + (bloom + halo) * (1.0 - disc), 0.0, 1.0);
        // Close in, the glow is the disc's colour; it warms only further out,
        // so no coloured ring shows (through thin cloud especially).
        let col = mix(glowCol, discCol, max(disc, bloom / 0.7));
        sky = vec4(col * a, a) * sunVis;
    }
    // Moon: a sphere lit by the sun from the direction its phase implies, with
    // the Lommel-Seeliger law the real moon follows (why a full moon looks
    // evenly bright, not like a shaded ball). The terminator falls out of that
    // lighting, softly. Soft, low-contrast seas; faint earthshine on the dark
    // side; a cool halo that follows how much is lit. Through cloud it only
    // softens slightly.
    if (moonVis > 0.001) {
        let radius = 23.0;
        let q = (p - moonPos) / radius;
        let r = length(q);
        // One screen pixel of antialiasing (sharp at any render scale).
        let aa = 1.0 / (ppp * radius) + veil * 0.08;
        let inside = smoothstep(1.0 + aa, 1.0 - aa, r);
        // Surface normal facing us. The sun's direction: how far round it is
        // comes from the phase (0 new: behind, 0.5 full: in front); which side
        // from waxing / waning; and the lit side tilts down towards the sun
        // below the horizon, more the lower the moon (as in a real crescent).
        let n = vec3(q.x, q.y, sqrt(max(1.0 - r * r, 0.0)));
        let theta = phase * 6.2831853;
        let st = sin(theta);
        let lowMoon = abs(u.d.w - 0.5) * 2.0;            // 0 at the top, 1 at the ends
        let side = normalize(vec2(1.0, 0.4 * lowMoon * lowMoon));
        let toSun = vec3(side.x * st, side.y * abs(st), -cos(theta));
        let litDir = normalize(vec2(toSun.x, toSun.y) + vec2(1e-4, 0.0));
        let mu0 = dot(n, toSun);
        let mu = max(n.z, 0.05);
        let lommel = 2.0 * max(mu0, 0.0) / (max(mu0, 0.0) + mu);
        let lit = clamp(lommel, 0.0, 1.0) * smoothstep(-0.03, 0.08, mu0);
        // The real near side: maria, crater grain, Tycho's rays (softened
        // through cloud).
        let albedo = mix(moonAlbedo(q), 0.85, veil * 0.7);
        // Neutral silver-grey, as photographed; only near the horizon and in
        // twilight does it warm a little.
        let warmth = clamp(lowMoon * 0.35 + smoothstep(-14.0, -4.0, elevation) * 0.35, 0.0, 1.0);
        let surface = mix(vec3(0.86, 0.86, 0.84), vec3(0.95, 0.88, 0.76), warmth) * albedo;
        let earthshine = vec3(0.16, 0.20, 0.32) * albedo;
        let moonColour = earthshine + (surface - earthshine) * lit;
        // Glow: a soft bloom hugging the lit limb (strongest just outside it on
        // the side facing the sun), plus a faint wide haze from the lit part.
        let outside = max(r - 1.0, 0.0) * radius;
        let facing = max(dot(q / max(r, 1e-4), litDir), 0.0);
        let limbGlow = exp(-outside / 5.0) * pow(facing, 1.5) * (0.35 + 0.25 * (1.0 - illum)) * (1.0 - inside)
                     * smoothstep(0.0, 0.06, illum);   // nothing lit at new moon, no glow
        let haloCentre = litDir * (1.0 - illum) * 0.6;
        let dh = length(q - haloCentre) * radius;
        let glow = limbGlow
                 + exp(-dh / (14.0 + 16.0 * illum)) * 0.22 * (0.2 + 0.8 * illum)
                 + exp(-dh / 110.0) * 0.08 * illum;
        let glowCol = mix(vec3(0.85, 0.88, 1.0), vec3(1.0, 0.92, 0.80), warmth * 0.7);
        // The unlit side is only the faintest earthshine, and fades out
        // completely as twilight brightens the sky. Stars stop behind the disc.
        let darkSide = 0.07 * (1.0 - smoothstep(-14.0, -4.0, elevation));
        let discA = inside * 0.97 * mix(darkSide, 1.0, lit);
        sky = sky * (1.0 - inside * moonVis * mix(darkSide * 6.0, 1.0, lit));
        let rgb = moonColour * discA + glowCol * glow * (1.0 - discA);
        let a = clamp(discA + glow * (1.0 - discA), 0.0, 1.0) * moonVis;
        sky = over(vec4(rgb * moonVis, a), sky);
    }
    let precip = precipitation(p, ppp, night);
    // Lens flare: daytime sun only, fading as cloud covers the sky.
    let flareStrength = sunVis * (1.0 - smoothstep(0.15, 0.75, coverage)) * (1.0 - darkness)
                      * (1.0 - smoothstep(-1.0, 2.0, -elevation));
    var flare = vec4(0.0);
    if (flareStrength > 0.01) {
        flare = lensFlare(p, size, sunPos, flareStrength);
    }
    let fogLayer = fogVeil(p, height, t, clamp(u.f.w, 0.0, 1.0), elevation, twilight, illum);
    if (coverage <= 0.001) {
        return over(precip, over(fogLayer, over(flare, sky)));
    }

    // ---- cloud colours ----------------------------------------------------------
    let warm = mix(vec3(1.0, 0.80, 0.64), vec3(1.0, 0.56, 0.32), evening / max(morning + evening, 0.001));
    var sunCol = mix(mix(vec3(1.0, 0.98, 0.94), vec3(0.74, 0.80, 0.94), night), vec3(0.76, 0.79, 0.84), darkness * 0.6);
    sunCol = mix(sunCol, warm, twilight * 0.85 * (1.0 - darkness * 0.5));
    // Clouds at night are lit by the moon: dim on a moonless night.
    sunCol *= mix(1.0, 0.55 + 0.45 * illum, night);
    var shadowCol = mix(vec3(0.70, 0.75, 0.84), vec3(0.24, 0.28, 0.38) * (0.7 + 0.3 * illum), night);
    shadowCol = mix(shadowCol, mix(vec3(0.30, 0.33, 0.38), vec3(0.14, 0.16, 0.21), night), darkness);
    shadowCol = mix(shadowCol, shadowCol * vec3(0.94, 0.84, 0.94), twilight * 0.7);
    let flash = clamp(u.c.z, 0.0, 1.0) * clamp(u.c.w, 0.0, 1.0);
    let flashCol = vec3(0.86, 0.90, 1.0);
    let lightVis = max(sunVis, moonVis * (0.4 + 0.6 * illum));

    // Clouds gather near the top of the card and thin out lower down.
    let fall = mix(1.0, 0.4, smoothstep(0.2, 1.0, p.y / height));

    // ---- far layer: smaller, softer, flat-lit (cheap) ----------------------------
    let farScale = 0.010;
    let farQ = (p - vec2(t * FAR_SPEED, 0.0)) * farScale * vec2(0.75, 1.0);
    let farD = density(warped(farQ, t * 0.7), coverage * 0.85, 4) * fall;
    // Cloud right in front of the sun glows with the light coming through it
    // (and thin cloud lets the disc show), instead of darkening it to a ring.
    let sunHalo = exp(-length(p - sunPos) / 34.0) * sunVis * (1.0 - darkness * 0.6);
    let farRgb = mix(mix(shadowCol, sunCol, 0.65), min(sunCol * 1.2, vec3(1.0)), sunHalo) + flashCol * flash * 0.25;
    let farA = smoothstep(0.0, 0.9, farD) * 0.5 * (1.0 - 0.6 * sunHalo);

    // ---- near layer: soft heaps lit towards the sun / moon ----------------------
    let nearScale = 0.012;
    let nearQ = (p - vec2(t * NEAR_SPEED, 0.0) + vec2(310.0, 57.0)) * nearScale * vec2(0.75, 1.0);
    let qw = warped(nearQ, t);
    let d = density(qw, coverage, 5) * fall;

    var near = vec4(0.0);
    if (d > 0.002) {
        let toLightP = lightPos - p;
        let lightDist = length(toLightP);
        let dir = toLightP / max(lightDist, 0.001);
        // Near the light the direction to it swings round quickly, which made
        // the march samples (and so the shading) jump in wedges around it;
        // shrinking the march to nothing there keeps the shading smooth.
        let reach = smoothstep(0.0, 80.0, lightDist);
        let stepQ = dir * nearScale * vec2(0.75, 1.0) * reach;
        var blocking = 0.0;
        blocking += density(qw + stepQ * 12.0, coverage, 3);
        blocking += density(qw + stepQ * 26.0, coverage, 3);
        blocking += density(qw + stepQ * 46.0, coverage, 3) * 0.7;
        let k = mix(1.0, 2.0, darkness);
        // Beer's law for the direct light, plus a softer term standing in for
        // light scattered many times inside the cloud: soft, not contrasty.
        let lit = exp(-blocking * k) * 0.55 + exp(-blocking * k * 0.25) * 0.45;
        var rgb = mix(shadowCol, sunCol, lit);
        // Forward scattering: thin cloud near the light glows softly.
        let nearLight = exp(-lightDist / 90.0) * lightVis * (1.0 - darkness * 0.7);
        rgb += sunCol * nearLight * (1.0 - d) * 0.45;
        rgb += flashCol * flash * (0.10 + 0.40 * d) * (0.6 + 0.4 * (1.0 - lit));
        rgb = mix(rgb, min(sunCol * 1.2, vec3(1.0)), sunHalo * (1.0 - 0.5 * d));
        let a = smoothstep(0.0, 0.75, d) * mix(0.93, 0.97, max(darkness, night)) * (1.0 - 0.5 * sunHalo * (1.0 - d));
        near = vec4(min(rgb, vec3(1.0)) * a, a);
    }

    // Light behind, far clouds over it, near clouds on top.
    // The bolt hangs between the far clouds and the near ones, which can hide it.
    var bolt = vec4(0.0);
    if (flash > 0.01) {
        bolt = lightningBolt(p, size, u.f.y, flash, 1.0 / ppp);
    }
    return over(precip, over(fogLayer, over(flare, over(near, over(bolt, over(vec4(farRgb * farA, farA), sky))))));
}
