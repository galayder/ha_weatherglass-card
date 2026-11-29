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
    // w: overlay mode (1): draw only the sun's light bleeding over the text
    //    (water on the glass is glass.wgsl's)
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
    // x: rain's slant: sideways per point fallen (wind speed / fall speed)
    // y: lightning strike number (a new bolt shape and place for each strike)
    // z: night sky base angle (radians; the dome turns with the moon from there)
    // w: fog 0..1
    f: vec4<f32>,
    // x: snow's slant (wind speed / its much slower fall); y: gustiness 0..1
    // z: rain travel (s of fall along its path), w: snow drift (s sideways)
    g: vec4<f32>,
    // x: high / mid cloud not hidden by low cloud 0..1 (-1 unknown),
    // y: how strongly the sky is clearing soon 0..1
    h: vec4<f32>,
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
    var n = base - (detail - 0.5) * 0.06;
    // Towards overcast the clouds merge into an even deck (stratus): the
    // texture keeps only a soft, low-contrast variation around a full sheet.
    let deck = smoothstep(0.72, 0.95, coverage);
    n = mix(n, 0.66 + (n - 0.5) * 0.35, deck);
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
// Both fall in layers for depth (`depth` 0 far .. 1 near): far layers are
// small, faint, dense and slow on screen; near ones large, fast and out of
// focus. Each layer is a grid of cells sliding along the fall direction; a
// hash decides whether a cell holds a drop / flake, where, and its size.

/// Rain: each drop seen as a motion-blurred streak, tapered at both ends,
/// thin and faint far away, wider, softer and fainter close up.
fn rainLayer(p: vec2<f32>, time: f32, depth: f32, density: f32, slant: f32, seed: i32, px: f32) -> f32 {
    let dir = normalize(vec2(slant, 1.0));
    let q = vec2(p.x * dir.y - p.y * dir.x, p.x * dir.x + p.y * dir.y);
    let cellW = 5.0 + 9.0 * depth;
    // Falling at a fixed vertical speed, a drop blown sideways covers more
    // ground along its slanted path (integrated into `time` by clouds.luau),
    // and its streak is longer. The grid itself never depends on the slant:
    // `y` grows without bound, so anything time-varying in the cell size
    // would add a drift that grows every second.
    let along = sqrt(1.0 + slant * slant);
    let cellH = 50.0 + 110.0 * depth;
    let speed = 360.0 + 640.0 * depth;
    // `time` here is the integrated travel along the path (u.g.z).
    let y = q.y - time * speed;
    let cx = i32(floor(q.x / cellW));
    var a = 0.0;
    for (var k = 0; k < 2; k++) {
        let cell = vec2<i32>(cx, i32(floor(y / cellH)) - k);
        let key = cell + vec2(seed * 7919, seed * 104729);
        if (hash(key) > density) {
            continue;
        }
        let size = hash(key + vec2(11, 4));                  // drops differ in size
        let len = (10.0 + 30.0 * depth) * (0.6 + 0.8 * size) * along;
        let halfW = (0.25 + 0.7 * depth) * (0.7 + 0.6 * size);
        let blur = px + halfW * 1.4 * depth * depth;         // near drops out of focus
        let ox = (0.15 + 0.7 * hash(key + vec2(13, 7))) * cellW;
        let oy = hash(key + vec2(5, 29)) * cellH;
        let local = vec2(q.x - (f32(cell.x) * cellW + ox), y - (f32(cell.y) * cellH + oy));
        let across = 1.0 - smoothstep(halfW - blur * 0.5, halfW + blur, abs(local.x));
        // Brightest just behind the head, fading towards the tail.
        let t = clamp(-local.y / len, 0.0, 1.0);
        let lengthwise = smoothstep(0.0, 0.08, t) * (1.0 - smoothstep(0.35, 1.0, t)) * step(local.y, 1.0);
        a = max(a, across * lengthwise * (0.45 + 0.55 * hash(key + vec2(3, 3))));
    }
    return a;
}

/// Sheets of heavier and lighter rain drifting through (0.5 .. 1.2).
fn rainSheets(p: vec2<f32>, time: f32, slant: f32) -> f32 {
    let q = vec2(p.x - p.y * slant, p.y);
    return 0.5 + 0.7 * smoothstep(0.25, 0.75, fbm(vec2(q.x * 0.006 - time * 0.08, q.y * 0.002 - time * 0.5), 3));
}

