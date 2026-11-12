// Rain on the card's glass (simulated by glass.luau; this file only draws).
//
// Draws the whole card: the scene behind the glass (rendered offscreen by
// glass.luau, text included) with water on top.
// - A drop is a lens: it shows the scene behind it upside down and smaller,
//   nearly as bright as the scene, darkening only in a thin rim, with the
//   light gathered in a crescent low inside and a glint on top.
// - A trail is a thin wet track along the drop's real path (recorded segment
//   by segment): a little cylinder lens that magnifies the view across its
//   width, with a sliver of light on one edge and a faint shadow on the
//   other, wiped clean of the droplet haze, breaking into patches as it dries.
// - Drops, the live end of a trail and nearby drops blend into one body of
//   water (smooth min), so merging drops reach for each other through a neck.
// - A haze of tiny droplets covers the rest.
// Both lists arrive sorted by x, so each pixel only visits nearby entries
// (found by binary search).

struct Drop {
    // x, y: centre (points); z: radius; w: stretch (sag, speed, wobble)
    a: vec4<f32>,
    // x, y: last recorded trail point; z: seed; w: trail width (0: resting)
    b: vec4<f32>,
};

struct Seg {
    // x0, y0, x1, y1 (points)
    a: vec4<f32>,
    // x: width when laid; y: dryness 0..1; z: seed; w: age (s)
    b: vec4<f32>,
};

struct U {
    // x, y: target size in pixels; z: pixels per point; w: time (s)
    a: vec4<f32>,
    // x: rain, y: downpour, z: daylight 0..1, w: drop count
    b: vec4<f32>,
    // x, y: the part of the offscreen canvas the scene fills; z: haze; w: segment count
    c: vec4<f32>,
    // The details row's pills: x, y, width, height (points)
    pills: array<vec4<f32>, 4>,
    // x: how many pills are shown
    pillMeta: vec4<f32>,
    drops: array<Drop, 96>,
    segs: array<Seg, 96>,
};

@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var sceneTex: texture_2d<f32>;
@group(0) @binding(2) var sceneSamp: sampler;

// How far (points) from a drop's centre x or a segment's middle x a pixel can
// still be affected.
const DROP_REACH: f32 = 18.0;
const SEG_REACH: f32 = 14.0;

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
    let uv = clamp(p / sizePts, vec2(0.0), vec2(1.0)) * u.c.xy;
    return textureSampleLevel(sceneTex, sceneSamp, uv, 0.0);
}

/// Distance to an irregular drop outline (negative inside). A stretched
/// (sliding) drop is a teardrop: blunt and round at the front (bottom), drawn
/// out upwards into its trail.
fn dropDist(rel: vec2<f32>, r: f32, stretch: f32, seed: f32) -> f32 {
    let tail = max(stretch - 1.0, 0.0);
    let sy = select(1.0 + tail * 0.3, stretch + tail * 1.6, rel.y < 0.0);
    // Narrower towards the top, like a drop being pulled out behind.
    let pinch = 1.0 - clamp(-rel.y / (r * sy), 0.0, 1.0) * min(tail * 0.9, 0.35);
    let q = vec2(rel.x / pinch, rel.y / sy);
    let ang = atan2(q.y, q.x);
    let wob = 0.04 + 0.08 * fract(seed * 7.13);
    let rr = r * (1.0 + wob * (0.6 * sin(2.0 * ang + seed) + 0.4 * sin(3.0 * ang + seed * 1.7)));
    return length(q) - rr;
}

/// Segment a→b: (distance to it, signed sideways offset, how far along 0..1).
fn segField(p: vec2<f32>, a: vec2<f32>, b: vec2<f32>) -> vec3<f32> {
    let ba = b - a;
    let pa = p - a;
    let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-4), 0.0, 1.0);
    let q = pa - ba * h;
    let side = select(-1.0, 1.0, ba.x * pa.y - ba.y * pa.x < 0.0);
    return vec3(length(q), side * length(q), h);
}

