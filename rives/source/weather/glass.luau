-- Rain on the card's glass: drops that land, grow, merge, break loose and
-- slide, refracting everything behind them (sky, clouds and text).
--
-- The card's contents are the "Weather Scene" artboard. This script draws it
-- (with the same view model, so the card's data and animations run in it)
-- into an offscreen canvas, then glass.wgsl draws that image with the water
-- on top: each drop a little lens showing the scene behind it upside down.
-- With no rain the scene is drawn straight through, at no extra cost.
--
-- The drops are simulated here (glass.wgsl only draws them):
-- - new drops land at random, small ones far more often than big ones;
-- - drops that touch merge into one, keeping their total volume;
-- - a drop heavy enough breaks loose and slides down in fits and starts,
--   swallowing the drops in its way and leaving a wet trail that dries;
-- - rain keeps feeding the drops on the glass, and each one's grip weakens
--   with time, so every drop drains sooner or later (big ones soon, small
--   stubborn ones much later, creeping slowly); none just vanishes;
-- - the fine haze builds up in rain and thins out slowly after it.

type Glass = {
    scene: Input<Artboard>,
    rain: Input<number>,
    pour: Input<number>,
    daylight: Input<number>,

    context: Context?,
    instance: Artboard?,
    size: Vector,
    scale: number,
    sceneCanvas: Canvas?,
    gpu: GPUCanvas?,
    pipeline: GPUPipeline?,
    ubo: GPUBuffer?,
    bind: GPUBindGroup?,
    boundView: any,
    gpuSampler: GPUSampler?,
    drawSampler: ImageSampler,
    uniforms: buffer,
    time: number,
    drops: { Drop },
    spawnDebt: number,
    haze: number,
    -- Frames drawn straight through so far: the scene's own scripts (the
    -- cloud shader) must draw normally once before they can draw offscreen,
    -- or the offscreen image comes out as a missing texture.
    warmup: number,
}

type Drop = {
    x: number,
    y: number,
    r: number,
    vy: number,
    sliding: boolean,
    stuck: number,     -- seconds left before a sliding drop moves again
    trailTop: number,  -- y where the wet trail above it starts
    trailX: number,    -- x where the trail starts
    seed: number,
    age: number,       -- seconds on the glass
    grip: number,      -- radius at which it lets go, when new (weakens with age)
    gain: number,      -- how fast landing rain feeds it (area per second)
    trailDry: number,  -- how fast its trail dries from the top (points per second)
    trailMax: number,  -- the longest its trail gets (points)
    into: Drop?,       -- the drop it is flowing into while merging
}

local MAX_DROPS = 96
-- Header (3 vec4) + 2 vec4 per drop.
local UNIFORM_BYTES = 48 + MAX_DROPS * 32

-- The offscreen canvas the scene is drawn into (see resizeTargets).
local SCENE_CANVAS_W = 2048
local SCENE_CANVAS_H = 1024

local function renderScale(self: Glass): number
    -- At most 3x, and never past the offscreen canvas.
    local fit = math.min(SCENE_CANVAS_W / math.max(self.size.x, 1), SCENE_CANVAS_H / math.max(self.size.y, 1))
    return math.clamp(math.min(self.scale, fit), 1, 3)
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

-- The offscreen canvas the scene is drawn into is made once, big enough for
-- any card, and the scene uses its top-left part: a canvas made (or resized)
-- after the first frame came out as a missing texture.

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

local function rand(): number
    return math.random()
end

local function newDrop(self: Glass): Drop
    -- Mostly small: radius skewed towards the low end.
    local r = 0.8 + 3.0 * rand() ^ 1.6
    local x = rand() * self.size.x
    local y = rand() * self.size.y
    return {
        x = x,
        y = y,
        r = r,
        vy = 0,
        sliding = false,
        stuck = 0,
        trailTop = y,  -- no trail until it slides
        trailX = x,
        seed = rand() * 1000,
        age = 0,
        -- Some cling hard, some let go easily.
        grip = 2.4 + 2.2 * rand(),
        gain = 0.15 + 1.4 * rand() ^ 2,
        -- Trails differ a lot: mostly short stubs that dry fast, some long
        -- ones that linger.
        trailDry = 3 + 45 * rand() ^ 2,
        trailMax = 10 + 200 * rand() ^ 2.2,
    }
