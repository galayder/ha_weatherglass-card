-- What the dev-only Preview artboard shows: a list of { path, kind, value }
-- entries for its view model, applied by feed.luau when the scene starts.
-- scripts/rive-preview.mjs rewrites this file while a preview is open (the
-- previewer reloads on the save, so the open window picks the values up)
-- and puts this empty list back when it exits. Empty: the card's sample data.
return {} :: { { string } }
