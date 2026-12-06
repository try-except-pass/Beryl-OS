#!/usr/bin/lua
-- Raspberry Pi replacement for GL's /usr/bin/port_forward.lua, which feeds GL's port_forward.ko (built for another
-- kernel, so it can't load). GL's firewall backend runs this after every change to /etc/config/port_forward and then
-- has the firewall reloaded. This turns those entries into ordinary fw4 redirects.
--
-- Deliberately narrow: inbound from the uplink ("wan") into the LAN only. Anything else is logged and ignored, and
-- no forwarding section is ever written, so the LAN's way out stays what the kill switch allows.
local uci = require("uci").cursor()

local PREFIX = "beryl_pf_"

local function log(msg)
    os.execute("logger -t beryl-portfw '" .. msg:gsub("[^%w%s%.%-_:/]", "?") .. "'")
end

local function ipv4(s)
    if type(s) ~= "string" then return false end
    local a, b, c, d = s:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
    return a and tonumber(a) < 256 and tonumber(b) < 256 and tonumber(c) < 256 and tonumber(d) < 256
end

local function ports(s)
    if s == nil or s == "" then return nil end
    return (s:match("^%d+$") or s:match("^%d+%-%d+$")) and s or false
end

local old = {}
uci:foreach("firewall", "redirect", function(s)
    if s[".name"]:sub(1, #PREFIX) == PREFIX then old[#old + 1] = s[".name"] end
end)
for _, name in ipairs(old) do uci:delete("firewall", name) end

local n = 0
uci:foreach("port_forward", "redirect", function(s)
    if s.enabled ~= "1" then return end
    local label = s.name or s[".name"]
    local proto = s.proto or "tcp udp"
    local from, to = ports(s.src_dport), ports(s.dest_port)
    local dmz = proto == "all" and from == nil and to == nil

    if (s.src or "wan") ~= "wan" or (s.dest or "lan") ~= "lan" then
        return log("ignored (only wan to lan): " .. label)
    end
    if not ipv4(s.dest_ip) then return log("ignored (no IPv4 target): " .. label) end
    if from == false or to == false then return log("ignored (bad port): " .. label) end
    if not dmz and (from == nil or not (proto == "tcp" or proto == "udp" or proto == "tcp udp")) then
        return log("ignored (not a port forward): " .. label)
    end

    n = n + 1
    local id = PREFIX .. n
    uci:set("firewall", id, "redirect")
    uci:set("firewall", id, "name", label)
    uci:set("firewall", id, "target", "DNAT")
    uci:set("firewall", id, "family", "ipv4")
    uci:set("firewall", id, "src", "wan")
    uci:set("firewall", id, "dest", "lan")
    uci:set("firewall", id, "proto", proto)
    uci:set("firewall", id, "dest_ip", s.dest_ip)
    -- no hairpin rules: nothing is added to the LAN's own firewall chains
    uci:set("firewall", id, "reflection", "0")
    if not dmz then
        uci:set("firewall", id, "src_dport", from)
        uci:set("firewall", id, "dest_port", to or from)
    end
end)

uci:commit("firewall")