/// First drop index whose x is at least `x` (the list is sorted by x).
fn firstDrop(x: f32, count: i32) -> i32 {
    var lo = 0;
    var hi = count;
    for (var k = 0; k < 7; k++) {
        if (lo >= hi) {
            break;
        }
        let mid = (lo + hi) / 2;
        if (u.drops[mid].a.x < x) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return lo;
}

/// First segment index whose middle x is at least `x`.
fn firstSeg(x: f32, count: i32) -> i32 {
    var lo = 0;
    var hi = count;
    for (var k = 0; k < 7; k++) {
        if (lo >= hi) {
            break;
        }
        let mid = (lo + hi) / 2;
        let s = u.segs[mid].a;
        if ((s.x + s.z) * 0.5 < x) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return lo;
}

// ---- liquid glass pills ------------------------------------------------------------
// Each pill is a slab of glass: across a bevel along its rounded edge it bends
// the scene behind it inwards (magnifying it, with a little colour fringing),
// frosts it slightly and catches light — a bright specular rim on the top-left,
// a soft sheen inside the bevel, a faint shade on the bottom-right. Inside the
// bevel the glass is flat, so the pill's icon and text stay crisp.

/// Signed distance to a rounded rectangle (negative inside).
fn pillDist(p: vec2<f32>, r: vec4<f32>) -> f32 {
    let half = r.zw * 0.5;
    let c = r.xy + half;
    let rad = half.y;
    let q = abs(p - c) - half + vec2(rad);
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - rad;
}

fn liquidGlass(p: vec2<f32>, sizePts: vec2<f32>, base: vec4<f32>, px: f32, daylight: f32) -> vec4<f32> {
    let count = i32(u.pillMeta.x);
    for (var i = 0; i < 4; i++) {
        if (i >= count) {
            break;
        }
        let r = u.pills[i];
        if (r.z < 1.0) {
            continue;
        }
        let d = pillDist(p, r);
        if (d > 6.0) {
            continue;
        }
        if (d > 0.0) {
            // A soft contact shadow just outside, lower edge mostly.
            let below = clamp((p.y - (r.y + r.w * 0.5)) / (r.w * 0.5), 0.0, 1.0);
            let shadow = exp(-d / 2.5) * 0.10 * (0.4 + 0.6 * below);
            return vec4(base.rgb * (1.0 - shadow), base.a);
        }
        // Outward normal from the distance field.
        let e = 0.5;
        let n = normalize(vec2(pillDist(p + vec2(e, 0.0), r) - pillDist(p - vec2(e, 0.0), r),
                               pillDist(p + vec2(0.0, e), r) - pillDist(p - vec2(0.0, e), r)) + vec2(1e-5));
        let BEVEL = 7.0;
        let t = clamp(-d / BEVEL, 0.0, 1.0);          // 0 at the edge, 1 where the glass is flat
        let curve = (1.0 - t) * (1.0 - t);
        // Refraction: the edge pulls in the scene from further out.
        let bend = curve * 12.0;
        let rs = scene(p + n * bend * 1.00, sizePts).r;
        let gs = scene(p + n * bend * 1.08, sizePts).g;
        let bs = scene(p + n * bend * 1.16, sizePts).b;
        var col = vec3(rs, gs, bs);
        // A slight frost in the bevel (a small blur), clear in the middle.
        if (curve > 0.02) {
            let o = 1.6;
            let frost = (scene(p + n * bend + vec2(o, 0.0), sizePts).rgb + scene(p + n * bend - vec2(o, 0.0), sizePts).rgb
                       + scene(p + n * bend + vec2(0.0, o), sizePts).rgb + scene(p + n * bend - vec2(0.0, o), sizePts).rgb) * 0.25;
            col = mix(col, frost, curve * 0.6);
        }
        // Glass tint: a touch brighter.
        col = col * 1.03 + vec3(0.025);
        // Light from the upper left.
        let toLight = normalize(vec2(-0.55, -0.83));
        let facing = dot(n, toLight);
        let rim = exp(-(-d) / 0.8) * (0.25 + 0.75 * max(facing, 0.0)) * mix(0.4, 0.8, daylight);
        let sheen = curve * max(facing, 0.0) * 0.26;
        let shade = curve * max(-facing, 0.0) * 0.14;
        col = col * (1.0 - shade) + vec3(1.0) * (rim + sheen);
        // Antialias the glass edge into the scene.
        let edge = 1.0 - smoothstep(-px, px, d);
        return vec4(mix(base.rgb, min(col, vec3(1.0)), edge), base.a);
    }
    return base;
}

@fragment
fn fs(@builtin(position) fc: vec4<f32>) -> @location(0) vec4<f32> {
    let ppp = max(u.a.z, 0.0001);
    let sizePts = u.a.xy / ppp;
    let p = fc.xy / ppp;
    let px = 1.0 / ppp;
    let daylight = clamp(u.b.z, 0.0, 1.0);
    let dropCount = i32(u.b.w);
    let segCount = i32(u.c.w);

    let behind = liquidGlass(p, sizePts, scene(p, sizePts), px, daylight);

    var dist = 1e4;          // the water as one body
    var best = 1e4;          // the nearest single piece, for shading
    var centre = vec2(0.0);
    var radius = 1.0;
    var stretch = 1.0;
    var onTrail = 0.0;
    var trailNx = 0.0;       // -1..1 across a trail
    var trailW = 1.0;
    var wiped = 0.0;         // on a trail's track (no haze there)

    // ---- drops, with the live end of a moving drop's trail ------------------------
    for (var i = firstDrop(p.x - DROP_REACH, dropCount); i < dropCount; i++) {
        let d = u.drops[i];
        if (d.a.x > p.x + DROP_REACH) {
            break;
        }
        let c = d.a.xy;
        let r = d.a.z;
        let last = d.b.xy;
        let tw = d.b.w;
        if (p.y > c.y + r * 3.0 + 2.0 || p.y < min(c.y, last.y) - r * 3.0 - 2.0) {
            continue;
        }
        let dd = dropDist(p - c, r, d.a.w, d.b.z);
        var dl = 1e4;
        var nx = 0.0;
        var lw = tw;
        if (tw > 0.0) {
            let f = segField(p, last, c);
            // The fresh water just behind the head is wide and blends into it.
            lw = mix(tw, r * 0.85, smoothstep(0.5, 1.0, f.z));
            dl = f.x - lw;
            nx = clamp(f.y / max(lw, 0.1), -1.0, 1.0);
            wiped = max(wiped, smoothstep(lw + 3.0, lw, f.x));
        }
        let body = smin(dd, dl, 1.0 + r * 0.25);
        // Neighbours blend through a stretchy neck (gooey merging).
        dist = smin(dist, body, 1.0 + r * 0.55);
        if (dd < best) {
            best = dd;
            centre = c;
            radius = r;
            stretch = d.a.w;
            onTrail = 0.0;
        }
        if (dl < best) {
            best = dl;
            onTrail = 1.0;
            trailNx = nx;
            trailW = lw;
        }
    }

    // ---- recorded trail segments: wet tracks, drying in patches ------------------
    for (var i = firstSeg(p.x - SEG_REACH, segCount); i < segCount; i++) {
        let s = u.segs[i];
        if ((s.a.x + s.a.z) * 0.5 > p.x + SEG_REACH) {
            break;
        }
        if (p.y < min(s.a.y, s.a.w) - 4.0 || p.y > max(s.a.y, s.a.w) + 4.0) {
            continue;
        }
        let f = segField(p, s.a.xy, s.a.zw);
        let dry = s.b.y;
        let patchy = clamp(((noise(vec2(p.y * 0.15, s.b.z)) * 0.9 + 0.35) - dry * 1.2) * 3.0, 0.0, 1.0);
        // Laid wide behind the head, the film drains to about half that
        // within a second or so; then it dries in patches.
        let drained = mix(1.0, 0.62, smoothstep(0.0, 1.5, s.b.w));
        let w = s.b.x * drained * (0.8 + 0.4 * noise(vec2(p.y * 0.12, s.b.z + 3.0))) * patchy * (1.0 - 0.3 * dry);
        if (w < 0.1) {
            continue;
        }
        let ds = f.x - w;
        dist = smin(dist, ds, 0.8);
        wiped = max(wiped, smoothstep(w + 3.0, w, f.x) * (1.0 - dry));
        if (ds < best) {
            best = ds;
            onTrail = 1.0;
            trailNx = clamp(f.y / max(w, 0.1), -1.0, 1.0);
            trailW = w;
        }
    }

    // ---- a haze of tiny droplets (wiped away along trails) ------------------------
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
            onTrail = 0.0;
        }
    }

    if (dist > 2.0 * px) {
        return behind;
    }

    let cover = 1.0 - smoothstep(-px, px, dist);
    var col: vec3<f32>;
    var seenA: f32;
    if (onTrail > 0.5) {
        // A trail: a thin cylinder lens.
        // A flat band of water: it magnifies the view a little, its edges
        // curve down to the glass and darken like a lens rim, and the side
        // facing the light catches a soft sheen.
        let src = vec2(p.x - trailNx * trailW * 0.35, p.y - 0.6);
        let seen = scene(src, sizePts);
        seenA = seen.a;
        let edge = smoothstep(0.55, 1.0, abs(trailNx));
        col = seen.rgb * (1.0 - edge * 0.28) * 1.02;
        let sheen = exp(-(trailNx + 0.45) * (trailNx + 0.45) / 0.06) * mix(0.10, 0.2, daylight);
        col = col + vec3(0.95, 0.97, 1.0) * sheen;
    } else {
        // A drop: a lens showing the scene upside down and smaller.
        let depth = clamp(-dist / max(radius, 0.3), 0.0, 1.0);
        let rel = (p - centre) / vec2(radius, radius * stretch);
        let src = centre - (p - centre) * 2.6 + vec2(0.0, -radius * 1.5);
        let seen = scene(src, sizePts);
        seenA = seen.a;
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
