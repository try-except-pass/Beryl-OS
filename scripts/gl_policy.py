"""GL-specific rules for gl_repack.py (Phase 2). Imported with --policy. Contains no GL code, only rules.

See notes/phase2-webstack.md, phase2-hwinfo.md and phase2-kmods.md for the reasoning behind each entry.
"""


def replace_once(data, old, new, path):
    n = data.count(old)
    if n != 1:
        raise SystemExit(f"ERROR: patch for {path} expected 1 match of {old!r}, found {n}. GL's file changed?")
    return data.replace(old, new)


def patch(path, old, new):
    return lambda data: replace_once(data, old.encode(), new.encode(), path)


def patches(path, *pairs):
    """Several replacements in one file, each of which must match exactly once."""
    def apply(data):
        for old, new in pairs:
            data = replace_once(data, old.encode(), new.encode(), path)
        return data
    return apply


def gz(fn):
    """Apply a patch to the inside of a .gz file (the web server sends these as they are). mtime 0: same bytes every build."""
    import gzip
    import io

    def apply(data):
        out = io.BytesIO()
        with gzip.GzipFile(fileobj=out, mode="wb", mtime=0, compresslevel=9) as f:
            f.write(fn(gzip.decompress(data)))
        return out.getvalue()
    return apply


# Admin password rule: 4 characters or more, nothing else. GL asks for 10-63 characters with at least two of upper case,
# lower case, digits and symbols, in the pages (Vue bundles) and again in the backend (compiled Lua, one checker in
# rpc/system for "set password" and a copy in rpc/ui for the first-visit screen). The checker's own constants are 10
# (minimum length) and 2 (classes needed); they are changed in place to 4 and 0, so the bytecode keeps its size.
_PW_MIN = "\x09\x0a\x00\x00\x00\x09\x00\x00\x00\x00\x04\x06\x00\x00\x00match\x00\x04\x03\x00\x00\x00%u\x00"
_PW_CLASSES = "\x04\x02\x00\x00\x00 \x00\x09\x02\x00\x00\x00"


def _pw_backend(path):
    return patches(path,
                   (_PW_MIN, _PW_MIN.replace("\x09\x0a", "\x09\x04", 1)),
                   (_PW_CLASSES, _PW_CLASSES[:-4] + "\x00\x00\x00\x00"))


# GL's VPN engine, /usr/bin/rtp2.sh. Its kernel module (dns_mark) tags the LAN's lookups to the router with the tunnel
# they belong to, and the firewall rules skip them for that reason. The Pi has no such module, so lookups run through
# the same per-tunnel rules as other traffic and get the same tag. The conntrack-zone rules go with it: they need the
# tag before connection tracking, and with only one half of a lookup in a zone the reply is never translated back.
RTP2_ROUTE_JUMP = r'''        fw4_set_add_rule_to_chain "ROUTE_POLICY" "fib daddr type != { local, broadcast, multicast } jump TUNNEL${tunnel_id}_ROUTE_POLICY"
'''
RTP2_DNS_JUMP = r'''        fw4_set_add_rule_to_chain "ROUTE_POLICY" "meta l4proto { tcp, udp } th dport 53 fib daddr type local jump TUNNEL${tunnel_id}_ROUTE_POLICY"
'''
RTP2_DNS_SKIP = r'''    fw4_set_add_rule_to_chain "ROUTE_POLICY" "meta l4proto udp th dport 53 fib daddr type local counter return"
'''
RTP2_ZONE_IN = r'''            echo "chain=\"prerouting_vpn_deal_conn_zone\";option=\"udp dport 53 meta mark and $vpn_mark_mask == $mark iifname != lo\";target=\"ct zone set $mark\"" >> "${FILE_VPN_DNS_RULE}"
'''
RTP2_ZONE_OUT = r'''            echo "chain=\"output_vpn_deal_conn_zone\";option=\"udp sport $redirect_port oifname != lo\";target=\"ct zone set $mark\"" >> "${FILE_VPN_DNS_RULE}"
'''


