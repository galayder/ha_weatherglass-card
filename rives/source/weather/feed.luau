-- Dev only: fills the Preview artboard's view model from preview_feed.luau
-- when the scene starts. The previewer has no way to hand a running window
-- new data, but it reloads the scene whenever a project file is saved; so
-- the preview script writes the values to preview_feed.luau and they arrive
-- here, without the window being closed.
--
-- Each entry is { path, kind, value }: the path names a property, through
-- nested view models with "/" (weather/day1/name); the kind is its type
-- (number, boolean, enum, color, string, trigger); the value is text
-- (a colour as AARRGGBB; a trigger is fired whatever it says).

local entries = require('preview_feed')

type Feed = {
    vm: ViewModel?,
    pending: boolean,
}

local function colour(hex: string): Color
    local a = tonumber(string.sub(hex, 1, 2), 16) or 255
    local r = tonumber(string.sub(hex, 3, 4), 16) or 0
    local g = tonumber(string.sub(hex, 5, 6), 16) or 0
    local b = tonumber(string.sub(hex, 7, 8), 16) or 0
    return Color.rgba(r, g, b, a)
end

-- `kind` is the property's type as the previewer's data dump names it. (The
-- getters hand back a property whatever its real type, so the kind can't be
-- found by trying them.)
local function set(vm: ViewModel, name: string, kind: string, value: string)
    if kind == 'enum' then
        local enum = vm:getEnum(name)
        if enum ~= nil then
            enum.value = value
        end
    elseif kind == 'boolean' then
        local flag = vm:getBoolean(name)
        if flag ~= nil then
            flag.value = value == 'true'
        end
    elseif kind == 'color' then
        local paint = vm:getColor(name)
        if paint ~= nil then
            paint.value = colour(value)
        end
    elseif kind == 'number' then
        local number = vm:getNumber(name)
        if number ~= nil then
            number.value = tonumber(value) or 0
        end
    elseif kind == 'string' then
        local text = vm:getString(name)
        if text ~= nil then
            text.value = value
        end
    elseif kind == 'trigger' then
        local trigger = vm:getTrigger(name)
        if trigger ~= nil then
            trigger:fire()
        end
    end
end

local function apply(root: ViewModel)
    for _, entry in entries do
        local target: ViewModel? = root
        local name = entry[1]
        -- Walk down through the nested view models.
        while target ~= nil do
            local slash = string.find(name, '/', 1, true)
            if slash == nil then
                break
            end
            local nested = target:getViewModel(string.sub(name, 1, slash - 1))
            target = if nested ~= nil then nested.value else nil
            name = string.sub(name, slash + 1)
        end
        if target ~= nil then
            set(target, name, entry[2], entry[3])
        end
    end
end

local function init(self: Feed, context: Context): boolean
    self.vm = context:viewModel()
    return true
end

local function advance(self: Feed, _seconds: number): boolean
    -- Once, on the first frame, so the state machine is running to see
    -- the triggers.
    if self.pending and self.vm ~= nil then
        self.pending = false
        apply(self.vm)
    end
    return false
end

return function(_context: Context): Layout<Feed>
    return {
        vm = nil,
        pending = true,
        init = init,
        resize = function(_self: Feed, _size: Vector, _scale: number) end,
        advance = advance,
        draw = function(_self: Feed, _renderer: Renderer) end,
    }
end
