-- Rain on the card's glass: drops that land, grow, merge and drain,
-- refracting everything behind them (sky, clouds and text).
--
-- The card's contents are the "Weather Scene" artboard. This script draws it
-- (with the same view model, so the card's data and animations run in it)
-- into an offscreen canvas, then glass.wgsl draws that image with the water
-- on top, and the details row's pills as liquid glass. With neither, the
-- scene is drawn straight through.
--
-- The water is simulated here, as physically as is practical (1 point of the
-- card ≈ 0.25 mm of glass); glass.wgsl only draws it.
--
-- - Pinning. Surface tension along a drop's contact edge holds it (contact
--   angle hysteresis): a force growing with its width, ∝ r. Gravity grows
--   with its volume, ∝ r³. A drop slides once r³ outweighs the pinning.
-- - The glass isn't uniform: pinning varies from spot to spot (a fixed noise
--   field: dirt, roughness). Sliding drops brake and stop where it is
--   strong, and drift sideways towards where it is weak: that is where
--   stick-slip and wandering paths come from.
-- - Wet glass pins much less: a drop near an earlier trail is pulled into it
--   and follows it.
-- - Speed comes from viscous drag: terminal speed ∝ r² × how far gravity
--   exceeds pinning; drops speed up and brake with inertia.
-- - A moving drop leaves a film behind (losing volume with the distance it
--   travels), which breaks into beads at regular spacing (Rayleigh-Plateau,
--   about 9 trail widths apart). Beads are drops in their own right.
-- - Rain lands on the glass and on drops (∝ their area, r²) and feeds them.
-- - Touching drops merge, conserving volume and momentum (a runner slows
--   when it swallows a resting drop), and the result wobbles and settles.
--   Real coalescence takes milliseconds; it's drawn over ~0.3 s so it reads.
-- - Not physical, on purpose: so the glass always clears in the end, a
--   drop's grip fades over a few minutes and a drop that has outlasted it
--   creeps off at a minimum pace (real tiny drops would wait to evaporate).
-- - The trails are recorded segment by segment along the real paths and
--   dry over time, each drop's at its own pace.