# Boot-time files that may ship. Everything else under uci-defaults, init.d, hotplug.d, board.d, preinit, rc.button,
# modules.d and crontabs is dropped and printed. Never add zzz_init_portal_config: it disables
# firewall.@forwarding[0], the kill switch's only forwarding.
BOOT_ALLOW = {
    "/etc/uci-defaults/80_nginx-oui",
    "/etc/uci-defaults/zzz-keep-langs",
    "/etc/init.d/gl-ngx-session",
    "/etc/init.d/fcgiwrap",
    "/etc/init.d/nginx",
    # M2, joining Wi-Fi: GL's repeater service and its defaults (/etc/config/repeater only). 02_gl_wifi and the other
    # gl-sdk4-wifi defaults stay out: they create access points and rewrite the network setup.
    "/etc/init.d/repeater",
    "/etc/uci-defaults/gl-repeater",
    # M3, Tailscale: re-apply GL's Tailscale settings when tailscale0 appears or an interface comes up. The init script
    # and config are the feed's (files-gl/etc/init.d/tailscale adds GL's "enabled" switch).
    "/etc/hotplug.d/net/19-tailscale-net",
    "/etc/hotplug.d/iface/19-tailscale-iface",
    # M3, GL's WireGuard and OpenVPN clients. Left out on purpose: the VPN DNS-proxy services (until the DNS page
    # ships), MTK IRQ pinning, button scripts, provider bootstrap, TAP site-to-site.
    # GL's dnsmasq-full (its own init script runs each tunnel's instance as the user the firewall marks)
    "/etc/init.d/dnsmasq",
    "/etc/uci-defaults/50-dnsmasq-migrate-resolv-conf-auto.sh",
    "/etc/uci-defaults/50-dnsmasq-migrate-ipset.sh",
    "/etc/hotplug.d/ntp/25-dnsmasqsec",
    # GL's DNS rules (/etc/firewall.dns_order) send a tunnel's LAN lookups to that tunnel's dnsmasq
    "/etc/uci-defaults/50-dns",
    "/etc/init.d/vpn-client",
    "/etc/init.d/init-dnsmasq-conf",
    "/etc/uci-defaults/99-vpn-client",
    "/etc/hotplug.d/iface/99-vpn-client",
    "/etc/hotplug.d/iface/99-vpn-client-tunnel-switch",
    "/etc/hotplug.d/dhcp/01-gl_vpn_dnsmasq_hosts",
    "/etc/hotplug.d/wireguard/ifup.sh",
    "/etc/hotplug.d/wireguard/ifdown.sh",
    # Scheduled reboot: runs its own crond on /tmp/gl_crontabs, only while a schedule is enabled. 99-gl_timer
    # and the gl_timer_control_* helpers stay out (Wi-Fi, disk, screen and language timers).
    "/etc/init.d/gl_timer",
}

