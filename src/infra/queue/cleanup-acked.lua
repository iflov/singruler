-- KEYS[1]: job stream
-- ARGV[1]: "dry-run" (default) or "apply"
-- ARGV[2]: XRANGE start, "-" on the first call, then the returned cursor
-- ARGV[3]: maximum entries to scan (default 500, maximum 1000)
-- Returns {candidate_count, next_cursor}; an empty cursor ends the scan.

local stream = KEYS[1]
local mode = ARGV[1] or "dry-run"
local start = ARGV[2] or "-"
local limit = tonumber(ARGV[3] or "500")

if #KEYS ~= 1 or #ARGV > 3 then
    return redis.error_reply("expected one stream and at most three arguments")
end
if mode ~= "dry-run" and mode ~= "apply" then
    return redis.error_reply("mode must be dry-run or apply")
end
if not limit or limit < 1 or limit > 1000 or limit % 1 ~= 0 then
    return redis.error_reply("batch size must be an integer from 1 to 1000")
end

-- A second group could still need an entry acknowledged by the first.
local groups = redis.call("XINFO", "GROUPS", stream)
if #groups ~= 1 then
    return redis.error_reply("cleanup requires exactly one consumer group")
end
local group
local last_delivered_id
for i = 1, #groups[1], 2 do
    if groups[1][i] == "name" then
        group = groups[1][i + 1]
    elseif groups[1][i] == "last-delivered-id" then
        last_delivered_id = groups[1][i + 1]
    end
end

-- Redis compares stream IDs without Lua's floating point number precision loss.
-- Limit both the amount scanned and the duration of this atomic script.
local entries = redis.call("XRANGE", stream, start, last_delivered_id, "COUNT", limit)
local candidates = {}
for _, entry in ipairs(entries) do
    local id = entry[1]
    local pending = redis.call("XPENDING", stream, group, id, id, 1)
    if #pending == 0 then
        candidates[#candidates + 1] = id
    end
end

if mode == "apply" and #candidates > 0 then
    redis.call("XDEL", stream, unpack(candidates))
end

local next_cursor = ""
if #entries == limit then
    next_cursor = "(" .. entries[#entries][1]
end
return {#candidates, next_cursor}
