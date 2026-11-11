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
    // w: unused
    b: vec4<f32>,
    // x: morning 0..1, y: evening 0..1 (hue of the low-angle light)
    // z: lightning (how stormy the condition is), w: flash (animated strikes)
    c: vec4<f32>,
    // x: sun elevation in degrees, y: moon phase 0..1 (0 new, 0.5 full)
    // z: sun path, w: moon path (0 rise .. 0.5 top .. 1 set, see arcPos)
    d: vec4<f32>,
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
    let sunVis = smoothstep(-4.0, 1.0, elevation) * max(overcast, 0.0);
    let moonVis = (1.0 - smoothstep(-8.0, -2.0, elevation)) * max(overcast, 0.0);
    let sunPos = arcPos(u.d.z, size);
    let moonPos = arcPos(u.d.w, size);
    let lightPos = select(moonPos, sunPos, elevation > -3.0);
    let lowSun = 1.0 - smoothstep(2.0, 22.0, elevation);
    let illum = 0.5 - 0.5 * cos(phase * 6.2831853); // lit fraction of the moon

    var sky = vec4(0.0);
    // Sun: soft disc and a two-scale glow, warmer and larger near the horizon.
    if (sunVis > 0.001) {
        let dist = length(p - sunPos);
        let radius = mix(17.0, 21.0, lowSun);
        let sunColour = mix(vec3(1.0, 0.99, 0.93), vec3(1.0, 0.66, 0.40), lowSun);
        let disc = smoothstep(radius + 1.5, radius - 1.5, dist);
        let glow = exp(-dist / 34.0) * 0.75 + exp(-dist / 120.0) * 0.35;
        let a = clamp(disc + glow, 0.0, 1.0) * sunVis;
        sky = vec4(sunColour * a, a);
    }
    // Moon: disc with the lit part from the phase, faint earthshine on the dark
    // side, and a glow that follows how much is lit.
    if (moonVis > 0.001) {
        let radius = 17.0;
        let q = (p - moonPos) / radius;
        let r = length(q);
        let aa = 1.5 / radius;
        let inside = smoothstep(1.0 + aa, 1.0 - aa, r);
        let xe = sqrt(max(1.0 - q.y * q.y, 0.0));
        let c = cos(phase * 6.2831853);
        let lit = select(
            smoothstep(-xe * c + aa, -xe * c - aa, q.x),   // waning: lit on the left
            smoothstep(xe * c - aa, xe * c + aa, q.x),     // waxing: lit on the right
            phase < 0.5,
        );
        let moonColour = mix(vec3(0.20, 0.23, 0.30), vec3(0.96, 0.95, 0.89), lit);
        let glow = exp(-r * radius / 52.0) * 0.32 * (0.25 + 0.75 * illum);
        let discA = inside * 0.92;
        let rgb = moonColour * discA + vec3(0.78, 0.84, 1.0) * glow * (1.0 - discA);
        let a = clamp(discA + glow * (1.0 - discA), 0.0, 1.0) * moonVis;
        sky = over(vec4(rgb * moonVis, a), sky);
    }
    if (coverage <= 0.001) {
        return sky;
    }

    // ---- cloud colours ----------------------------------------------------------
    let warm = mix(vec3(1.0, 0.80, 0.64), vec3(1.0, 0.63, 0.43), evening / max(morning + evening, 0.001));
    var sunCol = mix(mix(vec3(1.0, 0.98, 0.94), vec3(0.74, 0.80, 0.94), night), vec3(0.76, 0.79, 0.84), darkness * 0.6);
    sunCol = mix(sunCol, warm, twilight * 0.85 * (1.0 - darkness * 0.5));
    sunCol *= mix(1.0, 0.75 + 0.25 * illum, night);
    var shadowCol = mix(vec3(0.70, 0.75, 0.84), vec3(0.24, 0.28, 0.38), night);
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
    let farRgb = mix(shadowCol, sunCol, 0.65) + flashCol * flash * 0.25;
    let farA = smoothstep(0.0, 0.9, farD) * 0.5;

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
        let stepQ = dir * nearScale * vec2(0.75, 1.0);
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
        let a = smoothstep(0.0, 0.75, d) * mix(0.93, 0.97, max(darkness, night));
        near = vec4(min(rgb, vec3(1.0)) * a, a);
    }

    // Light behind, far clouds over it, near clouds on top.
    return over(near, over(vec4(farRgb * farA, farA), sky));
}