PATCHES = {
    # The device is called "Beryl" everywhere (host name included), so no name swap is needed in the RPC replies.
    # Dark is the only theme: the list the UI picks from has one entry (the picker itself is hidden by beryl.css).
    # The first-visit screen asks for an access point's name and password when this reply says Wi-Fi is on; the Pi has no
    # access point, so the reply says it is off (no Wi-Fi step; it also stops the screen showing the uplink's key).
    "/usr/share/gl-ngx/oui-rpc.lua": patch(
        "/usr/share/gl-ngx/oui-rpc.lua",
        '    local resp = rpc.result_response(id, res)\n    ngx.say(cjson.encode(resp))\nend\n',
        '    if object == "ui" and method == "get_wifi_config_init" then res = {enabled_wifi = false} end\n'
        '    if object == "ui" and method == "check_initialized" and type(res) == "table" then res.theme_list = {"dark"} end\n'
        '    local resp = rpc.result_response(id, res)\n    ngx.say(cjson.encode(resp))\nend\n'),
    # Strict DNS must survive GL's backends: their hotel "login mode" removes noresolv and localuse from uci and never
    # puts them back, which would send every later LAN lookup to the hotel's resolver. The LAN's dnsmasq (the instance
    # with the kill switch's server list) takes neither setting from uci.
    "/etc/init.d/dnsmasq": patches(
        "/etc/init.d/dnsmasq",
        ('\tappend_bool "$cfg" noresolv "--no-resolv"\n',
        '\tlocal beryl_servers\n'
        '\tconfig_get beryl_servers "$cfg" serversfile\n'
        '\t[ "$beryl_servers" = /tmp/beryl-dns.servers ] && {\n'
        '\t\tconfig_set "$cfg" noresolv 1\n'
        '\t\tconfig_set "$cfg" localuse 0\n'
        '\t}\n'
        '\tappend_bool "$cfg" noresolv "--no-resolv"\n'),
        # The same instance takes a server from uci only if it is for one domain or bound to a tunnel. GL's DNS backend
        # ships (its page isn't offered, but GL's hotel login mode calls it) and LuCI exists: any other server would
        # send the LAN's lookups in clear over the hotel's network.
        ('append_server() {\n',
         'beryl_append_server() {\n'
         '\tcase "$1" in\n'
         '\t\t/\\#/*|//*) ;;\n'
         '\t\t/*|*@wg*|*@ovpn*|*@tun*|*@tailscale0) append_server "$1"; return ;;\n'
         '\tesac\n'
         '\tlogger -t beryl-guard "DNS server not bound to a tunnel ignored: $1"\n'
         '}\n\n'
         'append_server() {\n'),
        ('\tconfig_list_foreach "$cfg" "server" append_server\n',
         '\tif [ "$beryl_servers" = /tmp/beryl-dns.servers ]; then\n'
         '\t\tconfig_list_foreach "$cfg" "server" beryl_append_server\n'
         '\telse\n'
         '\t\tconfig_list_foreach "$cfg" "server" append_server\n'
         '\tfi\n')),
    # The Pi's px5g-mbedtls has no -config option, so the certificate would never be made and nginx wouldn't start.
    # Without this line the openssl branch generates it.
    # GL also switches SSH off until the first-visit screen is done. The image starts without a root password (dropbear
    # refuses logins with an empty one), so SSH can stay on; the screen sets the password.
    "/etc/uci-defaults/80_nginx-oui": patches(
        "/etc/uci-defaults/80_nginx-oui",
        ('    [ -x "$PX5G_BIN" ] && GENKEY_CMD="$PX5G_BIN selfsigned"\n', ""),
        ('[ "$(uci -q get oui-httpd.main.inited)" = "1" ] || {\n    uci set dropbear.@dropbear[0].enable=0\n    uci commit dropbear\n}\n', "")),
    # boot() waits up to 10 s for MT3000 radios that the Pi doesn't have.
    "/etc/init.d/nginx": patch(
        "/etc/init.d/nginx",
        "\t\twait_for_wifi_ready\n", "\t\t: # beryl-pi: no Wi-Fi wait\n"),
    # The UI only subscribes to the status feeds listed by installed menu entries, and repeater.status is listed by
    # GL's Wireless page. Without it the Repeater card shows "disabled" while connected.
    "/usr/share/oui/menu.d/internet.json": patch(
        "/usr/share/oui/menu.d/internet.json",
        '"cellular.modems_info",', '"repeater.status",\n        "cellular.modems_info",'),
    # GL opens the whole router to the tailnet (zone input ACCEPT). On the Pi only the web UI, SSH and ping are reachable
    # from there; the rule goes away with the zone.
    "/etc/firewall.tailscale.sh": patches(
        "/etc/firewall.tailscale.sh",
        ("    uci set firewall.$TS_ZONE.input=ACCEPT\n",
         "    uci set firewall.$TS_ZONE.input=REJECT\n"
         "    uci set firewall.beryl_ts_admin=rule\n"
         "    uci set firewall.beryl_ts_admin.name='Allow-Tailnet-Admin'\n"
         "    uci set firewall.beryl_ts_admin.src=$TS_IFNAME\n"
         "    uci set firewall.beryl_ts_admin.proto=tcp\n"
         "    uci set firewall.beryl_ts_admin.dest_port='22 80 443'\n"
         "    uci set firewall.beryl_ts_admin.target=ACCEPT\n"
         "    uci set firewall.beryl_ts_ping=rule\n"
         "    uci set firewall.beryl_ts_ping.name='Allow-Tailnet-Ping'\n"
         "    uci set firewall.beryl_ts_ping.src=$TS_IFNAME\n"
         "    uci set firewall.beryl_ts_ping.proto=icmp\n"
         "    uci set firewall.beryl_ts_ping.target=ACCEPT\n"),
        ('        ret=$(del_rule $TS_ZONE) && [ "$ret" = "1" ] && let need_reload+=1\n',
         '        ret=$(del_rule $TS_ZONE) && [ "$ret" = "1" ] && let need_reload+=1\n'
         "        del_rule beryl_ts_admin >/dev/null\n"
         "        del_rule beryl_ts_ping >/dev/null\n")),
    # An exit node only accepts the Pi's own tailnet address, and without masquerading GL adds no LAN -> tailscale0
    # forwarding at all, so LAN clients would have no internet. Choosing an exit node switches masquerading on.
    # "Advertise WAN subnets" would expose the hotel's network to the tailnet: always off on the Pi.
    # The restart script: nginx kills a spawned process that nobody waits for once the request is over, so it died
    # half-way (seen on the Pi: LAN clients without internet through the exit node). It's started detached instead.
    "/usr/lib/oui-httpd/rpc/tailscale": patches(
        "/usr/lib/oui-httpd/rpc/tailscale",
        ("    local masq = params.masq\n",
         "    local masq = params.masq\n"
         '    if exit_node_ip and exit_node_ip ~= "" and masq == false then masq = true end\n'),
        ("    local wan_enabled = params.wan_enabled\n",
         "    local wan_enabled = params.wan_enabled\n"
         "    if wan_enabled == true then wan_enabled = false end\n"),
        ('\n    ngx.pipe.spawn({"/usr/bin/gl_tailscale", "restart"})\n',
         '\n    ngx.pipe.spawn({"/bin/sh", "-c", "setsid /usr/bin/gl_tailscale restart </dev/null >/dev/null 2>&1 &"}):wait()\n')),
    # GL also runs the firewall script in the background and then edits the tailscale0 zone it creates (the zone could
    # end up without masquerading), and several restarts run at once (every ifup triggers one). One restart at a time,
    # and the zone exists before it's edited. flock, because the kernel releases it even if the script is killed; the
    # background MagicDNS poller must not keep it.
    "/usr/bin/gl_tailscale": patches(
        "/usr/bin/gl_tailscale",
        ("        /etc/firewall.tailscale.sh &\n", "        /etc/firewall.tailscale.sh\n"),
        ('if [ "$action" = "restart" ];then\n',
         'if [ "$action" = "restart" ];then\n'
         "    exec 9>/var/lock/gl_tailscale.lock\n"
         "    flock 9\n"),
        ('    } &\n\n    echo $! > "$pid_file"', '    } 9>&- &\n\n    echo $! > "$pid_file"')),
    # Send the LAN's lookups into the tunnel without GL's kernel module (see RTP2_* above). TCP lookups too: GL
    # only redirects UDP, and leaves TCP to a main dnsmasq that, with strict DNS here, has no way out of its own.
    "/usr/bin/rtp2.sh": patches(
        "/usr/bin/rtp2.sh",
        (RTP2_ROUTE_JUMP, RTP2_ROUTE_JUMP + RTP2_DNS_JUMP),
        (RTP2_DNS_SKIP, ""),
        (r'option=\"meta l4proto udp meta mark and $vpn_mark_mask == $mark\"',
         r'option=\"meta l4proto { tcp, udp } meta mark and $vpn_mark_mask == $mark\"'),
        (RTP2_ZONE_IN, ""),
        (RTP2_ZONE_OUT, "")),
    # GL's upgrade step re-enables every lan -> wan forwarding it finds. That is the kill switch's leak path.
    "/etc/uci-defaults/99-vpn-client": patch(
        "/etc/uci-defaults/99-vpn-client",
        "clear_firewall\nset_lan_to_wan_forwarding_enabled\n", "clear_firewall\n"),
    # No clock battery on the Pi: a boot without NTP restarts the clock at the newest file under /etc (sysfixtime),
    # which can lie shortly before the scheduled time: the reboot would repeat. The file touched just before rebooting
    # keeps the restored clock from falling before the start of the scheduled minute, and BusyBox crond runs nothing
    # for the minute it starts in. The uptime test is a second guard.
    "/etc/init.d/gl_timer": patch(
        "/etc/init.d/gl_timer",
        'echo "$min $hour * * $week reboot" > /tmp/gl_crontabs/crontabs.d/reboot\n',
        'echo "$min $hour * * $week [ \\$(cut -d. -f1 /proc/uptime) -gt 600 ] && '
        '{ touch /etc/beryl-lastreboot; reboot; }" > /tmp/gl_crontabs/crontabs.d/reboot\n'),
    # The mt3000 branch tests a WAN cable on eth0. On the Pi eth0 is the LAN, so there is never a WAN cable.
    "/usr/lib/lua/hardware.lua": patch(
        "/usr/lib/lua/hardware.lua",
        '    else\n        cmd = "ethtool eth0|grep Link.*yes"', '    else\n        cmd = "false"'),
    # Keep /bin/login (console_disabled=1 makes gl-ngx-session delete it). "inited" stays 0: the image has no root
    # password, and GL's first-visit screen (http://192.168.8.1) asks for one.
    "/etc/config/oui-httpd": patch(
        "/etc/config/oui-httpd",
        "    option console_disabled 1\n", "    option console_disabled 0\n"),
    # Admin password: 4 characters or more (see _PW_MIN). Backend checkers, then the pages that check it before sending.
    "/usr/lib/oui-httpd/rpc/system": _pw_backend("/usr/lib/oui-httpd/rpc/system"),
    "/usr/lib/oui-httpd/rpc/ui": _pw_backend("/usr/lib/oui-httpd/rpc/ui"),
    "/www/views/gl-sdk4-ui-welcome.common.js.gz": gz(patches(
        "/www/views/gl-sdk4-ui-welcome.common.js.gz",
        ("e.length>=10&&e.length<=63", "e.length>=4&&e.length<=63"),
        ("e.setUpPassword.password.length<10||", "e.setUpPassword.password.length<4||"),
        ('replace("$$$$",10).replace("$$$$",63)', 'replace("$$$$",4).replace("$$$$",63)'),
        ('t("div",{staticClass:"password-tooltips-span"},[t("span",{staticClass:"iconfont",class:e.$regTest.checkPasswordSecurity(',
         't("div",{staticClass:"password-tooltips-span",staticStyle:{display:"none"}},'
         '[t("span",{staticClass:"iconfont",class:e.$regTest.checkPasswordSecurity('))),
    "/www/views/gl-sdk4-ui-admin-password.common.js.gz": gz(patches(
        "/www/views/gl-sdk4-ui-admin-password.common.js.gz",
        ("this.new_password.length>=10&&", "this.new_password.length>=4&&"),
        ("t.new_password.length<10||", "t.new_password.length<4||"),
        ('replace("$$$$",10).replace("$$$$",63)', 'replace("$$$$",4).replace("$$$$",63)'),
        ('e("div",{staticClass:"ad-password-tooltips-span"},[e("span",{staticClass:"iconfont",class:t.$regTest.checkPasswordSecurity(',
         'e("div",{staticClass:"ad-password-tooltips-span",staticStyle:{display:"none"}},'
         '[e("span",{staticClass:"iconfont",class:t.$regTest.checkPasswordSecurity('))),
    "/www/js/app.df46d5a0.js.gz": gz(patch(
        "/www/js/app.df46d5a0.js.gz",
        "checkPassword:function(t){return r.allowCharacterReg.test(t)&&r.passwordSecurityReg.test(t)}",
        "checkPassword:function(t){return r.allowCharacterReg.test(t)}")),
    # Time page (was "Time Zone"): the "Sync With Browser" button is always there, next to the router's time. GL shows its
    # own Sync only when the browser's zone differs; the handler is the same (sets zone and time from the browser).
    "/www/views/gl-sdk4-ui-timezone.common.js.gz": gz(patch(
        "/www/views/gl-sdk4-ui-timezone.common.js.gz",
        'e("div",[e("span",[t._v(t._s(t.systemFormatedTime))])])',
        'e("div",[e("div",{staticStyle:{display:"flex","align-items":"center","justify-content":"flex-end",'
        '"flex-wrap":"wrap",gap:"12px"}},[e("span",[t._v(t._s(t.systemFormatedTime))]),'
        'e("gl-button",{staticClass:"btn-item",on:{click:t.handleSync}},'
        '[t._v(" "+t._s(t.$t("time.sync_with_brower_btn"))+" ")])])])')),
    # Static files are always checked with the server (a 304 when unchanged): after flashing a newer image over an older
    # one the browser kept GL's old scripts, because the file names don't change.
    "/etc/nginx/conf.d/gl.conf": patch(
        "/etc/nginx/conf.d/gl.conf",
        "    include /etc/nginx/gl-conf.d/*.conf;\n",
        "    location ~.*\\.(js|css|json)$ {\n"
        "        add_header Cache-Control \"no-cache\";\n"
        "        add_header X-Frame-Options DENY;\n"
        "    }\n\n"
        "    include /etc/nginx/gl-conf.d/*.conf;\n"),
    # Load the Raspberry Pi overlay that hides what the Pi can't do (files-gl/www/beryl/).
    "/www/gl_home.html": patches(
        "/www/gl_home.html",
        ("</head>", '<link rel="stylesheet" href="/beryl/beryl.css"></head>'),
        ("</body>", '<script src="/beryl/beryl.js"></script></body>')),
}


