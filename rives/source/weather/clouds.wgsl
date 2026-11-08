// Procedural sky clouds for the weather card background.
//
// Two layers of fractal value noise drift left to right forever (a far layer
// slower than a near one, for depth). The script (clouds.luau) hands over the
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

// Fractal noise, stretched horizontally so clouds read as banks, not blobs.
fn fbm(p: vec2<f32>) -> f32 {
    var sum = 0.0;
    var amp = 0.5;
    var q = p;
    for (var k = 0; k < 5; k++) {
        sum += amp * noise(q);
        q = q * 2.03 + vec2(17.1, 9.2);
        amp *= 0.5;
    }
    return sum;
}

// Cloud density 0..1 for one layer at `p` (points), given coverage.
// `evolve` advances the shapes: the noise field is warped by a second, slowly
// changing field, so clouds swell, merge and tear apart as they drift instead
// of sliding past as rigid shapes. It runs on the wind-scaled drift, so a
// windier sky also churns faster, as real clouds do.
fn layer(p: vec2<f32>, scale: f32, coverage: f32, evolve: f32) -> f32 {
    let q = p * scale * vec2(0.55, 1.0);
    let warp = vec2(
        fbm(q * 0.6 + vec2(evolve * 0.031, evolve * 0.017)),
        fbm(q * 0.6 + vec2(5.2 - evolve * 0.023, 1.3 + evolve * 0.029)),
    );
    let n = fbm(q + (warp - 0.5) * 1.6 + vec2(0.0, evolve * 0.012));
    let threshold = mix(0.78, 0.28, coverage);
    return smoothstep(threshold, threshold + 0.22, n);
}

@fragment
fn fs(@builtin(position) fc: vec4<f32>) -> @location(0) vec4<f32> {
    let ppp = max(u.a.z, 0.0001);
    let size = u.a.xy / ppp;          // target size in points
    let t = u.a.w;
    let coverage = clamp(u.b.x, 0.0, 1.0);
    let darkness = clamp(u.b.y, 0.0, 1.0);
    let night = clamp(u.b.z, 0.0, 1.0);
    if (coverage <= 0.001) {
        return vec4(0.0);
    }

    let p = fc.xy / ppp;              // points, origin top-left
    let height = max(size.y, 1.0);
    // Clouds gather near the top of the card and thin out lower down.
    let fall = mix(1.0, 0.35, smoothstep(0.15, 1.0, p.y / height));

    // Moving left to right means sampling further left as time goes on.
    let farP = p - vec2(t * FAR_SPEED, 0.0);
    let nearP = p - vec2(t * NEAR_SPEED, 0.0) + vec2(310.0, 57.0);

    let far = layer(farP, 0.010, coverage * 0.85, t * 0.7) * fall;
    let near = layer(nearP, 0.014, coverage, t) * fall;

    // Lighting: a cloud is brighter on top, shaded underneath. Compare the
    // density a little above each point with the density here.
    let lift = vec2(0.0, -7.0);
    let nearAbove = layer(nearP + lift, 0.014, coverage, t) * fall;
    let shade = clamp((near - nearAbove) * 2.2 + 0.35, 0.0, 1.0);

    let lit = mix(vec3(1.0, 1.0, 1.0), vec3(0.93, 0.95, 0.98), night);
    let shadow = mix(vec3(0.70, 0.74, 0.80), vec3(0.30, 0.34, 0.40), darkness);
    let storm = vec3(0.36, 0.40, 0.46);
    var nearColour = mix(lit, shadow, shade);
    nearColour = mix(nearColour, storm * mix(1.0, 0.8, shade), darkness * 0.75);
    var farColour = mix(mix(lit, shadow, 0.45), storm, darkness * 0.6);

    // Night: moonlit grey-blue, dimmer than by day but clearly lighter than the
    // night sky behind them (darker tints vanished on phone screens).
    let nightTint = vec3(0.50, 0.56, 0.70);
    nearColour = mix(nearColour, nearColour * nightTint, night * 0.9);
    farColour = mix(farColour, farColour * nightTint, night * 0.9);

    // Far layer first, near layer over it (premultiplied "over").
    let farA = far * mix(0.55, 0.65, night);
    let nearA = near * mix(0.85, 0.95, max(darkness, night * 0.6));
    var colour = farColour * farA;
    var alpha = farA;
    colour = nearColour * nearA + colour * (1.0 - nearA);
    alpha = nearA + alpha * (1.0 - nearA);
    return vec4(colour, alpha);
}
