-- KEYS[1]: job stream
-- ARGV[1]: expected consumer group (required)
-- ARGV[2]: "dry-run" (default) or "apply"
-- dry-run: ARGV[3] is the XRANGE cursor (default "-"), ARGV[4] the scan limit
--          (default 500, maximum 1000). Returns {candidate_entries, next_cursor}.
-- apply: ARGV[3...] are explicitly approved IDs (maximum 1000). Returns deleted count.
-- Delivery boundary and PEL membership alone do not prove job completion.

local stream = KEYS[1]
local expected_group = ARGV[1]
local mode = ARGV[2] or "dry-run"

if #KEYS ~= 1 or not expected_group or expected_group == "" then
    return redis.error_reply("expected one stream and its consumer group")
end
if mode ~= "dry-run" and mode ~= "apply" then
    return redis.error_reply("mode must be dry-run or apply")
end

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
if group ~= expected_group then
    return redis.error_reply("consumer group does not match expected group")
end

if mode == "dry-run" then
    local start = ARGV[3] or "-"
    local limit = tonumber(ARGV[4] or "500")
    if #ARGV > 4 or not limit or limit < 1 or limit > 1000 or limit % 1 ~= 0 then
        return redis.error_reply("dry-run batch size must be an integer from 1 to 1000")
    end

    local entries = redis.call("XRANGE", stream, start, last_delivered_id, "COUNT", limit)
    local candidates = {}
    for _, entry in ipairs(entries) do
        if #redis.call("XPENDING", stream, group, entry[1], entry[1], 1) == 0 then
            candidates[#candidates + 1] = entry
        end
    end

    local next_cursor = ""
    if #entries == limit then
        next_cursor = "(" .. entries[#entries][1]
    end
    return {candidates, next_cursor}
end

-- Stream IDs have two unsigned 64-bit components. Lua numbers cannot preserve
-- all of their bits. Compare canonical decimal strings by length, then by value.
local function compare_decimal(left, right)
    if #left ~= #right then
        return #left < #right and -1 or 1
    end
    if left == right then
        return 0
    end
    return left < right and -1 or 1
end

local function valid_component(value)
    return value and (value == "0" or string.sub(value, 1, 1) ~= "0")
        and compare_decimal(value, "18446744073709551615") <= 0
end

local function parse_id(id)
    local ms, seq = string.match(id, "^(%d+)%-(%d+)$")
    if valid_component(ms) and valid_component(seq) then
        return ms, seq
    end
    return nil, nil
end

if #ARGV > 1002 then
    return redis.error_reply("apply accepts at most 1000 approved IDs")
end
local last_ms, last_seq = parse_id(last_delivered_id)
local approved = {}

-- Validate the entire batch before any write. Lua prevents another command
-- from changing the delivery boundary or PEL between validation and deletion.
for i = 3, #ARGV do
    local id = ARGV[i]
    local ms, seq = parse_id(id)
    if not ms then
        return redis.error_reply("apply requires a complete canonical stream ID")
    end
    local ms_order = compare_decimal(ms, last_ms)
    if ms_order > 0 or (ms_order == 0 and compare_decimal(seq, last_seq) > 0) then
        return redis.error_reply("approved ID exceeds last-delivered-id")
    end
    if #redis.call("XPENDING", stream, group, id, id, 1) > 0 then
        return redis.error_reply("approved ID is still pending")
    end
    approved[#approved + 1] = id
end

if #approved == 0 then
    return 0
end
return redis.call("XDEL", stream, unpack(approved))