# First-visit screen: "Welcome to GL.iNet !" becomes the device's name, in every language the screen ships.
for _lang, _old, _new in (
        ("en", "Welcome to GL.iNet !", "Welcome to Beryl!"),
        ("de", "Willkommen bei GL.iNet!", "Willkommen bei Beryl!"),
        ("es", "Bienvenidos a GL.iNet!", "Bienvenidos a Beryl!"),
        ("it", "Benvenuto in GL.iNet!", "Benvenuto in Beryl!"),
        ("ja", "GL.iNetへようこそ！", "Berylへようこそ！"),
        ("zh-cn", "欢迎来到 GL.iNet ！", "欢迎来到 Beryl ！"),
        ("zh-tw", "歡迎來到 GL.iNet！", "歡迎來到 Beryl！")):
    _path = f"/www/i18n/gl-sdk4-ui-welcome.{_lang}.json"
    PATCHES[_path] = patch(_path, _old, _new)

# The page and its menu entry are called "Time" (it sets the time as well as the zone).
for _lang, _old, _new in (
        ("en", "Time Zone", "Time"), ("de", "Zeitzone", "Zeit"), ("es", "Zona Horaria", "Hora"),
        ("it", "Fuso orario", "Ora"), ("ja", "タイムゾーン", "時刻"), ("zh-cn", "时区", "时间"), ("zh-tw", "時區", "時間")):
    _path = f"/www/i18n/gl-sdk4-ui-timezone.{_lang}.json"
    PATCHES[_path] = patch(_path, f'"menu_timezone": "{_old}"', f'"menu_timezone": "{_new}"')

