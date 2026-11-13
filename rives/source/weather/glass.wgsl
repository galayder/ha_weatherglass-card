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
// The world behind the window (sky, clouds, sun, rain...) and what's on the
// glass (text, icons, the pills' contents), rendered separately by glass.luau.
@group(0) @binding(1) var worldTex: texture_2d<f32>;
@group(0) @binding(2) var faceTex: texture_2d<f32>;
@group(0) @binding(3) var sceneSamp: sampler;

// How far (points) from a drop's centre x or a segment's middle x a pixel can
// still be affected.
const DROP_REACH: f32 = 18.0;
// How far behind the glass the scene is (points): sets how wide a view each
// drop takes in, and so how small and inverted its image is.
const SCENE_DEPTH: f32 = 700.0;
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

fn world(p: vec2<f32>, sizePts: vec2<f32>) -> vec4<f32> {
    let uv = clamp(p / sizePts, vec2(0.0), vec2(1.0)) * u.c.xy;
    return textureSampleLevel(worldTex, sceneSamp, uv, 0.0);
}

/// The scene as a drop sees it, beyond the card's edges too: a drop is a
/// tiny wide-angle lens showing an inverted view, so most of it looks well
/// outside the card. Below the card the ground begins (a dark shade of the
/// horizon's colour); above it the sky carries on, brightening towards the
/// zenith. That is what gives a real drop its dark upper part (the ground,
/// upside down) and bright lower part (the sky), even against a flat sky.
fn scene(p: vec2<f32>, sizePts: vec2<f32>) -> vec4<f32> {
    let s = world(p, sizePts);
    let horizon = sizePts.y + 12.0;
    let ground = smoothstep(horizon - 14.0, horizon + 30.0, p.y);
    let groundCol = s.rgb * vec3(0.4, 0.4, 0.42);
    let zenith = 1.0 + 0.18 * smoothstep(0.0, -120.0, p.y);
    return vec4(mix(min(s.rgb * zenith, vec3(1.0)), groundCol, ground), s.a);
}

fn face(p: vec2<f32>, sizePts: vec2<f32>) -> vec4<f32> {
    let uv = clamp(p / sizePts, vec2(0.0), vec2(1.0)) * u.c.xy;
    return textureSampleLevel(faceTex, sceneSamp, uv, 0.0);
}

