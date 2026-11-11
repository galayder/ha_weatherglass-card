// Procedural sky clouds for the weather card background.
//
// Two layers of fractal value noise drift left to right forever (a far layer
// slower than a near one, for depth). The near layer is lit like a volume:
// a short march towards the light (Beer's law), a powder term and a silver
// lining make billowy cumulus rather than flat smoke. The script (clouds.luau) hands over the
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
    // x: morning 0..1, y: evening 0..1 (warm, low-angle light)
    // z: lightning (how stormy the condition is), w: flash (animated strikes)
    c: vec4<f32>,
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
        amp *= 0.5;
    }
    return sum / total;
}

// Cloud density 0..1 at warped coordinates `qw`. A soft threshold gives
// fluffy gradation instead of hard blobs, and high-frequency "billow" noise
// (1 - |2n - 1|) eats into the edges so clouds read as heaps of puffs.
fn density(qw: vec2<f32>, coverage: f32, octaves: i32) -> f32 {
    let base = fbm(qw, octaves);
    let billow = 1.0 - abs(2.0 * noise(qw * 3.2 + vec2(3.7, 1.9)) - 1.0);
    let n = base - (1.0 - billow) * 0.12;
    let threshold = mix(0.72, 0.26, coverage);
    return smoothstep(threshold, threshold + 0.22, n);
}

// Domain warp: a second, slowly changing noise field bends the first, so
// clouds swell, merge and tear apart as they drift instead of sliding past as
// rigid shapes. `evolve` runs on the wind-scaled drift, so windier skies churn
// faster, as real ones do.
fn warped(q: vec2<f32>, evolve: f32) -> vec2<f32> {
    let warp = vec2(
        fbm(q * 0.6 + vec2(evolve * 0.031, evolve * 0.017), 4),
        fbm(q * 0.6 + vec2(5.2 - evolve * 0.023, 1.3 + evolve * 0.029), 4),
    );
    return q + (warp - 0.5) * 0.9 + vec2(0.0, evolve * 0.012);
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
    let fall = mix(1.0, 0.4, smoothstep(0.2, 1.0, p.y / height));

    // ---- light ----------------------------------------------------------------
    // Sun (or moon) high on the left, where the card's sun glow sits. Around
    // sunrise and sunset the light turns warm and comes in low: from the left
    // in the morning, from the right in the evening, lighting cloud sides.
    let morning = clamp(u.c.x, 0.0, 1.0);
    let evening = clamp(u.c.y, 0.0, 1.0);
    let twilight = max(morning, evening);
    let warm = mix(vec3(1.0, 0.80, 0.64), vec3(1.0, 0.63, 0.43), evening / max(morning + evening, 0.001));
    var sunCol = mix(mix(vec3(1.0, 0.97, 0.92), vec3(0.72, 0.78, 0.92), night), vec3(0.74, 0.77, 0.82), darkness * 0.6);
    sunCol = mix(sunCol, warm, twilight * 0.85 * (1.0 - darkness * 0.5));
    var shadowCol = mix(vec3(0.62, 0.68, 0.78), vec3(0.21, 0.25, 0.35), night);
    shadowCol = mix(shadowCol, mix(vec3(0.24, 0.27, 0.32), vec3(0.13, 0.15, 0.20), night), darkness);
    shadowCol = mix(shadowCol, shadowCol * vec3(0.92, 0.80, 0.92), twilight * 0.7);
    let toLight = normalize(vec2(-0.55, -0.85) * (1.0 - twilight) + vec2(-0.95, -0.32) * morning + vec2(0.95, -0.32) * evening);
    // Lightning inside the clouds: strikes light them from within.
    let flash = clamp(u.c.z, 0.0, 1.0) * clamp(u.c.w, 0.0, 1.0);
    let flashCol = vec3(0.86, 0.90, 1.0);

    // ---- far layer: smaller, softer, no self-shadowing (cheap) -------------------
    let farScale = 0.010;
    let farQ = (p - vec2(t * FAR_SPEED, 0.0)) * farScale * vec2(0.75, 1.0);
    let farD = density(warped(farQ, t * 0.7), coverage * 0.85, 4) * fall;
    let farColour = mix(shadowCol, sunCol, 0.6) + flashCol * flash * 0.25;
    let farA = clamp(farD * 0.55, 0.0, 0.6);

    // ---- near layer: billows with self-shadowing ------------------------------
    let nearScale = 0.012;
    let nearQ = (p - vec2(t * NEAR_SPEED, 0.0) + vec2(310.0, 57.0)) * nearScale * vec2(0.75, 1.0);
    let qw = warped(nearQ, t);
    let d = density(qw, coverage, 5) * fall;

    var nearColour = vec3(0.0);
    var nearA = 0.0;
    if (d > 0.002) {
        // March three steps towards the light through the same (already warped)
        // field; Beer's law turns the density in the way into how lit this
        // point is: sunlit tops and edges, darker cores and undersides.
        let stepQ = toLight * nearScale * vec2(0.75, 1.0);
        var blocking = 0.0;
        blocking += density(qw + stepQ * 12.0, coverage, 3);
        blocking += density(qw + stepQ * 26.0, coverage, 3);
        blocking += density(qw + stepQ * 46.0, coverage, 3) * 0.7;
        let lit = exp(-blocking * mix(1.2, 2.3, darkness));

        // Thick parts scatter more light back ("powder"): a touch brighter
        // inside than a plain mix, so heaps look solid, not flat.
        let powder = 1.0 - exp(-d * 4.0);
        nearColour = mix(shadowCol, sunCol, lit * mix(0.85, 1.0, powder));
        // Silver lining: thin edges facing the light glow.
        let edge = (1.0 - d) * (1.0 - d);
        nearColour += sunCol * edge * lit * 0.35 * (1.0 - darkness * 0.8);
        nearColour += flashCol * flash * (0.10 + 0.40 * d) * (0.6 + 0.4 * (1.0 - lit));
        nearA = clamp(d * 1.35, 0.0, mix(0.92, 0.97, max(darkness, night)));
    }

    // Far layer first, near layer over it (premultiplied "over").
    var colour = farColour * farA;
    var alpha = farA;
    colour = nearColour * nearA + colour * (1.0 - nearA);
    alpha = nearA + alpha * (1.0 - nearA);
    return vec4(min(colour, vec3(1.0)), alpha);
}