type Glass = {
    scene: Input<Artboard>,
    rain: Input<number>,
    pour: Input<number>,
    daylight: Input<number>,
    pills: Input<number>,  -- 1 while the details row (its glass pills) shows

    context: Context?,
    instance: Artboard?,
    size: Vector,
    scale: number,
    sceneCanvas: Canvas?,  -- the world behind the window
    faceCanvas: Canvas?,   -- what's on the glass: text, icons, the pills' contents
    -- Weather.layerMode: which part of Weather Scene draws (0 all, 1 the
    -- world, 2 the glass's contents).
    layerMode: Property<number>?,
    -- A live clock for previews (where nothing outside updates the file):
    -- when Weather.clockPattern is set, dateTime is kept current from the
    -- real time. The card leaves it empty and writes dateTime itself.
    clock: ClockSetup?,
    clockWait: number,
    gpu: GPUCanvas?,
    pipeline: GPUPipeline?,
    ubo: GPUBuffer?,
    bind: GPUBindGroup?,
    gpuSampler: GPUSampler?,
    drawSampler: ImageSampler,
    uniforms: buffer,
    time: number,
    drops: { Drop },
    segs: { Seg },
    pillRects: { PillRect },  -- the pills this frame (points), for drops and the shader
    spawnDebt: number,
    haze: number,
    -- The scene's own scripts (the cloud shader) must draw normally once
    -- before they can draw offscreen, or that image is a missing texture.
    warmup: number,
}

type Drop = {
    x: number,
    y: number,
    r: number,
    vx: number,
    vy: number,
    moving: boolean,
    seed: number,
    age: number,
    pin: number,       -- this drop's own pinning (contact angles differ)
    into: Drop?,       -- the drop it is pouring into while merging
    wob: number,       -- wobble left by a merge
    wobPhase: number,
    lastX: number,     -- where its trail was last recorded
    lastY: number,
    beadIn: number,    -- distance to travel before the next bead
    trailLife: number, -- seconds its trail takes to dry
}

type ClockSetup = {
    pattern: Property<string>,
    offset: Property<number>,
    names: Property<string>,
    hour12: Property<number>,
    out: Property<string>,
}

type PillRect = { x: number, y: number, w: number, h: number }

type Seg = {
    x0: number, y0: number, x1: number, y1: number,
    w: number, born: number, life: number, seed: number,
}

local MAX_DROPS = 96
local MAX_SEGS = 96
-- Header (3 vec4) + 2 vec4 per drop + 2 vec4 per trail segment.
-- Header (3 vec4) + 4 pill rects + 1 pill meta, then drops and segments.
local PILLS_AT = 48
local DROPS_AT = PILLS_AT + 5 * 16
local UNIFORM_BYTES = DROPS_AT + MAX_DROPS * 32 + MAX_SEGS * 32
-- The details row's glass pills (names of their boxes in Weather Scene).
local PILL_NAMES = { 'Wind Item', 'Humidity Item', 'Pressure Item', 'UV Item' }
local PILL_HEIGHT = 26


-- Radius (points) at which an average drop's weight matches its pinning.
local CRITICAL_R = 4.3
-- Terminal speed (points/s) = SPEED × r² × excess.
local SPEED = 3.2
-- Film left behind per point travelled, as volume per (trail width).
local FILM = 0.05
-- Seconds for the grip to weaken to its floor (keeps the glass clearing).
local GRIP_FADE = 240

local function renderScale(self: Glass): number
    return math.clamp(self.scale, 1, 3)
end

local function rand(): number
    return math.random()
end

-- Value noise for the pinning field (deterministic over the glass).
local function hash2(ix: number, iy: number): number
    local h = math.sin(ix * 127.1 + iy * 311.7) * 43758.5453
    return h - math.floor(h)
end

local function vnoise(x: number, y: number): number
    local ix = math.floor(x)
    local iy = math.floor(y)
    local fx = x - ix
    local fy = y - iy
    fx = fx * fx * (3 - 2 * fx)
    fy = fy * fy * (3 - 2 * fy)
    local a = hash2(ix, iy)
    local b = hash2(ix + 1, iy)
    local c = hash2(ix, iy + 1)
    local d = hash2(ix + 1, iy + 1)
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
end

-- How strongly the glass pins here (≈ 0.6 .. 1.4).
local function pinField(x: number, y: number): number
    return 0.6 + 0.55 * vnoise(x / 9, y / 9) + 0.25 * vnoise(x / 3.5 + 17, y / 3.5 + 5)
end

local function ensureInstance(self: Glass)
    if self.instance ~= nil or self.context == nil then
        return
    end
    local vm = self.context:viewModel()
    if vm == nil then
        return
    end
    self.instance = self.scene:instance(vm)
    self.layerMode = vm:getNumber('layerMode')
    local pattern = vm:getString('clockPattern')
    local offset = vm:getNumber('clockOffset')
    local names = vm:getString('clockNames')
    local hour12 = vm:getNumber('clockHour12')
    local out = vm:getString('dateTime')
    if pattern and offset and names and hour12 and out then
        self.clock = { pattern = pattern, offset = offset, names = names, hour12 = hour12, out = out }
    end
end

-- Show one layer of Weather Scene (0 all, 1 world, 2 glass contents) and let
-- its bindings catch up before it's drawn.
local function showLayer(self: Glass, mode: number)
    local lm = self.layerMode
    local inst = self.instance
    if lm == nil or inst == nil or lm.value == mode then
        return
    end
    lm.value = mode
    inst:advance(0)
end

local function drawInto(inst: Artboard, canvas: Canvas, s: number)
    local r = canvas:beginFrame()
    r:save()
    r:transform(Mat2D.withScale(s, s))
    inst:draw(r)
    r:restore()
    canvas:endFrame()
end

local function layoutInstance(self: Glass)
    local inst = self.instance
    if inst ~= nil and self.size.x > 0 and self.size.y > 0 then
        inst.width = self.size.x
        inst.height = self.size.y
    end
end

local function init(self: Glass, context: Context): boolean
    self.context = context
    ensureInstance(self)
    local shader = context:shader('glass')
    if shader == nil then
        context.log('glass: shader asset "glass" not found')
        return true
    end
    local gpu = context:gpuCanvas()
    self.gpu = gpu
    self.pipeline = GPUPipeline.new({
        vertex = { module = shader, entryPoint = 'vs' },
        fragment = { module = shader, entryPoint = 'fs' },
        vertexLayout = {},
        colorTargets = { { format = gpu.format } },
        topology = 'triangle-list',
    })
    self.ubo = GPUBuffer.new({ size = UNIFORM_BYTES, usage = 'uniform' })
    self.gpuSampler = GPUSampler.new({ min = 'linear', mag = 'linear', mipmap = 'nearest' })
    return true
end

local function resizeTargets(self: Glass)
    local w = math.max(1, math.ceil(self.size.x * renderScale(self)))
    local h = math.max(1, math.ceil(self.size.y * renderScale(self)))
    local ctx = self.context
    if ctx == nil then
        return
    end
    local sc = self.sceneCanvas
    if sc == nil then
        self.sceneCanvas = ctx:canvas({ width = w, height = h })
    elseif sc.width ~= w or sc.height ~= h then
        sc:resize(w, h)
    end
    local fc = self.faceCanvas
    if fc == nil then
        self.faceCanvas = ctx:canvas({ width = w, height = h })
    elseif fc.width ~= w or fc.height ~= h then
        fc:resize(w, h)
    end
    local gpu = self.gpu
    if gpu ~= nil and (gpu.width ~= w or gpu.height ~= h) then
        gpu:resize(w, h)
    end
    self.bind = nil
end

local function resize(self: Glass, size: Vector, scale: number)
    self.size = size
    self.scale = scale
    layoutInstance(self)
    resizeTargets(self)
end

local function newDrop(x: number, y: number, r: number): Drop
    return {
        x = x,
        y = y,
        r = r,
        vx = 0,
        vy = 0,
        moving = false,
        seed = rand() * 1000,
        age = 0,
        pin = 0.8 + 0.4 * rand(),
        into = nil,
        wob = 0,
        wobPhase = 0,
        lastX = x,
        lastY = y,
        beadIn = 0,
        -- Trails differ a lot: most dry within seconds, a few linger.
        trailLife = 1.5 + 22 * rand() ^ 2.2,
    }
end

-- The settled film's half-width (sets film loss and bead spacing).
local function trailWidth(d: Drop): number
    return 0.3 * d.r
end

-- Freshly laid water right behind the head is much wider (about two thirds
-- of the drop); it narrows to trailWidth as it drains (glass.wgsl narrows
-- each segment with its age).
local function freshWidth(d: Drop): number
    return 0.8 * d.r
end

-- How far gravity exceeds pinning for drop d where it is (> 0: it slides).
local function excess(self: Glass, d: Drop): number
    local wet = 1.0
    for _, s in self.segs do
        local minY = math.min(s.y0, s.y1) - 2
        local maxY = math.max(s.y0, s.y1) + 2
        if d.y >= minY and d.y <= maxY and math.abs((s.x0 + s.x1) * 0.5 - d.x) < s.w + d.r then
            wet = 0.55
            break
        end
    end
    local grip = math.max(0, 1 - d.age / GRIP_FADE)
    local hold = d.pin * pinField(d.x, d.y) * wet * grip * (CRITICAL_R / d.r) ^ 2
    return 1 - hold
end

-- Lateral pull: towards weaker pinning, and into a wet trail just below.
local function lateral(self: Glass, d: Drop): number
    local e = 1.5
    local grad = (pinField(d.x + e, d.y + 2) - pinField(d.x - e, d.y + 2)) / (2 * e)
    local pull = -grad * 30
    local best = 8
    for _, s in self.segs do
        local top = math.min(s.y0, s.y1)
        if top > d.y and top < d.y + 18 then
            local dx = (s.x0 + s.x1) * 0.5 - d.x
            if math.abs(dx) < math.abs(best) then
                best = dx
            end
        end
    end
    if math.abs(best) < 8 then
        pull += best * 3
    end
    return pull
end

local function pushSeg(self: Glass, d: Drop)
    local segs = self.segs
    if #segs >= MAX_SEGS then
        table.remove(segs, 1)
    end
    table.insert(segs, {
        x0 = d.lastX, y0 = d.lastY, x1 = d.x, y1 = d.y,
        w = freshWidth(d), born = self.time, life = d.trailLife, seed = d.seed,
    })
    d.lastX = d.x
    d.lastY = d.y
end

-- ---- the pills as ridges on the glass -----------------------------------------
-- Each pill stands up from the window like a low ridge. A drop running down
-- into one is held at its rim and slides along it: slowly sideways along the
-- flat top, faster as the rounded end curves down, then round the end; past
-- the pill's widest point gravity pulls it clear and it falls on. Drops that
-- land on a pill run down across its face and off as normal.

-- Signed distance to a pill (negative inside).
local function pillDist(x: number, y: number, p: PillRect): number
    local hw = p.w * 0.5
    local hh = p.h * 0.5
    local qx = math.abs(x - (p.x + hw)) - hw + hh
    local qy = math.abs(y - (p.y + hh)) - hh + hh
    local ox = math.max(qx, 0)
    local oy = math.max(qy, 0)
    return math.sqrt(ox * ox + oy * oy) + math.min(math.max(qx, qy), 0) - hh
end

-- The pill the point is nearest the outside of, its distance and outward normal.
local function nearestPill(self: Glass, x: number, y: number): (PillRect?, number, number, number)
    local best: PillRect? = nil
    local bd = math.huge
    for _, p in self.pillRects do
        local dd = pillDist(x, y, p)
        if dd < bd then
            bd = dd
            best = p
        end
    end
    if best == nil then
        return nil, math.huge, 0, 0
    end
    local e = 0.5
    local nx = pillDist(x + e, y, best) - pillDist(x - e, y, best)
    local ny = pillDist(x, y + e, best) - pillDist(x, y - e, best)
    local l = math.max(math.sqrt(nx * nx + ny * ny), 1e-4)
    return best, bd, nx / l, ny / l
end

-- Moves drop d by (sx, sy), sliding along any pill rim it runs into instead
-- of crossing it. A drop already on a pill (it landed there) moves freely.
local function stepAroundPills(self: Glass, d: Drop, sx: number, sy: number)
    local p, dist0 = nearestPill(self, d.x, d.y)
    -- Its edge rests against the rim: the centre stays this far outside.
    local contact = d.r * 0.55
    if p == nil or dist0 < 0 then
        d.x += sx
        d.y += sy
        return
    end
    local _, dist1, nx, ny = nearestPill(self, d.x + sx, d.y + sy)
    if dist1 >= contact then
        d.x += sx
        d.y += sy
        return
    end
    -- Along the rim, downhill; on the flat top, towards the nearer end.
    local tx = -ny
    local ty = nx
    if ty < 0 or (math.abs(ty) < 0.05 and tx * (d.x - ((p :: PillRect).x + (p :: PillRect).w * 0.5)) < 0) then
        tx = -tx
        ty = -ty
    end
    local len = math.sqrt(sx * sx + sy * sy)
    -- Gravity's share along the rim, with a slow drift along the flat top.
    local along = len * math.max(ty, 0.18)
    d.x += tx * along
    d.y += ty * along
    -- Back out to the rim.
    local _, dist2, mx, my = nearestPill(self, d.x, d.y)
    if dist2 < contact then
        d.x += mx * (contact - dist2)
        d.y += my * (contact - dist2)
    end
end

local function simulate(self: Glass, dt: number)
    local drops = self.drops
    local wet = math.clamp(self.rain, 0, 1) * (0.7 + 0.6 * math.clamp(self.pour, 0, 1))
    local w = self.size.x
    local h = self.size.y

    -- Rain landing: new drops (small ones far more often), and rain falling
    -- on drops already there (in proportion to their area).
    self.spawnDebt += dt * wet * 9
    while self.spawnDebt >= 1 do
        self.spawnDebt -= 1
        if #drops < MAX_DROPS then
            table.insert(drops, newDrop(rand() * w, rand() * h, 0.7 + 2.6 * rand() ^ 1.8))
        end
    end
    -- Once it stops raining the glass clears in well under a minute: the
    -- haze thins and every drop's grip weakens fast (see `ageRate`).
    self.haze = math.clamp(self.haze + dt * (wet * 0.5 - 0.04), 0, 1)
    local ageRate = if wet > 0.05 then 1 else 7

    local added = {}
    for _, d in drops do
        d.age += dt * ageRate
        if d.into == nil then
            local feed = dt * wet * 0.18 * d.r * d.r * (0.6 + 0.8 * ((d.seed * 0.71) % 1))
            d.r = (d.r ^ 3 + feed) ^ (1 / 3)
            local ex = excess(self, d)
            if not d.moving then
                if ex > 0.04 then
                    d.moving = true
                    d.lastX = d.x
                    d.lastY = d.y
                    d.beadIn = 9 * trailWidth(d) * (0.7 + 0.6 * rand())
                end
            else
                if ex > 0 then
                    local vt = math.min(SPEED * d.r * d.r * ex, 140)
                    -- Not physical: a drop that has outlasted its grip creeps
                    -- off at a minimum pace, so the glass always clears.
                    vt = math.max(vt, 8 * math.clamp(d.age / GRIP_FADE - 0.8, 0, 1))
                    d.vy += (vt - d.vy) * math.min(1, dt * 8)
                else
                    -- Strong pinning here: it brakes and may stop.
                    d.vy -= 260 * dt
                end
                if d.vy <= 0 then
                    d.vy = 0
                    d.vx = 0
                    d.moving = false
                    pushSeg(self, d)
                else
                    d.vx = math.clamp(lateral(self, d), -0.45 * d.vy, 0.45 * d.vy)
                    local step = d.vy * dt
                    stepAroundPills(self, d, d.vx * dt, step)
                    -- The film left behind costs volume; it is thinner the
                    -- slower the drop (Landau-Levich: thickness ∝ speed^⅔).
                    local tw = trailWidth(d)
                    local film = FILM * tw * step * math.min((d.vy / 30) ^ (2 / 3), 1.5)
                    d.r = math.max(math.max(d.r ^ 3 - film, 0.2) ^ (1 / 3), 0.6)
                    -- The film breaks into beads at regular spacing.
                    d.beadIn -= step
                    if d.beadIn <= 0 then
                        -- Only a drop big enough to leave a real film sheds
                        -- beads; a bead was part of it, so it is as old.
                        local br = 0.55 * tw * (0.7 + 0.5 * rand())
                        if d.r > 2.1 and d.r ^ 3 - br ^ 3 > 0.5 then
                            d.r = (d.r ^ 3 - br ^ 3) ^ (1 / 3)
                            local bead = newDrop(d.x + (rand() - 0.5) * tw, d.y - d.r * 1.3, br)
                            bead.age = d.age
                            table.insert(added, bead)
                        end
                        d.beadIn = 12 * tw * (0.7 + 0.6 * rand())
                    end
                    if math.abs(d.x - d.lastX) + math.abs(d.y - d.lastY) > 5 then
                        pushSeg(self, d)
                    end
                end
            end
        end
        -- Wobble left by a merge dies down.
        d.wobPhase += dt * 6.2832 * (8 + 14 / math.max(d.r, 0.6))
        d.wob *= math.exp(-dt * 5)
    end
    for _, b in added do
        if #drops < MAX_DROPS then
            table.insert(drops, b)
        end
    end

    -- Touching drops start to merge: the smaller (or the resting one a runner
    -- hits) pours into the other.
    for i = 1, #drops do
        local a = drops[i]
        if a.into == nil then
            for j = i + 1, #drops do
                local b = drops[j]
                if b.into == nil and a.into == nil then
                    local dx = a.x - b.x
                    local dy = a.y - b.y
                    local reach = (a.r + b.r) * 0.95
                    if dx * dx + dy * dy < reach * reach then
                        local keep = a
                        local gone = b
                        if (b.moving and not a.moving) or (b.moving == a.moving and b.r > a.r) then
                            keep = b
                            gone = a
                        end
                        gone.into = keep
                    end
                end
            end
        end
    end
    for k = #drops, 1, -1 do
        local g = drops[k]
        local into = g.into
        if into ~= nil then
            local rate = math.min(1, dt * (14 / math.max(g.r, 0.8)))
            local moved = g.r ^ 3 * rate
            g.x += (into.x - g.x) * rate * 1.5
            g.y += (into.y - g.y) * rate * 1.5
            g.r = math.max(g.r ^ 3 - moved, 0) ^ (1 / 3)
            local v0 = into.r ^ 3
            local total = v0 + moved
            -- Momentum: the receiving drop's speed is shared with what it gains.
            into.vy = (into.vy * v0 + g.vy * moved) / total
            into.vx = (into.vx * v0 + g.vx * moved) / total
            if not into.moving then
                into.x = (into.x * v0 + g.x * moved) / total
                into.y = (into.y * v0 + g.y * moved) / total
                into.lastX = into.x
                into.lastY = into.y
            end
            into.r = total ^ (1 / 3)
            into.wob = math.min(0.35, into.wob + moved / total * 1.2)
            if g.r < 0.35 then
                table.remove(drops, k)
            end
        end
    end
    local alive = {}
    for _, d in drops do
        alive[d] = true
    end
    for _, d in drops do
        if d.into ~= nil and not alive[d.into :: Drop] then
            d.into = nil
        end
    end

    -- Drained off the bottom; trails dried.
    for k = #drops, 1, -1 do
        if drops[k].y - drops[k].r > h + 4 then
            table.remove(drops, k)
        end
    end
    local segs = self.segs
    for k = #segs, 1, -1 do
        if wet <= 0.05 then
            -- No rain: trails dry faster too.
            segs[k].born -= dt * 2
        end
        if self.time - segs[k].born > segs[k].life then
            table.remove(segs, k)
        end
    end
end

local function split(text: string, sep: string): { string }
    local parts = {}
    for piece in string.gmatch(text .. sep, '(.-)' .. sep) do
        table.insert(parts, piece)
    end
    return parts
end

-- Fills the clock pattern with the location's current local time:
-- {w} weekday, {d} day, {M} month name, {h} hour, {m} minute, {p} AM / PM.
local function tickClock(self: Glass)
    local c = self.clock
    if c == nil or c.pattern.value == '' then
        return
    end
    local t = os.date('!*t', os.time() + c.offset.value * 60) :: any
    local groups = split(c.names.value, ';')
    local weekdays = split(groups[1] or '', '|')
    local months = split(groups[2] or '', '|')
    local periods = split(groups[3] or 'AM|PM', '|')
    local hour = t.hour
    local period = periods[if hour < 12 then 1 else 2] or ''
    if c.hour12.value > 0.5 then
        hour = hour % 12
        if hour == 0 then
            hour = 12
        end
    end
    local text = c.pattern.value
    text = string.gsub(text, '{w}', weekdays[t.wday] or '')
    text = string.gsub(text, '{M}', months[t.month] or '')
    text = string.gsub(text, '{d}', tostring(t.day))
    text = string.gsub(text, '{h}', tostring(hour))
    text = string.gsub(text, '{m}', string.format('%02d', t.min))
    text = string.gsub(text, '{p}', period)
    if c.out.value ~= text then
        c.out.value = text
    end
end

-- Where the details row's pills are now (points).
local function readPills(self: Glass)
    local rects = {}
    local inst = self.instance
    if inst ~= nil and self.pills > 0.5 then
        for _, name in PILL_NAMES do
            local node = inst:node(name)
            -- The pill hugs its contents; a marker on its right edge gives its width.
            local finish = inst:node(name .. ' End')
            if node ~= nil and finish ~= nil then
                local m = node.worldTransform
                table.insert(rects, { x = m.tx, y = m.ty, w = math.max(finish.worldTransform.tx - m.tx, 0), h = PILL_HEIGHT })
            end
        end
    end
    self.pillRects = rects
end

local function advance(self: Glass, seconds: number): boolean
    local dt = math.min(seconds, 0.1)
    ensureInstance(self)
    layoutInstance(self)
    local inst = self.instance
    if inst ~= nil then
        inst:advance(seconds)
    end
    self.time += dt
    self.clockWait -= seconds
    if self.clockWait <= 0 then
        self.clockWait = 2
        tickClock(self)
    end
    readPills(self)
    if self.size.x > 0 then
        simulate(self, dt)
    end
    return true
end

local function writeUniforms(self: Glass)
    local data = self.uniforms
    local s = renderScale(self)
    local gpu = self.gpu :: GPUCanvas
    -- The shader finds nearby entries by binary search, so both lists are
    -- written sorted by x.
    local drops = table.clone(self.drops)
    table.sort(drops, function(a: Drop, b: Drop): boolean return a.x < b.x end)
    local segs = table.clone(self.segs)
    table.sort(segs, function(a: Seg, b: Seg): boolean return (a.x0 + a.x1) < (b.x0 + b.x1) end)

    buffer.writef32(data, 0, gpu.width)
    buffer.writef32(data, 4, gpu.height)
    buffer.writef32(data, 8, s)
    buffer.writef32(data, 12, self.time % 600)
    buffer.writef32(data, 16, math.clamp(self.rain, 0, 1))
    buffer.writef32(data, 20, math.clamp(self.pour, 0, 1))
    buffer.writef32(data, 24, math.clamp(self.daylight, 0, 1))
    buffer.writef32(data, 28, #drops)
    buffer.writef32(data, 32, 1)
    buffer.writef32(data, 36, 1)
    buffer.writef32(data, 40, self.haze)
    buffer.writef32(data, 44, #segs)
    -- Pill rectangles (points): x, y, width, height.
    local shown = 0
    for k = 1, #PILL_NAMES do
        local o = PILLS_AT + (k - 1) * 16
        local p = self.pillRects[k]
        if p ~= nil then
            buffer.writef32(data, o, p.x)
            buffer.writef32(data, o + 4, p.y)
            buffer.writef32(data, o + 8, p.w)
            buffer.writef32(data, o + 12, p.h)
            shown += 1
        else
            for b = 0, 12, 4 do
                buffer.writef32(data, o + b, 0)
            end
        end
    end
    buffer.writef32(data, PILLS_AT + 64, shown)
    buffer.writef32(data, PILLS_AT + 68, 0)
    buffer.writef32(data, PILLS_AT + 72, 0)
    buffer.writef32(data, PILLS_AT + 76, 0)
    for k = 1, MAX_DROPS do
        local o = DROPS_AT + (k - 1) * 32
        local d = drops[k]
        if d ~= nil then
            -- Shape: big resting drops sag; moving ones stretch with speed;
            -- a merge leaves a wobble.
            local stretch = (1 + 0.025 * d.r + (if d.moving then 0.25 + math.min(d.vy / 40, 0.5) else 0)) * (1 + d.wob * math.sin(d.wobPhase) * 0.5)
            buffer.writef32(data, o, d.x)
            buffer.writef32(data, o + 4, d.y)
            buffer.writef32(data, o + 8, d.r)
            buffer.writef32(data, o + 12, stretch)
            -- The live end of its trail: from the last recorded point to it.
            buffer.writef32(data, o + 16, d.lastX)
            buffer.writef32(data, o + 20, d.lastY)
            buffer.writef32(data, o + 24, d.seed)
            buffer.writef32(data, o + 28, if d.moving then freshWidth(d) else 0)
        else
            for b = 0, 28, 4 do
                buffer.writef32(data, o + b, 0)
            end
        end
    end
    local base = DROPS_AT + MAX_DROPS * 32
    for k = 1, MAX_SEGS do
        local o = base + (k - 1) * 32
        local g = segs[k]
        if g ~= nil then
            buffer.writef32(data, o, g.x0)
            buffer.writef32(data, o + 4, g.y0)
            buffer.writef32(data, o + 8, g.x1)
            buffer.writef32(data, o + 12, g.y1)
            buffer.writef32(data, o + 16, g.w)
            buffer.writef32(data, o + 20, math.clamp((self.time - g.born) / g.life, 0, 1))
            buffer.writef32(data, o + 24, g.seed)
            buffer.writef32(data, o + 28, self.time - g.born)
        else
            for b = 0, 28, 4 do
                buffer.writef32(data, o + b, 0)
            end
        end
    end
    (self.ubo :: GPUBuffer):write(data)
end

local function draw(self: Glass, renderer: Renderer)
    local inst = self.instance
    if inst == nil then
        return
    end
    -- The glass pass runs for the liquid-glass pills and for water.
    local wetGlass = self.pills > 0.5 or self.rain > 0.01 or #self.drops > 0 or #self.segs > 0 or self.haze > 0.01
    local sc = self.sceneCanvas
    local fc = self.faceCanvas
    local gpu = self.gpu
    local pipeline = self.pipeline
    if not wetGlass or sc == nil or fc == nil or gpu == nil or pipeline == nil or gpu.width < 1 or self.warmup < 1 then
        showLayer(self, 0)
        inst:draw(renderer)
        self.warmup += 1
        return
    end
    local s = renderScale(self)

    -- 1. The world behind the window, and what's on the glass, each into its
    --    own offscreen canvas.
    showLayer(self, 1)
    drawInto(inst, sc, s)
    showLayer(self, 2)
    drawInto(inst, fc, s)

    -- 2. The glass: the scene with the water refracting it.
    if self.bind == nil then
        self.bind = GPUBindGroup.new({
            layout = pipeline:getBindGroupLayout(0),
            ubos = { { slot = 0, buffer = self.ubo :: GPUBuffer } },
            textures = { { slot = 1, view = sc.image:view() }, { slot = 2, view = fc.image:view() } },
            samplers = { { slot = 3, sampler = self.gpuSampler :: GPUSampler } },
        })
    end
    writeUniforms(self)
    local pass = gpu:beginRenderPass({
        color = { { loadOp = 'clear', storeOp = 'store', clearColor = { 0, 0, 0, 0 } } },
        label = 'weather glass',
    })
    pass:setPipeline(pipeline)
    pass:setBindGroup(0, self.bind :: GPUBindGroup)
    pass:draw(3)
    pass:finish()

    renderer:save()
    renderer:transform(Mat2D.withScale(1 / s, 1 / s))
    renderer:drawImage(gpu.image, self.drawSampler, 'srcOver', 1)
    renderer:restore()
end

return function(context: Context): Layout<Glass>
    return {
        scene = late(),
        rain = 0,
        pour = 0,
        daylight = 1,
        pills = 1,

        context = nil,
        instance = nil,
        size = Vector.xy(0, 0),
        scale = 1,
        sceneCanvas = nil,
        faceCanvas = nil,
        layerMode = nil,
        clock = nil,
        clockWait = 0,
        gpu = nil,
        pipeline = nil,
        ubo = nil,
        bind = nil,
        gpuSampler = nil,
        drawSampler = ImageSampler('clamp', 'clamp', 'bilinear'),
        uniforms = buffer.create(UNIFORM_BYTES),
        time = 0,
        drops = {},
        segs = {},
        pillRects = {},
        spawnDebt = 0,
        haze = 0,
        warmup = 0,

        init = init,
        resize = resize,
        advance = advance,
        draw = draw,
    }
end