/// Premultiplied "over".
fn over(top: vec4<f32>, below: vec4<f32>) -> vec4<f32> {
    return vec4(top.rgb + below.rgb * (1.0 - top.a), top.a + below.a * (1.0 - top.a));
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

// ---- glass pills -------------------------------------------------------------------
// Soft-UI pills. Each pill is a slightly raised piece of clear glass,
// designed like a neumorphic control:
// - it sits on a soft shadow that falls away from the light, tinted with
//   the colour behind it (a deeper shade of the sky, never grey), and is
//   answered on the light side by a much fainter highlight, so it reads as
//   raised rather than glowing;
// - its face shows the sky (and the rain) sharply, bent strongly towards
//   its curved edges like a lens (with a faint rainbow fringe), gently
//   graded lighter towards the light;
// - the light it focuses forms caustics: a bright crescent along its far
//   inner edge, and a bright band inside its shadow on the card;
// - a one-point hairline defines its edge: bright where it faces the light,
//   fading out on the far side.
// The pill's icon and text lie on top, crisp. Light comes from the upper left.

/// Signed distance to a rounded rectangle (negative inside).
fn pillDist(p: vec2<f32>, r: vec4<f32>) -> f32 {
    let half = r.zw * 0.5;
    let c = r.xy + half;
    let rad = half.y;
    let q = abs(p - c) - half + vec2(rad);
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - rad;
}

const TO_LIGHT = vec2(-0.55, -0.83);
const SHADOW_OFFSET = 3.0;   // points, away from the light
const SHADOW_BLUR = 7.0;     // points of soft edge
const HIGHLIGHT_OFFSET = 2.0;
const HIGHLIGHT_BLUR = 5.0;

/// A thin line `w` points wide centred on distance `at`.
fn line(d: f32, at: f32, w: f32) -> f32 {
    let x = (d - at) / w;
    return exp(-x * x);
}

/// A soft-edged shape: 1 well inside `d` < 0, fading to 0 by `blur` outside.
fn soft(d: f32, blur: f32) -> f32 {
    let t = clamp(1.0 - (d + blur * 0.35) / blur, 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

fn pillShadows(p: vec2<f32>, base: vec4<f32>, daylight: f32) -> vec4<f32> {
    let count = i32(u.pillMeta.x);
    let toLight = normalize(TO_LIGHT);
    var shadow = 0.0;
    var highlight = 0.0;
    var caustic = 0.0;
    for (var i = 0; i < 4; i++) {
        if (i >= count) {
            break;
        }
        let r = u.pills[i];
        if (r.z < 1.0 || pillDist(p, r) > SHADOW_OFFSET + SHADOW_BLUR) {
            continue;
        }
        shadow = max(shadow, soft(pillDist(p + toLight * SHADOW_OFFSET, r), SHADOW_BLUR));
        highlight = max(highlight, soft(pillDist(p - toLight * HIGHLIGHT_OFFSET, r), HIGHLIGHT_BLUR));
        // Caustic: the dome focuses the light passing through it into a
        // bright band inside its shadow, following its shape, strongest
        // furthest from the light.
        let ds = pillDist(p + toLight * SHADOW_OFFSET * 1.4, r);
        caustic = max(caustic, line(ds, -r.w * 0.18, 1.6) * smoothstep(0.5, 2.5, pillDist(p, r)));
    }
    // The shadow deepens the colour beneath (keeping, even enriching, its
    // hue); the highlight is only a whisper, and fades out at night.
    let deep = base.rgb * base.rgb;
    var col = mix(base.rgb, deep, shadow * mix(0.55, 0.42, daylight));
    col = mix(col, vec3(1.0), highlight * (1.0 - shadow) * mix(0.03, 0.12, daylight));
    col = col + (base.rgb * 0.5 + vec3(0.5)) * caustic * smoothstep(0.0, 0.35, shadow) * mix(0.1, 0.45, daylight);
    return vec4(col, base.a);
}

fn softPills(p: vec2<f32>, sizePts: vec2<f32>, base: vec4<f32>, px: f32, daylight: f32) -> vec4<f32> {
    let count = i32(u.pillMeta.x);
    let toLight = normalize(TO_LIGHT);
    for (var i = 0; i < 4; i++) {
        if (i >= count) {
            break;
        }
        let r = u.pills[i];
        if (r.z < 1.0) {
            continue;
        }
        let d = pillDist(p, r);
        if (d > px) {
            continue;
        }
        let e = 0.5;
        let n = normalize(vec2(pillDist(p + vec2(e, 0.0), r) - pillDist(p - vec2(e, 0.0), r),
                               pillDist(p + vec2(0.0, e), r) - pillDist(p - vec2(0.0, e), r)) + vec2(1e-5));
        // Clear glass: the world (and the rain on the window) seen sharply
        // through it, bent towards the edges where the slightly domed glass
        // curves down, like a lens.
        let half = r.zw * 0.5;
        let depthIn = clamp(-d / half.y, 0.0, 1.0);          // 0 at the edge, 1 in the middle
        let bend = n * pow(1.0 - depthIn, 1.7) * 11.0;
        let q = p + bend;
        var col = waterAt(q, sizePts, px, daylight).rgb;
        // Dispersion: red bends a little less, blue a little more, so the
        // strongly bent edge picks up a faint rainbow fringe.
        let mid = world(q, sizePts).rgb;
        col.r += world(p + bend * 0.9, sizePts).r - mid.r;
        col.b += world(p + bend * 1.1, sizePts).b - mid.b;
        // Caustic: light gathered by the dome along its far inner edge.
        let facingL = dot(n, toLight);
        col = col + vec3(1.0) * line(d, -2.6, 1.3) * max(-facingL, 0.0) * mix(0.08, 0.3, daylight);
        // Graded across the face: lighter towards the light.
        let along = clamp(dot((p - (r.xy + half)) / vec2(half.x, half.y * 1.6), toLight), -1.0, 1.0);
        col = col * (1.0 + along * 0.05) + vec3(along * 0.025 * daylight);
        // Hairline edge, about a point wide inside the outline: bright on
        // the side facing the light, gone on the far side.
        let line = smoothstep(-1.6, -0.6, d);
        let facing = dot(n, toLight) * 0.5 + 0.5;
        col = mix(col, vec3(1.0), line * mix(0.0, mix(0.35, 0.6, daylight), smoothstep(0.35, 1.0, facing)));
        col = col * (1.0 - line * 0.08 * smoothstep(0.4, 0.0, facing));
        // The pill's contents, crisp, on the glass.
        let onTop = face(p, sizePts);
        let glassCol = onTop.rgb + clamp(col, vec3(0.0), vec3(1.0)) * (1.0 - onTop.a);
        let edge = 1.0 - smoothstep(-px * 0.5, px * 0.5, d);
        return vec4(mix(base.rgb, glassCol, edge), base.a);
    }
    return base;
}

/// The world behind the window as seen at `p` through the window's outer
/// surface: refracted by whatever water sits there.
fn waterAt(p: vec2<f32>, sizePts: vec2<f32>, px: f32, daylight: f32) -> vec4<f32> {
    let dropCount = i32(u.b.w);
    let segCount = i32(u.c.w);

    let behind = world(p, sizePts);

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
    // ---- physically based refraction -------------------------------------------
    // The water is a cap on the outside of the window. Looking through it, a
    // ray crosses the flat glass and the water undeflected, then bends where
    // it leaves the curved water surface (Snell, n = 1.333) and travels on
    // to the scene behind. Where the surface is steeper than the critical
    // angle (48.6°) the light is totally internally reflected and you see the
    // dim room behind you instead: that is the dark rim of a real drop.
    // `a`: the cap's base half-width; `rho`: how far this point is from its
    // middle; `axis`: unit direction from the middle (outwards).
    var a: f32;
    var rho: f32;
    var axis: vec2<f32>;
    var contact: f32;
    if (onTrail > 0.5) {
        // A trail is a half-cylinder of thin film: curved across only.
        a = max(trailW, 0.3);
        rho = clamp(abs(trailNx) * a, 0.0, a);
        axis = vec2(select(-1.0, 1.0, trailNx >= 0.0), 0.0);
        contact = 0.61;                                   // ~35°: a thin film
    } else {
        a = max(radius, 0.3);
        rho = clamp(a + dist, 0.0, a);                    // dist < 0 inside
        let rel = (p - centre) * vec2(1.0, 1.0 / max(stretch, 0.2));
        axis = rel / max(length(rel), 1e-4);
        contact = 0.96;                                   // ~55°: rain on window glass
    }
    let sphereR = a / sin(contact);
    let nz = sqrt(max(sphereR * sphereR - rho * rho, 0.0)) / sphereR;
    // Outward normal of the water surface (z: away from the viewer).
    let normal = normalize(vec3(axis * (rho / sphereR), nz));
    // Refract the view ray (0, 0, 1) from water into air.
    let eta = 1.333;
    let cosI = normal.z;
    let k = 1.0 - eta * eta * (1.0 - cosI * cosI);
    // Fresnel (Schlick) for how much reflects back; all of it past the
    // critical angle.
    let f0 = pow((eta - 1.0) / (eta + 1.0), 2.0);
    var reflect = 1.0;
    var src = p;
    if (k > 0.0) {
        let cosT = sqrt(k);
        reflect = f0 + (1.0 - f0) * pow(1.0 - cosT, 5.0);
        let t = eta * vec3(0.0, 0.0, 1.0) - (eta * cosI - cosT) * normal;
        // Where the ray meets the scene, SCENE_DEPTH points behind the glass.
        src = p + t.xy / max(t.z, 0.05) * SCENE_DEPTH;
    }
    let seen = scene(src, sizePts);
    let seenA = seen.a;
    // What reflects back is the room behind the viewer: dark at night; by
    // day lit by the window, about half as bright as the sky outside.
    let room = mix(vec3(0.03, 0.035, 0.05), behind.rgb * 0.55 + vec3(0.03), daylight);
    let col = seen.rgb * (1.0 - reflect) + room * reflect;
    let alpha = max(seenA, behind.a);
    let water = vec4(min(col, vec3(1.0)) * alpha, alpha);
    return mix(behind, water, cover);
}

@fragment
fn fs(@builtin(position) fc: vec4<f32>) -> @location(0) vec4<f32> {
    let ppp = max(u.a.z, 0.0001);
    let sizePts = u.a.xy / ppp;
    let p = fc.xy / ppp;
    let px = 1.0 / ppp;
    let daylight = clamp(u.b.z, 0.0, 1.0);
    // Back to front: the world through the wet window, then what's printed on
    // the glass (drops are on the outside, so they never bend it), then the
    // glass pills lying on the window, bending everything behind them.
    let window = over(face(p, sizePts), waterAt(p, sizePts, px, daylight));
    return softPills(p, sizePts, pillShadows(p, window, daylight), px, daylight);
}
