-- Sky clouds for the weather card: runs clouds.wgsl full-size behind the text
-- and keeps time so the clouds drift left to right continuously.
--
-- coverage, darkness and night are bound in scene.rml to the weather
-- condition through eased converters, so a weather change crossfades here too.
-- wind is the provider's wind speed in km/h (-1 when unknown) and sets how
-- fast the clouds drift.

type Clouds = {
    coverage: Input<number>,
    darkness: Input<number>,
    night: Input<number>,
    morning: Input<number>,
    evening: Input<number>,
    lightning: Input<number>,
    flash: Input<number>,
    sunElevation: Input<number>,
    moonPhase: Input<number>,
    sunPath: Input<number>,
    moonPath: Input<number>,
    -- 1: overlay copy above the text, drawing only the sun's light bleed.
    overlay: Input<number>,
    rain: Input<number>,
    pour: Input<number>,
    snow: Input<number>,
    fog: Input<number>,
    -- From the provider, when it reports them (-1 otherwise): real cloud
    -- cover 0..1, high / mid cloud not hidden by low cloud 0..1, and how
    -- strongly the sky is clearing soon 0..1 (eased).
    cloudCover: Input<number>,
    highCloud: Input<number>,
    clearing: Input<number>,
    wind: Input<number>,

    canvas: GPUCanvas?,
    pipeline: GPUPipeline?,
    ubo: GPUBuffer?,
    bind: GPUBindGroup?,
    sampler: ImageSampler,
    uniforms: buffer,
    size: Vector,
    scale: number,
    -- Drift distance so far, in 'seconds at normal speed'; integrating it
    -- (rather than time × speed) means a wind change never makes clouds jump.
    drift: number,
    speed: number,
    -- Real time for falling rain / snow, wrapped every 10 minutes to keep
    -- the shader's coordinates precise.
    time: number,
    -- Rain and snow positions, integrated over time so wind changes (gusts
    -- included) bend their motion smoothly instead of shearing it.
    rainSlantNow: number,
    snowSlantNow: number,
    coverNow: number,    -- the cover shown, easing towards cloudCover
    rainTravel: number,  -- seconds of fall along the slanted path
    snowDrift: number,   -- seconds of sideways drift (× each layer's speed)
    -- Counts lightning strikes, so each one gets its own bolt; a strike is a
    -- flash after at least STRIKE_GAP seconds of darkness (its re-strikes
    -- flicker within that and keep the same bolt).
    strike: number,
    dark: number,
    -- Where the night sky dome starts (radians); the shader turns it from
    -- there in step with the moon.
    skyAngle: number,
}

local UNIFORM_BYTES = 128

-- Clouds are soft, so rendering below device resolution is invisible and
-- cheap; never go under 1 pixel per point. Up to 3 keeps the moon's edge and
-- surface sharp on high-density screens.
local MIN_SCALE = 1
local MAX_SCALE = 3

local function renderScale(self: Clouds): number
    return math.clamp(self.scale, MIN_SCALE, MAX_SCALE)
end

local function resizeCanvas(self: Clouds)
    local canvas = self.canvas
    if canvas == nil or self.size.x <= 0 or self.size.y <= 0 then
        return
    end
    local s = renderScale(self)
    local w = math.max(1, math.ceil(self.size.x * s))
    local h = math.max(1, math.ceil(self.size.y * s))
    if canvas.width ~= w or canvas.height ~= h then
        canvas:resize(w, h)
    end
end

local function init(self: Clouds, context: Context): boolean
    local shader = context:shader('clouds')
    if shader == nil then
        context.log('clouds: shader asset "clouds" not found')
        return true
    end
    local canvas = context:gpuCanvas()
    self.canvas = canvas
    local pipeline = GPUPipeline.new({
        vertex = { module = shader, entryPoint = 'vs' },
        fragment = { module = shader, entryPoint = 'fs' },
        vertexLayout = {},
        colorTargets = { { format = canvas.format } },
        topology = 'triangle-list',
    })
    self.pipeline = pipeline
    local ubo = GPUBuffer.new({ size = UNIFORM_BYTES, usage = 'uniform' })
    self.ubo = ubo
    self.bind = GPUBindGroup.new({
        layout = pipeline:getBindGroupLayout(0),
        ubos = { { slot = 0, buffer = ubo } },
    })
    resizeCanvas(self)
    return true
end

local function resize(self: Clouds, size: Vector, scale: number)
    self.size = size
    self.scale = scale
    resizeCanvas(self)
end

-- Wind (km/h) → drift speed multiplier, proportional across the whole range:
-- calm air barely drifts (0.12×), a light breeze is slow (5 km/h ≈ 0.5×),
-- a fresh breeze is brisk (30 km/h ≈ 2.2×) and a gale races (70+ km/h: 5×).
-- Unknown wind keeps the normal speed.
local CALM_SPEED = 0.12
local SPEED_PER_KMH = 0.07
local MAX_SPEED = 5

local function windFactor(wind: number): number
    if wind < 0 then
        return 1
    end
    return math.clamp(CALM_SPEED + wind * SPEED_PER_KMH, CALM_SPEED, MAX_SPEED)
end

local STRIKE_GAP = 0.3

-- Rain and snow move sideways with the air and fall at their own terminal
-- speed, so their slant is wind speed / fall speed: rain (~7 m/s) leans a
-- little and only runs diagonal in a gale; snow (~1 m/s) is driven almost
-- sideways by a modest wind. Unknown wind: a light breeze.
local RAIN_FALL = 7.0  -- m/s
local SNOW_FALL = 1.1  -- m/s

local function windMs(wind: number): number
    if wind < 0 then
        return 2
    end
    return wind / 3.6
end

local function rainSlant(wind: number): number
    return math.clamp(windMs(wind) / RAIN_FALL, 0, 2.5)
end

local function snowSlant(wind: number): number
    return math.clamp(windMs(wind) / SNOW_FALL, 0, 6)
end

local function advance(self: Clouds, seconds: number): boolean
    local dt = math.min(seconds, 0.1)
    -- Ease towards the target speed over a few seconds.
    local target = windFactor(self.wind)
    self.speed += (target - self.speed) * math.min(1, dt * 0.6)
    -- Wrap once a day: keeps coordinates well inside float precision; the one
    -- daily jump is lost in the evolving clouds.
    self.drift = (self.drift + dt * self.speed) % 86400
    self.time = (self.time + dt) % 600
    -- The real cloud cover, when reported, eased towards over ~1 s.
    if self.cloudCover >= 0 then
        self.coverNow += (math.clamp(self.cloudCover, 0, 1) - self.coverNow) * math.min(1, dt * 3)
    else
        self.coverNow = math.clamp(self.coverage, 0, 1)
    end
    -- Gusts: the wind wavers over time (smooth, from mixed sines), more so
    -- the windier it is.
    local gusty = math.clamp(windMs(self.wind) / 15, 0, 1)
    local t = self.time
    local g = (math.sin(t * 0.53) * 0.5 + math.sin(t * 1.31 + 1.7) * 0.3 + math.sin(t * 2.9 + 4.1) * 0.2)
        * (0.15 + 0.35 * gusty)
    self.rainSlantNow = rainSlant(self.wind) * (1 + g)
    self.snowSlantNow = snowSlant(self.wind) * (1 + g)
    self.rainTravel = (self.rainTravel + dt * math.sqrt(1 + self.rainSlantNow ^ 2)) % 600
    self.snowDrift = (self.snowDrift + dt * self.snowSlantNow) % 600
    if self.flash < 0.02 then
        self.dark += dt
    else
        if self.dark > STRIKE_GAP then
            self.strike = (self.strike + 1) % 10000
        end
        self.dark = 0
    end
    return true
end

local function draw(self: Clouds, renderer: Renderer)
    local canvas = self.canvas
    local pipeline = self.pipeline
    local ubo = self.ubo
    local bind = self.bind
    if canvas == nil or pipeline == nil or ubo == nil or bind == nil or canvas.width < 1 then
        return
    end
    -- The real cloud cover when the provider reports it, eased towards;
    -- otherwise the condition's typical cover.
    local coverage = math.clamp(self.coverage, 0, 1)
    if self.cloudCover >= 0 then
        coverage = self.coverNow
    end

    local s = renderScale(self)
    local data = self.uniforms
    buffer.writef32(data, 0, canvas.width)
    buffer.writef32(data, 4, canvas.height)
    buffer.writef32(data, 8, s)
    buffer.writef32(data, 12, self.drift)
    buffer.writef32(data, 16, coverage)
    buffer.writef32(data, 20, math.clamp(self.darkness, 0, 1))
    buffer.writef32(data, 24, math.clamp(self.night, 0, 1))
    buffer.writef32(data, 28, self.overlay)
    buffer.writef32(data, 32, math.clamp(self.morning, 0, 1))
    buffer.writef32(data, 36, math.clamp(self.evening, 0, 1))
    buffer.writef32(data, 40, math.clamp(self.lightning, 0, 1))
    buffer.writef32(data, 44, math.clamp(self.flash, 0, 1))
    buffer.writef32(data, 48, self.sunElevation)
    buffer.writef32(data, 52, self.moonPhase)
    buffer.writef32(data, 56, self.sunPath)
    buffer.writef32(data, 60, self.moonPath)
    buffer.writef32(data, 64, math.clamp(self.rain, 0, 1))
    buffer.writef32(data, 68, math.clamp(self.pour, 0, 1))
    buffer.writef32(data, 72, math.clamp(self.snow, 0, 1))
    buffer.writef32(data, 76, self.time)
    buffer.writef32(data, 80, self.rainSlantNow)
    buffer.writef32(data, 84, self.strike)
    buffer.writef32(data, 88, self.skyAngle)
    buffer.writef32(data, 92, math.clamp(self.fog, 0, 1))
    buffer.writef32(data, 96, self.snowSlantNow)
    -- Gustiness grows with the wind (0 calm .. 1 gale).
    buffer.writef32(data, 100, math.clamp(windMs(self.wind) / 15, 0, 1))
    buffer.writef32(data, 104, self.rainTravel)
    buffer.writef32(data, 108, self.snowDrift)
    buffer.writef32(data, 112, self.highCloud)
    buffer.writef32(data, 116, math.clamp(self.clearing, 0, 1))
    buffer.writef32(data, 120, 0)
    buffer.writef32(data, 124, 0)
    ubo:write(data)

    local pass = canvas:beginRenderPass({
        color = { { loadOp = 'clear', storeOp = 'store', clearColor = { 0, 0, 0, 0 } } },
        label = 'weather clouds',
    })
    pass:setPipeline(pipeline)
    pass:setBindGroup(0, bind)
    pass:draw(3)
    pass:finish()

    renderer:save()
    renderer:transform(Mat2D.withScale(1 / s, 1 / s))
    renderer:drawImage(canvas.image, self.sampler, 'srcOver', 1)
    renderer:restore()
end

return function(context: Context): Layout<Clouds>
    return {
        coverage = 0,
        darkness = 0,
        night = 0,
        morning = 0,
        evening = 0,
        lightning = 0,
        flash = 0,
        sunElevation = 35,
        moonPhase = 0.3,
        sunPath = 0.4,
        moonPath = 1.3,
        overlay = 0,
        rain = 0,
        pour = 0,
        snow = 0,
        fog = 0,
        cloudCover = -1,
        highCloud = -1,
        clearing = 0,
        coverNow = 0,
        wind = -1,
        canvas = nil,
        pipeline = nil,
        ubo = nil,
        bind = nil,
        sampler = ImageSampler('clamp', 'clamp', 'bilinear'),
        uniforms = buffer.create(UNIFORM_BYTES),
        size = Vector.xy(0, 0),
        scale = 1,
        drift = 0,
        speed = 1,
        time = 0,
        rainSlantNow = 0,
        snowSlantNow = 0,
        rainTravel = 0,
        snowDrift = 0,
        strike = math.random(0, 9999),
        dark = 1,
        skyAngle = math.random() * 2 * math.pi,

        init = init,
        resize = resize,
        advance = advance,
        draw = draw,
    }
end