# gl_util.sh is sourced by 80_nginx-oui and init.d/nginx; it lives in gl-base-lite.
ADD_DEPS = {"gl-oui-rpc": ["gl-base-lite"], "gl-sdk4-system": ["gl-kmwan-lua"]}

# UI packages shipped without their backends' dependencies, so GL's whole side menu is in the image. Pages that don't
# work are hidden and blocked by files-gl/www/beryl/features.json. Only the pages below keep their real dependencies.
_UI_WITH_DEPS = {"gl-sdk4-ui-" + p for p in ("core", "login", "welcome", "admin-password", "home", "overview")}


class _UiOnly:
    def __contains__(self, name):
        return name.startswith("gl-sdk4-ui-") and name not in _UI_WITH_DEPS


UI_ONLY = _UiOnly()

POSTINST_EXTRA = {
    # oui-init.lua opens /etc/oui/oui.db and nginx init fails without the directory.
    "gl-oui-rpc": 'mkdir -p "${IPKG_INSTROOT}/etc/oui" "${IPKG_INSTROOT}/etc/oui-httpd"',
}

# Synthetic packages built from selected GL files (gl-sdk4-base-files itself carries MTK preinit and uci-defaults).
SYNTH = {
    "gl-base-lite": {
        "control": {
            "Version": "1",
            "Depends": "libc",
            "Section": "base",
            "Architecture": "all",
            "Description": "GL base files needed by the GL UI on the Raspberry Pi (gl_util.sh, board config, version)",
        },
        "files": [
            "/lib/functions/gl_util.sh",
            "/etc/config/board_special",
            "/etc/config/glconfig",
            "/etc/glversion",
            "/etc/version.date",
            "/etc/version.type",
            "/etc/version.build",
            "/usr/lib/lua/zoneinfo.lua",  # time zone list for rpc/system (login page and Time Zone settings); unowned too
            # GL's pictures of the Beryl are left out on purpose: files-gl/www/model.svg is the Pi's own drawing
            # (art/make_model.js), and the Network Guide that showed /www/images/wizard-*.png is hidden
        ],
        "conffiles": ["/etc/config/board_special", "/etc/config/glconfig"],
    },
    # Userspace half of kmod-gl-sdk4-kmwan (multi-WAN). rpc/system does require("gl.kmwan"), so the UI breaks after
    # login without it. gl/kmwan.lua returns nil (= offline) when /proc/gl-kmwan (rewritten to /tmp//gl-kmwan) is
    # missing; kmwan.sh checks [ -e ] first. The kernel module itself can't load on the Pi. kmwan-lite (files-gl) provides
    # the status file.
    "gl-kmwan-lua": {
        "control": {
            "Version": "1",
            "Depends": "libc",
            "Section": "gl",
            "Architecture": "all",
            "Description": "GL multi-WAN Lua module, RPC backend and config (no kernel module)",
        },
        "files": [
            "/usr/lib/lua/gl/kmwan.lua",
            "/lib/functions/kmwan.sh",
            "/usr/lib/oui-httpd/rpc/kmwan",
            "/etc/config/kmwan",
        ],
        "conffiles": ["/etc/config/kmwan"],
    },
}
