// Rain on the card's glass (driven by glass.luau, which simulates the drops).
//
// Draws the whole card: the scene behind the glass (rendered offscreen by
// glass.luau, text included) with water on top. Each drop is a little lens:
// it shows the scene behind it upside down and smaller, darkening to a crisp
// rim, with the light gathered in a bright crescent low inside and a glint on
// top. A sliding drop and the wet trail it leaves are one body of water,
// blended together; the trail bends the scene behind it slightly. A haze of
// tiny droplets covers the rest of the glass.

struct Drop {
    // x, y: centre (points); z: radius; w: stretch (taller when sliding)
    a: vec4<f32>,
    // x: trail top y; y: trail start x; z: seed; w: opacity (drying off)
    b: vec4<f32>,
};

struct U {
    // x, y: target size in pixels; z: pixels per point; w: time (s)
    a: vec4<f32>,
    // x: rain, y: downpour, z: daylight 0..1, w: drop count
    b: vec4<f32>,
    // x, y: the part of the offscreen canvas the scene fills
    c: vec4<f32>,
    drops: array<Drop, 96>,
};

@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var sceneTex: texture_2d<f32>;
@group(0) @binding(2) var sceneSamp: sampler;

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {
    var corners = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
    return vec4(corners[vi], 0.0, 1.0);
}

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
    return mix(mix(hash(i), hash(i + vec2(1, 0)), w.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), w.x), w.y);
}

/// Smooth minimum: blends two shapes into one body.
fn smin(a: f32, b: f32, k: f32) -> f32 {
    let h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
}

fn scene(p: vec2<f32>, sizePts: vec2<f32>) -> vec4<f32> {
    // The scene fills the top-left part (u.c.xy) of a larger offscreen canvas.
    let uv = clamp(p / sizePts, vec2(0.0), vec2(1.0)) * u.c.xy;
    return textureSampleLevel(sceneTex, sceneSamp, uv, 0.0);
}

/// Distance to an irregular drop outline (negative inside).
fn dropDist(rel: vec2<f32>, r: f32, stretch: f32, seed: f32) -> f32 {
    let q = vec2(rel.x, rel.y / stretch);
    let ang = atan2(q.y, q.x);
    let wob = 0.04 + 0.08 * fract(seed * 7.13);
    let rr = r * (1.0 + wob * (0.6 * sin(2.0 * ang + seed) + 0.4 * sin(3.0 * ang + seed * 1.7)));
    return length(q) - rr;
}