end

-- A sliding drop's course: it wanders around trailX in a gentle wave of its
-- own (glass.wgsl draws the trail along the same course).
local function course(d: Drop, y: number): number
    local amp = 0.8 + 3.2 * ((d.seed * 1.37) % 1)
    local freq = 0.025 + 0.06 * ((d.seed * 2.71) % 1)
    return d.trailX + amp * math.sin(y * freq + d.seed)
end

local function simulate(self: Glass, dt: number)
    local drops = self.drops
    local wet = math.clamp(self.rain, 0, 1) * (0.7 + 0.6 * math.clamp(self.pour, 0, 1))
    local h = self.size.y

    -- New drops land (when the glass is full, rain feeds the drops already
    -- there instead, below).
    self.spawnDebt += dt * wet * 9
    while self.spawnDebt >= 1 do
        self.spawnDebt -= 1
        if #drops < MAX_DROPS then
            table.insert(drops, newDrop(self))
        end
    end
    -- The fine haze builds up in rain and only slowly thins out after it.
    self.haze = math.clamp(self.haze + dt * (wet * 0.5 - 0.006), 0, 1)

    for _, d in drops do
        d.age += dt
        if d.into ~= nil then
            -- Flowing into another drop (below): nothing else to do.
        elseif d.sliding then
            if d.stuck > 0 then
                d.stuck -= dt
            else
                -- Heavier drops run faster, small ones creep; now and then
                -- the glass holds them for a moment (fits and starts).
                d.vy = 3 + math.max(d.r - 1.2, 0) ^ 1.6 * 9
                d.y += d.vy * dt
                d.x = course(d, d.y)
                -- It leaves a little water behind, but keeps going: once a
                -- drop lets go it drains off the glass.
                d.r = math.max(d.r - dt * 0.08, 1.3)
                if rand() < dt * (0.9 - math.min(d.r, 6) * 0.1) then
                    d.stuck = 0.1 + rand() * 0.9 / d.r
                end
            end
        else
            -- Rain landing on it feeds it, each drop at its own pace.
            d.r = math.sqrt(d.r * d.r + dt * wet * d.gain)
            -- Its grip weakens with time, so every drop lets go sooner or
            -- later: big ones soon, small stubborn ones much later.
            local grip = math.max(d.grip - d.age * 0.012, 0.7)
            if d.r >= grip then
                d.sliding = true
                d.trailTop = d.y
                d.trailX = d.x
                d.trailX = d.x - (course(d, d.y) - d.trailX)
                d.stuck = rand() * 0.4
            end
        end
        -- The trail behind dries from the top, each at its own pace and
        -- never longer than its own limit.
        d.trailTop = math.min(math.max(d.trailTop + dt * d.trailDry, d.y - d.trailMax), d.y)
    end

    -- Touching drops merge, gooily: the smaller (or the resting one, when a
    -- sliding drop runs into it) is drawn towards the other while its water
    -- flows across, over a fraction of a second; glass.wgsl blends them
    -- through a neck meanwhile.
    for a_i = 1, #drops do
        local a = drops[a_i]
        if a.into == nil then
            for b_i = a_i + 1, #drops do
                local b = drops[b_i]
                if b.into == nil and a.into == nil then
                    local dx = a.x - b.x
                    local dy = a.y - b.y
                    local reach = (a.r + b.r) * 0.95
                    if dx * dx + dy * dy < reach * reach then
                        local keep = a
                        local gone = b
                        if (b.sliding and not a.sliding) or (b.sliding == a.sliding and b.r > a.r) then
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
            -- Big drops take longer to pour across than small ones.
            local rate = math.min(1, dt * (9 / math.max(g.r, 0.8)))
            local moved = g.r * g.r * rate
            g.x += (into.x - g.x) * rate * 1.4
            g.y += (into.y - g.y) * rate * 1.4
            g.r = math.sqrt(math.max(g.r * g.r - moved, 0))
            -- The one taking the water settles towards it while resting.
            local total = into.r * into.r + moved
            if not into.sliding then
                into.x = (into.x * into.r * into.r + g.x * moved) / total
                into.y = (into.y * into.r * into.r + g.y * moved) / total
                into.trailX = into.x
                into.trailTop = into.y
            end
            into.r = math.sqrt(total)
            if g.r < 0.35 then
                table.remove(drops, k)
            end
        end
    end
    -- A drop whose partner has gone (drained off) stops merging.
    local alive = {}
    for _, d in drops do
        alive[d] = true
    end
    for _, d in drops do
        if d.into ~= nil and not alive[d.into :: Drop] then
            d.into = nil
        end
    end

    -- Drops that have drained off the bottom.
    for k = #drops, 1, -1 do
        local d = drops[k]
        if d.y - d.r > h + 4 then
            table.remove(drops, k)
        end
    end