/// Snow: irregular flakes tumbling down, each drifting on its own eddy;
/// far ones small and sharp, near ones large, soft and translucent.
fn snowLayer(p: vec2<f32>, time: f32, depth: f32, density: f32, _slant: f32, seed: i32, px: f32) -> f32 {
    let cellSize = 16.0 + 30.0 * depth;
    let speed = 12.0 + 38.0 * depth;
    // Sideways drift integrated over time (u.g.w), so gusts bend it smoothly.
    let q = vec2(p.x - u.g.w * speed, p.y - time * speed);
    let base = vec2<i32>(floor(q / cellSize));
    var a = 0.0;
    for (var j = -1; j <= 0; j++) {
        for (var i = -1; i <= 1; i++) {
            let cell = base + vec2(i, j);
            let key = cell + vec2(seed * 7919, seed * 104729);
            if (hash(key) > density) {
                continue;
            }
            let h = hash(key + vec2(17, 3));
            // Its own eddy: smooth noise rather than a regular sway.
            let eddy = vec2(noise(vec2(time * (0.3 + 0.4 * h), h * 31.0)) - 0.5,
                            noise(vec2(time * (0.25 + 0.3 * h), h * 57.0 + 5.0)) - 0.5) * (5.0 + 12.0 * depth)
                     * (1.0 + 1.5 * clamp(u.g.y, 0.0, 1.0));
            let centre = (vec2<f32>(cell) + vec2(0.15 + 0.7 * hash(key + vec2(2, 9)), 0.15 + 0.7 * hash(key + vec2(8, 1)))) * cellSize + eddy;
            let radius = (0.6 + 2.4 * depth) * (0.5 + 1.0 * pow(hash(key + vec2(4, 4)), 1.5));
            // Tumbling: a flake seen turning is a disc that flattens and
            // widens as it turns, with a faintly six-fold, ragged edge.
            let spin = time * (0.8 + 1.6 * h) * select(-1.0, 1.0, h > 0.5) + h * 6.28;
            let flat = 0.55 + 0.45 * abs(cos(spin * 0.7));
            let ca = cos(spin);
            let sa = sin(spin);
            // Fast flakes (driven by the wind) blur along their path.
            var rel0 = q - centre;
            let vel = vec2(u.g.x, 1.0) * speed;
            let vlen = length(vel);
            let vd = vel / vlen;
            let smear = 1.0 + max(vlen - 60.0, 0.0) * 0.01;
            let along = dot(rel0, vd);
            rel0 = rel0 - vd * along * (1.0 - 1.0 / smear);
            let rel = vec2(rel0.x * ca - rel0.y * sa, (rel0.x * sa + rel0.y * ca) / flat);
            let ang = atan2(rel.y, rel.x);
            let rr = radius * (1.0 + 0.07 * sin(6.0 * ang + h * 9.0) + 0.05 * sin(2.0 * ang + h * 4.0));
            let blur = px + radius * 0.9 * depth * depth;
            let d = length(rel);
            let flake = 1.0 - smoothstep(max(rr - blur, 0.0), rr + blur, d);
            a = max(a, flake * mix(0.95, 0.45, depth * depth));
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
    let gust = slant;
    if (rain > 0.001) {
        let density = 0.30 + 0.45 * pour;
        let sheets = rainSheets(p, time, gust);
        var a = 0.0;
        let travel = u.g.z;
        a = max(a, rainLayer(p, travel, 0.0, min(density * 1.3, 0.95), gust, 1, px) * 0.16);
        a = max(a, rainLayer(p, travel, 0.35, density, gust, 2, px) * 0.26);
        a = max(a, rainLayer(p, travel, 0.7, density * 0.8, gust, 3, px) * 0.34);
        a = max(a, rainLayer(p, travel, 1.0, density * 0.45, gust, 7, px) * (0.24 + 0.1 * pour));
        // A faint veil of distant rain, heavier in a downpour.
        let veil = 0.04 + 0.08 * pour;
        a = clamp(a * sheets + veil * sheets, 0.0, 1.0) * rain;
        let col = mix(vec3(0.86, 0.91, 1.0), vec3(0.62, 0.68, 0.80), night);
        acc = vec4(col * a, a);
    }
    if (snow > 0.001) {
        let drift = u.g.x;
        var a = 0.0;
        a = max(a, snowLayer(p, time, 0.0, 0.6, drift, 4, px) * 0.5);
        a = max(a, snowLayer(p, time, 0.35, 0.5, drift, 5, px) * 0.7);
        a = max(a, snowLayer(p, time, 0.7, 0.4, drift, 6, px) * 0.85);
        a = max(a, snowLayer(p, time, 1.0, 0.18, drift, 8, px) * 0.7);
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

// ---- night sky: stars, constellations, the Milky Way, shooting stars ----------------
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

// ---- constellations ------------------------------------------------------------------
// Eight real constellations, their stars where they really are relative to
// each other, spaced round the sky dome so that as it turns one after another
// drifts through the card: their stars brighter than the field around them,
// with no lines drawn between them. Which of them is in
// view depends on where the dome happens to start; they are not placed for
// the date or the place.
// >>> constellations: generated by tools/constellations.mjs
const CON_COUNT: i32 = 8;
const CON_STARS: i32 = 9;
// Per star: x to the right, y up (points from the constellation's middle),
// brightness 0..1 (0: no star), 1 for a warm (orange) star.
const CON_STAR: array<vec4<f32>, 72> = array<vec4<f32>, 72>(
    // Ursa Major (the Plough)
    vec4(59.6, 32.3, 0.73, 0.0),
    vec4(60.9, 4.4, 0.64, 0.0),
    vec4(22.7, -9.6, 0.64, 0.0),
    vec4(6.8, 7.8, 0.49, 0.0),
    vec4(-21.6, 2.2, 0.73, 0.0),
    vec4(-43.6, -3.1, 0.67, 0.0),
    vec4(-60.9, -32.3, 0.72, 0.0),
    vec4(0.0, 0.0, 0.0, 0.0),
    vec4(0.0, 0.0, 0.0, 0.0),
    // Orion
    vec4(-26.4, 37.9, 0.94, 1.0),
    vec4(26.4, -43.3, 1.00, 0.0),
    vec4(12.6, 32.3, 0.76, 0.0),
    vec4(-16.8, -51.0, 0.68, 0.0),
    vec4(-7.7, -10.8, 0.73, 0.0),
    vec4(-1.8, -6.9, 0.75, 0.0),
    vec4(3.7, -2.2, 0.67, 0.0),
    vec4(-0.4, 51.0, 0.48, 0.0),
    vec4(0.0, 0.0, 0.0, 0.0),
    // Cassiopeia
    vec4(34.1, -5.0, 0.65, 0.0),
    vec4(13.8, -18.5, 0.67, 1.0),
    vec4(3.3, 3.2, 0.67, 0.0),
    vec4(-15.6, 0.7, 0.59, 0.0),
    vec4(-34.1, 18.5, 0.48, 0.0),
    vec4(0.0, 0.0, 0.0, 0.0),
    vec4(0.0, 0.0, 0.0, 0.0),
    vec4(0.0, 0.0, 0.0, 0.0),
    vec4(0.0, 0.0, 0.0, 0.0),
    // Cygnus
    vec4(-34.4, 45.0, 0.81, 0.0),
    vec4(-14.3, 18.9, 0.67, 0.0),
    vec4(-39.4, -13.8, 0.62, 0.0),
    vec4(24.5, 44.3, 0.56, 0.0),
    vec4(39.4, -45.0, 0.52, 1.0),
    vec4(0.0, 0.0, 0.0, 0.0),
    vec4(0.0, 0.0, 0.0, 0.0),
    vec4(0.0, 0.0, 0.0, 0.0),
    vec4(0.0, 0.0, 0.0, 0.0),
    // Leo
    vec4(48.1, -36.5, 0.80, 0.0),
    vec4(49.3, -11.6, 0.46, 0.0),
    vec4(33.8, 4.4, 0.70, 1.0),
    vec4(37.8, 23.0, 0.48, 0.0),
    vec4(67.3, 36.5, 0.40, 0.0),
    vec4(75.7, 24.9, 0.54, 0.0),
    vec4(-32.9, -18.5, 0.49, 0.0),
    vec4(-32.7, 8.0, 0.60, 0.0),
    vec4(-75.7, -23.0, 0.68, 0.0),
    // Scorpius
    vec4(47.3, 60.3, 0.60, 0.0),
    vec4(53.0, 45.7, 0.65, 0.0),
    vec4(54.6, 27.5, 0.56, 0.0),
    vec4(20.7, 25.9, 0.86, 1.0),
    vec4(13.5, 16.6, 0.57, 0.0),
    vec4(-2.3, -15.0, 0.65, 0.0),
    vec4(-4.2, -34.6, 0.54, 0.0),
    vec4(-54.6, -60.3, 0.72, 0.0),
    vec4(-50.5, -29.6, 0.76, 0.0),
    // Lyra
    vec4(11.5, 13.5, 1.00, 0.0),
    vec4(3.8, 18.1, 0.30, 0.0),
    vec4(3.3, 7.4, 0.33, 0.0),
    vec4(-6.9, 3.7, 0.33, 0.0),
    vec4(-11.5, -18.1, 0.51, 0.0),
    vec4(-2.3, -14.7, 0.46, 0.0),
    vec4(0.0, 0.0, 0.0, 0.0),
    vec4(0.0, 0.0, 0.0, 0.0),
    vec4(0.0, 0.0, 0.0, 0.0),
    // Gemini
    vec4(-41.0, 40.3, 0.76, 0.0),
    vec4(-53.6, 20.2, 0.84, 1.0),
    vec4(26.5, -40.3, 0.72, 0.0),
    vec4(19.2, 5.1, 0.54, 0.0),
    vec4(44.0, -8.5, 0.56, 0.0),
    vec4(-23.7, -11.3, 0.46, 0.0),
    vec4(53.6, -8.5, 0.49, 0.0),
    vec4(0.0, 0.0, 0.0, 0.0),
    vec4(0.0, 0.0, 0.0, 0.0),
);
// <<< constellations: generated
/// Light from the constellation nearest `sp` (dome coordinates).
fn constellations(sp: vec2<f32>, pole: vec2<f32>, size: vec2<f32>, time: f32, px: f32) -> vec3<f32> {
    let rel = sp - pole;
    // The dome is divided into equal sectors round the pole, one each.
    let sector = 6.2831853 / f32(CON_COUNT);
    let slot = i32(round(atan2(rel.y, rel.x) / sector));
    let index = ((slot % CON_COUNT) + CON_COUNT) % CON_COUNT;
    let phi = f32(slot) * sector;
    let outward = vec2(cos(phi), sin(phi));
    // Each sits at its own height in the card's upper half; small cards get
    // smaller constellations.
    let scale = clamp(size.y / 262.0, 0.55, 1.0);
    let height = 0.3 + 0.28 * hash(vec2<i32>(index, 77));
    let centre = pole + outward * size.y * (1.4 + height);
    // Its own frame: x to the right, y up, as it is seen when under the pole.
    let d = sp - centre;
    let local = vec2(dot(d, vec2(outward.y, -outward.x)), -dot(d, outward)) / scale;
    if (dot(local, local) > 120.0 * 120.0) {
        return vec3(0.0);
    }
    let lpx = px / scale;
    var light = vec3(0.0);
    for (var j = 0; j < CON_STARS; j++) {
        let s = CON_STAR[index * CON_STARS + j];
        if (s.z <= 0.0) {
            continue;
        }
        let r = local - s.xy;
        let dist = length(r);
        if (dist > 14.0) {
            continue;
        }
        let sigma = max(0.45 + 0.6 * s.z, lpx * 0.6);
        var b = exp(-dist * dist / (2.0 * sigma * sigma)) * (0.6 + 0.6 * s.z);
        b += s.z * (exp(-dist / 2.6) * 0.34
            + (exp(-abs(r.y) / 0.45) * exp(-abs(r.x) / 4.5) + exp(-abs(r.x) / 0.45) * exp(-abs(r.y) / 4.5)) * 0.16);
        let twinkle = 0.86 + 0.14 * sin(time * (1.3 + 0.37 * f32(j)) + f32(index * 9 + j) * 2.1);
        light += mix(vec3(0.86, 0.91, 1.0), vec3(1.0, 0.8, 0.62), s.w) * b * twinkle;
    }
    return light;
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
    light += constellations(sp, pole, size, time, px) * (1.0 - moonWash * 0.35);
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

// The scene's colours are pushed a little past natural, so the weather
// reads at a glance. This is done in OKLCH (the OKLab space as lightness,
// chroma and hue), where the three are independent to the eye: chroma is
// raised without the hue drifting or the colour getting lighter or darker,
// and the touch of extra contrast is applied to lightness alone. The sky
// gradients behind get the same in tools/generate.mjs.
const CHROMA: f32 = 1.25;
const CONTRAST: f32 = 0.18;

fn toLinear(c: vec3<f32>) -> vec3<f32> {
    return mix(c / 12.92, pow((c + vec3(0.055)) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}

fn toSrgb(c: vec3<f32>) -> vec3<f32> {
    let x = max(c, vec3(0.0));
    return mix(x * 12.92, 1.055 * pow(x, vec3(1.0 / 2.4)) - vec3(0.055), step(vec3(0.0031308), x));
}

/// sRGB (0..1) to OKLab: x lightness, y green-red, z blue-yellow.
fn toOklab(srgb: vec3<f32>) -> vec3<f32> {
    let c = toLinear(srgb);
    let lms = pow(max(vec3(
        0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b,
        0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b,
        0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b), vec3(0.0)), vec3(1.0 / 3.0));
    return vec3(
        0.2104542553 * lms.x + 0.7936177850 * lms.y - 0.0040720468 * lms.z,
        1.9779984951 * lms.x - 2.4285922050 * lms.y + 0.4505937099 * lms.z,
        0.0259040371 * lms.x + 0.7827717662 * lms.y - 0.8086757660 * lms.z);
}

fn fromOklab(lab: vec3<f32>) -> vec3<f32> {
    let l = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
    let m = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
    let s = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
    let lms = vec3(l * l * l, m * m * m, s * s * s);
    return toSrgb(vec3(
        4.0767416621 * lms.x - 3.3077115913 * lms.y + 0.2309699292 * lms.z,
        -1.2684380046 * lms.x + 2.6097574011 * lms.y - 0.3413193965 * lms.z,
        -0.0041960863 * lms.x - 0.7034186147 * lms.y + 1.7076147010 * lms.z));
}

/// `c` (premultiplied) with its colour made more vivid.
fn vivid(c: vec4<f32>) -> vec4<f32> {
    if (c.a <= 0.001) {
        return c;
    }
    var lab = toOklab(clamp(c.rgb / c.a, vec3(0.0), vec3(1.0)));
    lab = vec3(mix(lab.x, lab.x * lab.x * (3.0 - 2.0 * lab.x), CONTRAST), lab.yz * CHROMA);
    return vec4(clamp(fromOklab(lab), vec3(0.0), vec3(1.0)) * c.a, c.a);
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
    // The moon shows only while it is up: its place on the arc runs from 0
    // (rising) to 1 (setting) and beyond either end it is below the horizon,
    // which on the card is a line across its middle, not its bottom edge. It
    // fades in as it rises and out as it sets.
    let moonUp = smoothstep(-0.05, 0.03, u.d.w) * (1.0 - smoothstep(0.97, 1.05, u.d.w));
    let moonVis = (1.0 - smoothstep(-1.5, 2.5, elevation)) * max(overcast, 0.0) * moonUp;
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
        let radius = mix(24.0, 29.0, lowSun);
        let dist = length(p - sunPos);
        if (sunVis < 0.001 || dist > radius * 4.0) {
            return vec4(0.0);
        }
        let sunFall = mix(1.0, 0.4, smoothstep(0.2, 1.0, sunPos.y / height));
        let sunQ = (sunPos - vec2(t * NEAR_SPEED, 0.0) + vec2(310.0, 57.0)) * 0.012 * vec2(0.75, 1.0);
        let cover = density(warped(sunQ, t), coverage, 4) * sunFall;
        let clearView = (1.0 - cover * 0.85) * (1.0 - veil * 0.7) * (1.0 - darkness);
        let core = 1.0 - smoothstep(radius * 0.45, radius * 1.15, dist);
        let spill = exp(-max(dist - radius * 0.6, 0.0) / (radius * 0.45));
        let a = clamp(core * 0.42 + spill * 0.22, 0.0, 0.55) * sunVis * clearView;
        let col = mix(vec3(1.0, 0.98, 0.92), vec3(1.0, 0.86, 0.64), lowSun);
        return vec4(col * a, a);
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
        return vivid(over(precip, over(fogLayer, over(flare, sky))));
    }

    // ---- cloud colours ----------------------------------------------------------
    let warm = mix(vec3(1.0, 0.80, 0.64), vec3(1.0, 0.56, 0.32), evening / max(morning + evening, 0.001));
    var sunCol = mix(mix(vec3(1.0, 0.98, 0.94), vec3(0.74, 0.80, 0.94), night), vec3(0.76, 0.79, 0.84), darkness * 0.6);
    // How much warm low sunlight reaches the clouds at sunset:
    // - through gaps in broken cloud (a partly cloudy sunset glows);
    // - on high / mid cloud, which stays lit from below while low cloud and
    //   the ground are already in shade (an overcast of high cloud glows);
    // - under the deck, when a gap near the horizon lets the low sun in —
    //   likely when the sky is about to clear.
    // A low, unbroken deck with nothing clearing stays grey.
    let holes = 1.0 - smoothstep(0.5, 0.88, coverage);
    let upper = max(u.h.x, 0.0) * 0.95;
    let under = clamp(u.h.y, 0.0, 1.0) * 0.9;
    let gaps = max(holes, max(upper, under));
    sunCol = mix(sunCol, warm, twilight * 0.85 * (1.0 - darkness * 0.5) * gaps);
    // Under an overcast at dusk the deck is lit only by the fading, bluish
    // skylight: cool blue-grey.
    let duskOvercast = twilight * (1.0 - gaps);
    // A deck lit from below: when high cloud is showing or a gap near the
    // horizon lets the low sun under the clouds, their undersides catch warm
    // light directly (not through the cloud), strongest towards the sun.
    let underlight = twilight * max(upper, under) * (1.0 - darkness * 0.6);
    let towardSun = 0.45 + 0.55 * exp(-length(p - sunPos) / (size.x * 0.7));
    let glowCol = mix(warm, vec3(1.0, 0.55, 0.45), smoothstep(1.0, -4.0, elevation) * 0.6);
    let underGlow = underlight * towardSun;
    sunCol = mix(sunCol, vec3(0.62, 0.68, 0.80), duskOvercast * 0.8);
    // Clouds at night are lit by the moon: dim on a moonless night.
    sunCol *= mix(1.0, 0.55 + 0.45 * illum, night);
    var shadowCol = mix(vec3(0.70, 0.75, 0.84), vec3(0.24, 0.28, 0.38) * (0.7 + 0.3 * illum), night);
    shadowCol = mix(shadowCol, mix(vec3(0.30, 0.33, 0.38), vec3(0.14, 0.16, 0.21), night), darkness);
    shadowCol = mix(shadowCol, shadowCol * vec3(0.94, 0.84, 0.94), twilight * 0.7 * gaps);
    shadowCol = mix(shadowCol, vec3(0.30, 0.34, 0.44), duskOvercast * 0.7);
    let flash = clamp(u.c.z, 0.0, 1.0) * clamp(u.c.w, 0.0, 1.0);
    let flashCol = vec3(0.86, 0.90, 1.0);
    let lightVis = max(sunVis, moonVis * (0.4 + 0.6 * illum));

    // Clouds gather near the top of the card and thin out lower down.
    let fall = mix(1.0, 0.4, smoothstep(0.2, 1.0, p.y / height));

    // ---- far layer: smaller, softer, flat-lit (cheap) ----------------------------
    let farScale = 0.010;
    // An overcast deck is layered: its texture stretches out sideways.
    let layered = mix(vec2(0.75, 1.0), vec2(0.45, 1.5), smoothstep(0.72, 0.95, coverage));
    let farQ = (p - vec2(t * FAR_SPEED, 0.0)) * farScale * layered;
    let farD = density(warped(farQ, t * 0.7), coverage * 0.85, 4) * fall;
    // Cloud right in front of the sun glows with the light coming through it
    // (and thin cloud lets the disc show), instead of darkening it to a ring.
    let sunHalo = exp(-length(p - sunPos) / 34.0) * sunVis * (1.0 - darkness * 0.6);
    var farRgb = mix(mix(shadowCol, sunCol, 0.65), min(sunCol * 1.2, vec3(1.0)), sunHalo) + flashCol * flash * 0.25;
    farRgb = mix(farRgb, glowCol * 0.9, underGlow * 0.6);
    let farA = smoothstep(0.0, 0.9, farD) * 0.5 * (1.0 - 0.6 * sunHalo);

    // ---- near layer: soft heaps lit towards the sun / moon ----------------------
    let nearScale = 0.012;
    let nearQ = (p - vec2(t * NEAR_SPEED, 0.0) + vec2(310.0, 57.0)) * nearScale * layered;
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
        let stepQ = dir * nearScale * layered * reach;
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
        rgb = mix(rgb, glowCol * (0.75 + 0.25 * (1.0 - d)), underGlow * 0.7);
        near = vec4(min(rgb, vec3(1.0)) * a, a);
    }

    // Light behind, far clouds over it, near clouds on top.
    // The bolt hangs between the far clouds and the near ones, which can hide it.
    var bolt = vec4(0.0);
    if (flash > 0.01) {
        bolt = lightningBolt(p, size, u.f.y, flash, 1.0 / ppp);
    }
    return vivid(over(precip, over(fogLayer, over(flare, over(near, over(bolt, over(vec4(farRgb * farA, farA), sky)))))));
}
