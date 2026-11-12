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
    // x, y: the part of the offscreen canvas the scene fills; z: haze 0..1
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

    // ---- the simulated drops and their trails ---------------------------------
    // Drops and trails form one body of water (smooth min). A trail is
    // shaded differently from a drop: it's a thin wet track that works like
    // a little cylinder lens, wiped clean of the droplet haze, with tiny
    // beads left along it, and it breaks up as it dries from the top.
    var dist = 1e4;
    var best = 1e4;          // distance to the nearest drop or bead itself
    var centre = vec2(0.0);
    var radius = 1.0;
    var stretch = 1.0;
    var opacity = 1.0;
    var onTrail = 0.0;
    var trailNx = 0.0;       // -1..1 across the trail at this point
    var trailW = 1.0;
    var wiped = 0.0;         // 1 on a trail's wiped track (no haze there)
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
        let top = d.b.x;
        if (abs(rel.x) > r * 3.0 + 14.0 || p.y > c.y + r * 3.0 || p.y < min(top, c.y) - r * 3.0) {
            continue;
        }
        let seed = d.b.z;
        var dd = dropDist(rel, r, d.a.w, seed);
        var dc = c;
        var dr = r;
        var ds = d.a.w;
        var dt = 1e4;
        var nx = 0.0;
        var tw = 1.0;
        if (top < c.y - 1.0 && p.y < c.y && p.y > top) {
            // Along the drop's own wavy course (as glass.luau moves it).
            let along = (p.y - top) / max(c.y - top, 1.0);
            let amp = 0.8 + 3.2 * fract(seed * 1.37);
            let freq = 0.025 + 0.06 * fract(seed * 2.71);
            let tx = d.b.y + amp * sin(p.y * freq + seed);
            // Narrow and uneven; a neck where it leaves the drop; patchy and
            // thinner towards the top, where it's drying.
            let base = 0.7 + 0.45 * fract(seed * 3.1);
            let uneven = 0.6 + 0.8 * noise(vec2(p.y * 0.12, seed));
            let neck = smoothstep(0.75, 1.0, along);
            let drying = smoothstep(0.25, 0.75, noise(vec2(p.y * 0.06, seed + 7.0)) * 0.7 + along * 0.9);
            tw = mix(base * uneven, r * 0.55, neck) * mix(drying, 1.0, neck);
            if (tw > 0.12) {
                dt = abs(p.x - tx) - tw;
                nx = clamp((p.x - tx) / tw, -1.0, 1.0);
            }
            if (abs(p.x - tx) < tw + 3.0) {
                wiped = max(wiped, smoothstep(tw + 3.0, tw, abs(p.x - tx)));
            }
            // Beads left behind along the track.
            let SEG = 9.0;
            let segI = i32(floor(p.y / SEG));
            for (var k = -1; k <= 1; k++) {
                let sk = segI + k;
                let bk = vec2(sk, i32(seed * 97.0));
                if (hash(bk) < 0.3) {
                    let by = (f32(sk) + hash(bk + vec2(1, 0))) * SEG;
                    if (by > top && by < c.y - r * 1.5) {
                        let bx = d.b.y + amp * sin(by * freq + seed) + (hash(bk + vec2(2, 0)) - 0.5) * 2.5;
                        let br = 0.45 + 0.9 * hash(bk + vec2(3, 0));
                        let bd = dropDist(p - vec2(bx, by), br, 1.1, seed + f32(sk));
                        if (bd < dd) {
                            dd = bd;
                            dc = vec2(bx, by);
                            dr = br;
                            ds = 1.1;
                        }
                    }
                }
            }
        }
        let body = smin(dd, dt, 1.0 + r * 0.25);
        // Neighbouring drops blend through a stretchy neck (gooey merging):
        // the bigger the drops, the further they reach for each other.
        dist = smin(dist, body, 1.0 + r * 0.55);
        let here = min(dd, dt);
        if (here < best) {
            best = here;
            centre = dc;
            radius = dr;
            stretch = ds;
            opacity = d.b.w;
            onTrail = select(0.0, 1.0, dt < dd);
            trailNx = nx;
            trailW = tw;
        }
    }

    // ---- a haze of tiny droplets (wiped away along trails) --------------------
    let FINE = 7.0;
    let fcell = vec2<i32>(floor(p / FINE));
    let fk = fcell + vec2(17, 3);
    if (hash(fk) < 0.32 * u.c.z * (1.0 - wiped)) {
        let fineC = (vec2<f32>(fcell) + vec2(0.2 + 0.6 * hash(fk + vec2(1, 1)), 0.2 + 0.6 * hash(fk + vec2(2, 2)))) * FINE;
        let fineR = 0.3 + 1.1 * pow(hash(fk + vec2(3, 3)), 1.5);
        let fineD = dropDist(p - fineC, fineR, 1.0, hash(fk + vec2(5, 5)) * 6.28);
        if (fineD < dist && fineD < best) {
            dist = fineD;
            best = fineD;
            centre = fineC;
            radius = fineR;
            stretch = 1.0;
            opacity = 1.0;
            onTrail = 0.0;
        }
    }

    if (dist > 2.0 * px) {
        return behind;
    }

    let cover = (1.0 - smoothstep(-px, px, dist)) * opacity;
    var col: vec3<f32>;
    var seenA: f32;
    if (onTrail > 0.5) {
        // ---- a trail: a thin cylinder lens --------------------------------------
        // It magnifies what's behind across its width, catches a sliver of
        // light along its left edge and a faint shadow along its right.
        let src = vec2(p.x - trailNx * trailW * 0.6, p.y);
        let seen = scene(src, sizePts);
        seenA = seen.a;
        col = seen.rgb * 1.03;
        let lit = exp(-(trailNx + 0.65) * (trailNx + 0.65) / 0.04) * mix(0.28, 0.5, daylight);
        let shadow = smoothstep(0.5, 1.0, trailNx) * 0.24;
        col = col * (1.0 - shadow) + vec3(0.95, 0.97, 1.0) * lit;
    } else {
        // ---- a drop: a lens showing the scene upside down and smaller ------------
        let depth = clamp(-dist / max(radius, 0.3), 0.0, 1.0);   // 0 at the rim, 1 deep inside
        let rel = (p - centre) / vec2(radius, radius * stretch);
        let src = centre - (p - centre) * 2.6 + vec2(0.0, -radius * 1.5);
        let seen = scene(src, sizePts);
        seenA = seen.a;
        // Nearly as bright as the scene (a lens gathers light), darkening
        // only in a thin rim.
        col = seen.rgb * mix(0.8, 1.06, smoothstep(0.0, 0.45, depth));
        col = col * (1.0 - (1.0 - smoothstep(0.0, 0.12, depth)) * 0.3);
        let crescent = smoothstep(0.1, 0.75, rel.y) * smoothstep(0.15, 0.5, depth);
        let g = rel - vec2(-0.3, -0.5);
        let glint = exp(-dot(g, g) / 0.02) * mix(0.35, 0.8, daylight);
        col = col + vec3(0.95, 0.97, 1.0) * (crescent * 0.16 * mix(0.5, 1.0, daylight) + glint);
    }
    let a = max(seenA, behind.a);
    let water = vec4(min(col, vec3(1.0)) * a, a);
    return mix(behind, water, cover);
}