end

local function advance(self: Glass, seconds: number): boolean
    local dt = math.min(seconds, 0.1)
    ensureInstance(self)
    layoutInstance(self)
    local inst = self.instance
    if inst ~= nil then
        inst:advance(seconds)
    end
    self.time = (self.time + dt) % 600
    if self.size.x > 0 then
        simulate(self, dt)
    end
    return true
end

local function writeUniforms(self: Glass)
    local data = self.uniforms
    local s = renderScale(self)
    local gpu = self.gpu :: GPUCanvas
    buffer.writef32(data, 0, gpu.width)
    buffer.writef32(data, 4, gpu.height)
    buffer.writef32(data, 8, s)
    buffer.writef32(data, 12, self.time)
    buffer.writef32(data, 16, math.clamp(self.rain, 0, 1))
    buffer.writef32(data, 20, math.clamp(self.pour, 0, 1))
    buffer.writef32(data, 24, math.clamp(self.daylight, 0, 1))
    buffer.writef32(data, 28, #self.drops)
    -- The part of the offscreen canvas the scene fills, as a fraction of it.
    buffer.writef32(data, 32, 1)
    buffer.writef32(data, 36, 1)
    buffer.writef32(data, 40, self.haze)
    buffer.writef32(data, 44, 0)
    for k = 1, MAX_DROPS do
        local o = 48 + (k - 1) * 32
        local d = self.drops[k]
        if d ~= nil then
            local fade = 1
            buffer.writef32(data, o, d.x)
            buffer.writef32(data, o + 4, d.y)
            buffer.writef32(data, o + 8, d.r * (0.6 + 0.4 * fade))
            buffer.writef32(data, o + 12, if d.sliding then 1.25 else 1.0 + 0.04 * d.r)
            buffer.writef32(data, o + 16, d.trailTop)
            buffer.writef32(data, o + 20, d.trailX)
            buffer.writef32(data, o + 24, d.seed)
            buffer.writef32(data, o + 28, fade)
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
    local raining = self.rain > 0.01 or #self.drops > 0 or self.haze > 0.01
    local sc = self.sceneCanvas
    local gpu = self.gpu
    local pipeline = self.pipeline
    if not raining or sc == nil or gpu == nil or pipeline == nil or gpu.width < 1 or self.warmup < 1 then
        inst:draw(renderer)
        self.warmup += 1
        return
    end
    local s = renderScale(self)

    -- 1. The scene into the offscreen canvas.
    local r2 = sc:beginFrame()
    r2:save()
    r2:transform(Mat2D.withScale(s, s))
    inst:draw(r2)
    r2:restore()
    sc:endFrame()

    -- 2. The glass: the scene with the water refracting it.
    local view = sc.image:view()
    if self.bind == nil then
        self.bind = GPUBindGroup.new({
            layout = pipeline:getBindGroupLayout(0),
            ubos = { { slot = 0, buffer = self.ubo :: GPUBuffer } },
            textures = { { slot = 1, view = view } },
            samplers = { { slot = 2, sampler = self.gpuSampler :: GPUSampler } },
        })
        self.boundView = view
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

        context = nil,
        instance = nil,
        size = Vector.xy(0, 0),
        scale = 1,
        sceneCanvas = nil,
        gpu = nil,
        pipeline = nil,
        ubo = nil,
        bind = nil,
        boundView = nil,
        gpuSampler = nil,
        drawSampler = ImageSampler('clamp', 'clamp', 'bilinear'),
        uniforms = buffer.create(UNIFORM_BYTES),
        time = 0,
        drops = {},
        spawnDebt = 0,
        haze = 0,
        warmup = 0,

        init = init,
        resize = resize,
        advance = advance,
        draw = draw,
    }
end