@fragment
fn fs(@builtin(position) fc: vec4<f32>) -> @location(0) vec4<f32> {
    let ppp = max(u.a.z, 0.0001);
    let sizePts = u.a.xy / ppp;
    let p = fc.xy / ppp;
    let px = 1.0 / ppp;
    let time = u.a.w;
    let rain = clamp(u.b.x, 0.0, 1.0);
    let daylight = clamp(u.b.z, 0.0, 1.0);
    let count = i32(u.b.w);

    let behind = scene(p, sizePts);

    // ---- the simulated drops and their trails, as one distance field --------
    var dist = 1e4;
    var best = 1e4;          // distance to the nearest drop body itself
    var centre = vec2(0.0);
    var radius = 1.0;
    var stretch = 1.0;
    var opacity = 1.0;
    var onTrail = 0.0;
    for (var i = 0; i < 96; i++) {
        if (i >= count) {
            break;
        }
        let d = u.drops[i];
        let c = d.a.xy;
        let r = d.a.z;
        if (r < 0.05) {
            continue;
        }
        let rel = p - c;
        // Cheap reject: far from the drop and its trail.
        let top = d.b.x;
        if (abs(rel.x) > r * 3.0 + 12.0 || p.y > c.y + r * 3.0 || p.y < min(top, c.y) - r * 3.0) {
            continue;
        }
        let dd = dropDist(rel, r, d.a.w, d.b.z);
        var dt = 1e4;
        if (top < c.y - 1.0 && p.y < c.y && p.y > top) {
            // The trail follows the drop's path from where it started.
            // Along the drop's own wavy course (as glass.luau moves it).
            let along = (p.y - top) / max(c.y - top, 1.0);
            let amp = 0.8 + 3.2 * fract(d.b.z * 1.37);
            let freq = 0.025 + 0.06 * fract(d.b.z * 2.71);
            let tx = d.b.y + amp * sin(p.y * freq + d.b.z);
            let w = mix(0.45 + 0.25 * fract(d.b.z * 3.1), r * 0.6, smoothstep(0.55, 1.0, along))
                  * (0.85 + 0.3 * noise(vec2(p.y * 0.15, d.b.z)));
            dt = abs(p.x - tx) - w;
        }
        let body = smin(dd, dt, 1.2 + r * 0.3);
        dist = smin(dist, body, 1.5);
        if (dd < best) {
            best = dd;
            centre = c;
            radius = r;
            stretch = d.a.w;
            opacity = d.b.w;
            onTrail = select(0.0, 1.0, dt < dd);
        }
    }

    // ---- a haze of tiny droplets ------------------------------------------------
    let FINE = 7.0;
    let fcell = vec2<i32>(floor(p / FINE));
    let fk = fcell + vec2(17, 3);
    var fineD = 1e4;
    var fineC = vec2(0.0);
    var fineR = 1.0;
    if (hash(fk) < 0.32 * rain) {
        fineC = (vec2<f32>(fcell) + vec2(0.2 + 0.6 * hash(fk + vec2(1, 1)), 0.2 + 0.6 * hash(fk + vec2(2, 2)))) * FINE;
        fineR = 0.3 + 1.1 * pow(hash(fk + vec2(3, 3)), 1.5);
        fineD = dropDist(p - fineC, fineR, 1.0, hash(fk + vec2(5, 5)) * 6.28);
    }
    if (fineD < dist && fineD < best) {
        dist = fineD;
        best = fineD;
        centre = fineC;
        radius = fineR;
        stretch = 1.0;
        opacity = rain;
        onTrail = 0.0;
    }

    if (dist > 2.0 * px) {
        return behind;
    }

    // ---- shade the water --------------------------------------------------------
    let cover = (1.0 - smoothstep(-px, px, dist)) * opacity;
    let thick = select(radius, max(radius * 0.45, 0.4), onTrail > 0.5);
    let depth = clamp(-dist / max(thick, 0.3), 0.0, 1.0);    // 0 at the rim, 1 deep inside
    let rel = (p - centre) / vec2(radius, radius * stretch);

    // Refraction: a drop shows the scene behind it upside down and smaller
    // (looking through it you see a wide view, flipped); a trail just bends it.
    var src: vec2<f32>;
    if (onTrail > 0.5) {
        src = p + vec2(sign(p.x - centre.x) * 1.5 * (1.0 - depth), -1.0);
    } else {
        src = centre - (p - centre) * 2.6 + vec2(0.0, -radius * 1.5);
    }
    let seen = scene(src, sizePts);
    // The lens is darker towards its rim, with a crisp dark outline.
    // A trail is a thin film: it barely darkens the view through it.
    let shade = mix(mix(0.55, 0.85, onTrail), mix(0.92, 1.0, onTrail), smoothstep(0.0, 0.7, depth));
    var col = seen.rgb * shade;
    let outline = (1.0 - smoothstep(0.0, 0.16, depth)) * mix(0.45, 0.2, onTrail);
    col = col * (1.0 - outline);
    // The light behind, gathered in a crescent low inside; a glint on top.
    let crescent = smoothstep(0.1, 0.7, rel.y) * smoothstep(0.15, 0.5, depth) * (1.0 - onTrail);
    let g = rel - vec2(-0.3, -0.5);
    let glint = exp(-dot(g, g) / 0.02) * mix(0.35, 0.8, daylight) * (1.0 - onTrail * 0.6);
    col = col + vec3(0.92, 0.94, 0.97) * (crescent * 0.22 * mix(0.5, 1.0, daylight) + glint);
    let water = vec4(min(col, vec3(1.0)) * max(seen.a, behind.a), max(seen.a, behind.a));
    return mix(behind, water, cover);
}
