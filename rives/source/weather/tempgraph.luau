-- Temperature graph for the forecast row: a smooth line through the centres of
-- the five day columns, higher for warmer days.
--
-- t1..t5 are each day's temperature scaled to 0..1 across the visible days
-- (1 = warmest), or -1 when that slot has no data. The layout box gives the
-- width, so the line lines up with the columns at any card width. color is the
-- card's text colour, so the line keeps its contrast on bright and dark skies.

type Graph = {
    t1: Input<number>,
    t2: Input<number>,
    t3: Input<number>,
    t4: Input<number>,
    t5: Input<number>,
    color: Input<Color>,

    size: Vector,
    shown: { number },
    line: Path,
    linePaint: Paint,
    glowPaint: Paint,
}

local COLUMNS = 5
-- Horizontal handle length as a share of the column width: flat at the
-- extremes, smooth in between.
local HANDLE = 0.45
-- How far the faded ends reach past the first and last column centres.
local TAIL = 0.4
local LINE_WIDTH = 1.2

local function targets(self: Graph): { number }
    return { self.t1, self.t2, self.t3, self.t4, self.t5 }
end

local function init(self: Graph, context: Context): boolean
    return true
end

local function resize(self: Graph, size: Vector, scale: number)
    self.size = size
end

-- Ease each point towards its value, so a new forecast reshapes the line.
local function advance(self: Graph, seconds: number): boolean
    local dt = math.min(seconds, 0.1)
    local goal = targets(self)
    for i = 1, COLUMNS do
        local target = goal[i]
        local current = self.shown[i]
        if target < 0 then
            self.shown[i] = -1
        elseif current < 0 then
            self.shown[i] = target
        else
            self.shown[i] = current + (target - current) * math.min(1, dt * 5)
        end
    end
    return true
end

local function faded(color: Color, alpha: number): Color
    return Color.rgba(Color.red(color) :: number, Color.green(color) :: number, Color.blue(color) :: number,
        math.floor((Color.alpha(color) :: number) * alpha))
end

local function draw(self: Graph, renderer: Renderer)
    local w = self.size.x
    local h = self.size.y
    if w <= 0 or h <= 0 then
        return
    end
    -- Consecutive visible days from the first.
    local points: { Vector } = {}
    for i = 1, COLUMNS do
        local v = self.shown[i]
        if v < 0 then
            break
        end
        local x = (i - 0.5) * w / COLUMNS
        local y = (1 - math.clamp(v, 0, 1)) * (h - LINE_WIDTH) + LINE_WIDTH / 2
        table.insert(points, Vector.xy(x, y))
    end
    if #points < 2 then
        return
    end

    local dx = w / COLUMNS
    local first = points[1]
    local last = points[#points]
    local startX = first.x - dx * TAIL
    local endX = last.x + dx * TAIL

    local line = self.line
    line:reset()
    line:moveTo(Vector.xy(startX, first.y))
    line:lineTo(first)
    for i = 2, #points do
        local a = points[i - 1]
        local b = points[i]
        line:cubicTo(Vector.xy(a.x + dx * HANDLE, a.y), Vector.xy(b.x - dx * HANDLE, b.y), b)
    end
    line:lineTo(Vector.xy(endX, last.y))

    -- Fade both ends out.
    local color = self.color
    local function fade(alpha: number): Gradient
        return Gradient.linear(Vector.xy(startX, 0), Vector.xy(endX, 0), {
            { position = 0, color = faded(color, 0) },
            { position = 0.14, color = faded(color, alpha) },
            { position = 0.86, color = faded(color, alpha) },
            { position = 1, color = faded(color, 0) },
        })
    end
    self.glowPaint.gradient = fade(0.03)
    self.linePaint.gradient = fade(0.16)
    renderer:drawPath(line, self.glowPaint)
    renderer:drawPath(line, self.linePaint)
end

return function(context: Context): Layout<Graph>
    return {
        t1 = -1,
        t2 = -1,
        t3 = -1,
        t4 = -1,
        t5 = -1,
        color = Color.rgba(255, 255, 255, 255),

        size = Vector.xy(0, 0),
        shown = { -1, -1, -1, -1, -1 },
        line = Path.new(),
        linePaint = Paint.with({ style = 'stroke', thickness = LINE_WIDTH, cap = 'round', join = 'round' }),
        glowPaint = Paint.with({ style = 'stroke', thickness = 5, cap = 'round', join = 'round', feather = 4 }),

        init = init,
        resize = resize,
        advance = advance,
        draw = draw,
    }
end
