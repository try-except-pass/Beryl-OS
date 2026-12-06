#!/usr/bin/env bash
# Phase 2: build the Pi image with GL.iNet's admin UI grafted onto the Phase 1 base.
#   1. repack the chosen GL packages from GL's firmware (/work/gl-rootfs) into .ipk files (scripts/gl_repack.py,
#      rules in scripts/gl_policy.py);
#   2. add an SSH key from local/authorized_keys if there is one (gitignored); the image has no root password;
#   3. run 10_build_base.sh with the GL packages, our GL-side files (files-gl/) and the generated files;
#   4. check the built root filesystem (GL's nginx won, no /proc leftovers, only reviewed boot scripts, overlay loaded).
# GL's files only ever live in /work and out/ (personal use, never in the repo).
# Usage (inside the builder): bash /project/scripts/20_graft_gl.sh     (REPACK_ONLY=1: only repack, for a live Pi)
# One build, everything on: the checks at the end hold for every image this script can make. (An old "milestone"
# argument is ignored.)
set -euo pipefail

# Two builds at once corrupt each other: they share /work (opkg in one deletes files the other is installing)
if [ -z "${BERYL_LOCKED:-}" ]; then
  exec 9>/work/.build.lock
  flock -n 9 || { echo "Another build is running in this container volume"; exit 1; }
  export BERYL_LOCKED=1
fi

GL=/work/gl-rootfs
IB=$(ls -d /work/openwrt-imagebuilder-*-bcm27xx-bcm2710.Linux-x86_64 2>/dev/null | head -n1)
[ -d "$GL/usr/lib/opkg/info" ] || { echo "No GL rootfs in $GL: run 01_inventory.sh first"; exit 1; }
[ -d "$IB" ] || { echo "No ImageBuilder in /work: run 10_build_base.sh once first"; exit 1; }
# What the repack rules (gl_policy.py) were reviewed against: GL's OpenWrt 24.10 build for the Pi's CPU family
grep -q "^DISTRIB_RELEASE='24\.10\." "$GL/etc/openwrt_release" && grep -q "^DISTRIB_ARCH='aarch64_cortex-a53'" "$GL/etc/openwrt_release" \
  || { echo "$GL isn't GL's OpenWrt 24.10 aarch64_cortex-a53 build (see 01_inventory.sh): the repack rules weren't reviewed for it"; exit 1; }

# ---- package sets ----
# Core: login, Internet and the system pages
GL_CORE="gl-oui-rpc gl-sdk4-utils gl-sdk4-uci gl-sdk4-log gl-sdk4-lua-utils gl-sdk4-system
  gl-sdk4-ui-core gl-sdk4-ui-login gl-sdk4-ui-welcome gl-sdk4-ui-admin-password gl-sdk4-ui-home gl-sdk4-ui-overview
  gl-sdk4-ui-upgrade gl-sdk4-ui-internet"
# Wi-Fi: scan and join from GL's Internet page (needs files-gl's kmwan-lite; Travelmate is then switched off)
GL_WIFI="gl-sdk4-wifi gl-sdk4-repeater-v2"
# VPN, the LAN pages and the rest. Tailscale uses the feed's daemon (GL's is too big for the overlay) with GL's scripts.
GL_VPN="gl-sdk4-tailscale gl-sdk4-vpn-client gl-sdk4-vpn-policy gl-sdk4-vpn-utils gl-sdk4-wg-client
  gl-sdk4-ovpn-client gl-sdk4-logread dnsmasq-full gl-sdk4-dns gl-sdk4-lan gl-sdk4-timer gl-sdk4-firewall"
# Every other GL page, UI only: the whole side menu is in the image, and files-gl/www/beryl/features.json hides what
# doesn't work
PAGES=$(cd "$GL/usr/lib/opkg/info" && for f in gl-sdk4-ui-*.control; do
  p=${f%.control}; case " $(echo $GL_CORE) " in *" $p "*) ;; *) printf '%s ' "$p" ;; esac
done)
GL_PKGS="$GL_CORE $GL_WIFI $GL_VPN $PAGES"

# Not in the 24.10.8 feeds, or GL's build is required: nginx with the Lua module, lua-eco 3.19 API, and lua-cjson
# (OpenResty variant: oui-rpc.lua calls cjson.encode_empty_table_as_object, which the feed's build lacks)
# liblua5.4-5.4: GL changed the Lua 5.4 bytecode format; with the feed's library its repeater service fails with
# "bad binary format (integer format mismatch)"
# libuci-lua and libiwinfo-lua: rpc/wifi calls cursor:each, which the feed's uci.so doesn't have
# dnsmasq-full: GL's has the "mark" option its per-tunnel DNS instances are started with; the feed's refuses to start
PREFER="nginx-ssl lua-cjson lua-cjson-lua5.4 liblua5.4-5.4 libuci-lua libiwinfo-lua dnsmasq-full"
LIB_PKGS="nginx-ssl lua-cjson lua-cjson-lua5.4 liblua5.4-5.4 fcgi libpcre libuci-lua54 lsqlite3-lua5.4
  libuci-lua libiwinfo-lua lua-htmlparser libiwinfo-lua54
  $(grep '^Package: lua-eco' "$GL/usr/lib/opkg/status" | cut -d' ' -f2 | grep -v mqtt | tr '\n' ' ')"
# Kernel modules are listed here because gl_repack drops kmod dependencies. openvpn-openssl is what GL's client needs.
FEED_PKGS="openssl-util libiwinfo20230701 libnl-tiny1 wireless-regdb
  coreutils coreutils-timeout -dnsmasq openvpn-openssl -openvpn-mbedtls kmod-veth kmod-wireguard kmod-tun conntrack"

# ---- 1. repack ----
OUT=/work/gl-ipks
rm -rf "$OUT" /work/gl-gen
python3 /project/scripts/gl_repack.py --rootfs "$GL" --out "$OUT" --policy /project/scripts/gl_policy.py \
  $(for p in $PREFER; do printf -- '--prefer %s ' "$p"; done) \
  --exclude '^/usr/share/wifi-features-radio' \
  --drop-dep dnscrypt-proxy2 --drop-dep dnsproxy \
  --exclude '^/lib/modules/.*/port_forward\.ko$' \
  --exclude '^/etc/firewall\.(pf|security)$' \
  --exclude '^/usr/bin/port_forward\.lua$' \
  --drop-dep iptables-mod-fullconenat --drop-dep ipset \
  --exclude '^/usr/bin/gl_timer_control_' \
  --exclude '^/etc/ap_isolate_config\.lua$' \
  --exclude '^/etc/(init\.d|config)/tailscale$' \
  --rewrite /proc/gl-hw-info=/etc//gl-hw-info \
  --rewrite /proc/gl-kmwan/=/tmp//gl-kmwan/ \
  --rewrite /proc/oui-tertf/=/tmp//oui-tertf/ \
  $GL_PKGS $LIB_PKGS --synth gl-base-lite --synth gl-kmwan-lua
# Every page GL ships must be listed in features.json ("ok" or hidden): an unlisted page would show up in the menu
# without anyone having looked at it
VIEWS=$(cat "$GL"/usr/lib/opkg/info/gl-sdk4-ui-*.list | sed -n 's|^/usr/share/oui/menu\.d/\(.*\)\.json$|\1|p' | sort -u)
LISTED=$(python3 -c "import json,sys; print('\n'.join(json.load(open(sys.argv[1]))['views']))" \
  /project/files-gl/www/beryl/features.json | sort -u)
[ "$VIEWS" = "$LISTED" ] || {
  echo "files-gl/www/beryl/features.json doesn't list the same pages as GL's menu. Differences (< only in GL, > only in the file):"
  diff <(echo "$VIEWS") <(echo "$LISTED") || true
  exit 1
}

# Iterating on a live Pi: REPACK_ONLY=1 stops here and copies the packages to out/ipk (gitignored) for opkg install.
if [ "${REPACK_ONLY:-}" = 1 ]; then
  rm -rf /project/out/ipk && mkdir -p /project/out/ipk && cp "$OUT"/*.ipk /project/out/ipk/
  echo "Repacked packages are in out/ipk/ (no image built)."
  exit 0
fi

# ---- 2. no root password: GL's first-visit screen asks for one (http://192.168.8.1); optional SSH key ----
rm -rf /work/gl-gen && mkdir -p /work/gl-gen/www
# The HAT option's state for the login page: written to /tmp by rc.local and rpc/beryl (no flash write per boot)
ln -s /tmp/beryl-state.json /work/gl-gen/www/beryl-state.json
if [ -s /project/local/authorized_keys ]; then
  mkdir -p /work/gl-gen/etc/dropbear
  cp /project/local/authorized_keys /work/gl-gen/etc/dropbear/authorized_keys
  chmod 600 /work/gl-gen/etc/dropbear/authorized_keys
fi

# ---- 3. build ----
GL_NAMES="$GL_PKGS $LIB_PKGS gl-base-lite gl-kmwan-lua"
export LOCAL_IPKS="$OUT"
export EXTRA_FILES="/project/files-gl /work/gl-gen"
export IMAGE_TAG=beryl-gl
export EXTRA_PACKAGES="$(echo $GL_NAMES $FEED_PKGS)"
# An image in out/ must have passed the checks below: remove the old ones first, and a failing check removes this one
rm -f /project/out/*-beryl-gl-*.img.gz
bash /project/scripts/10_build_base.sh

# ---- 4. check the built root filesystem ----
ROOT=$(ls -d "$IB"/build_dir/target-*/root-bcm27xx)
fail() { rm -f /project/out/*-beryl-gl-*.img.gz; echo "GRAFT CHECK FAILED (the image was removed from out/): $*"; exit 1; }
grep -A1 '^Package: nginx-ssl$' "$ROOT/usr/lib/opkg/status" | grep -q '^Version: 9:' \
  || fail "the feed's nginx-ssl was installed instead of GL's (no Lua module)"
grep -A1 '^Package: lua-eco$' "$ROOT/usr/lib/opkg/status" | grep -q 'Version: 3.19' || fail "lua-eco is not GL's 3.19"
for p in $PREFER; do
  [ "$p" = nginx-ssl ] && continue # checked above
  grep -A2 "^Package: $p\$" "$ROOT/usr/lib/opkg/status" | grep -q '^Version: 9:' || fail "$p is the feed's build, not GL's"
done
# GL's repeater waits for every radio it finds a wifi-features file for: only the Pi's one (files-gl) may exist
[ "$(cd "$ROOT/usr/share" && echo wifi-features-*)" = "wifi-features-radio0" ] || fail "wifi-features files other than radio0"
# Our stand-in RPC backends are copied over the packages' files, so they must never hide a real GL backend
for f in /project/files-gl/usr/lib/oui-httpd/rpc/*; do
  rpc=/usr/lib/oui-httpd/rpc/$(basename "$f")
  ! grep -qxF "$rpc" "$ROOT"/usr/lib/opkg/info/*.list || fail "files-gl$rpc hides a shipped package's file: delete the stand-in"
done
grep -q '/beryl/beryl.js' "$ROOT/www/gl_home.html" || fail "the Raspberry Pi overlay isn't loaded by gl_home.html"
# GL's picture of the Beryl must not come back: ours (files-gl) is the router in the UI
cmp -s /project/files-gl/www/model.svg "$ROOT/www/model.svg" || fail "GL's router picture replaced files-gl/www/model.svg"
# HAT option: off by default, no test hook, the login page's state link, no USB controller rebind (it kills USB)
[ "$(sed -n "s/^[[:space:]]*option enabled '\(.\)'/\1/p" "$ROOT/etc/config/beryl")" = 0 ] || fail "the HAT option isn't off by default"
[ ! -e "$ROOT/etc/beryl-hat-test-missing" ] || fail "the HAT test hook /etc/beryl-hat-test-missing is in the image"
[ "$(readlink "$ROOT/www/beryl-state.json")" = /tmp/beryl-state.json ] || fail "/www/beryl-state.json link missing"
! grep -q '^[^#]*dwc_otg' "$ROOT/usr/sbin/hat-usb-watch" || fail "hat-usb-watch rebinds dwc_otg"
for f in "$ROOT"/etc/uci-defaults/*; do
  case "$(basename "$f")" in
    zzz_init_portal_config|network_gl*|02_gl_wifi|99-firewall|zzz-firewall-security) fail "dangerous GL boot script shipped: $f" ;;
  esac
done
# a call, however indented (the function's definition "name() {" doesn't match)
! grep -qE '^[[:space:]]*set_lan_to_wan_forwarding_enabled([[:space:];]|$)' "$ROOT"/etc/uci-defaults/* \
  || fail "99-vpn-client still re-enables lan -> wan forwarding"
grep -qF 'config_set "$cfg" noresolv 1' "$ROOT/etc/init.d/dnsmasq" \
  || fail "dnsmasq takes noresolv from uci: GL's hotel login mode would leave the LAN's DNS open"
for s in beryl-guard beryl-wgwatch beryl-portal; do
  [ -x "$ROOT/etc/init.d/$s" ] && [ -n "$(find "$ROOT/etc/rc.d" -name "S??$s" -print -quit)" ] \
    || fail "service $s is missing or not enabled"
done
[ -x "$ROOT/usr/sbin/beryl-portal" ] && [ -x "$ROOT/usr/sbin/beryl-wgwatch" ] || fail "beryl helpers aren't executable"
[ -x "$ROOT/usr/libexec/rpcd/gl-clients" ] && [ -x "$ROOT/usr/bin/lua" ] \
  || fail "the LAN Clients count plugin (rpcd gl-clients) can't run"
grep -qF '"server" beryl_append_server' "$ROOT/etc/init.d/dnsmasq" \
  || fail "the LAN's dnsmasq takes unbound DNS servers from uci"
grep -qF beryl-lastreboot "$ROOT/etc/init.d/gl_timer" || fail "scheduled reboot has no guard against repeating"
grep -qF beryl_pf_ "$ROOT/usr/bin/port_forward.lua" && [ -x "$ROOT/usr/bin/port_forward.lua" ] \
  || fail "port_forward.lua isn't the Pi's (GL's needs its kernel module)"
[ -f "$ROOT/etc/config/port_forward" ] || fail "/etc/config/port_forward is missing"
[ ! -e "$ROOT/etc/firewall.pf" ] && [ ! -e "$ROOT/etc/firewall.security" ] \
  || fail "GL firewall include shipped"
for ko in wireguard tun veth; do
  [ -n "$(find "$ROOT/lib/modules" -name "$ko.ko" -print -quit)" ] || fail "kernel module $ko.ko is missing"
done
echo "uci-defaults in the image:"; ls "$ROOT/etc/uci-defaults" | sed 's/^/  /'
LEFT=$(grep -rlaF -e /proc/gl-hw-info -e /proc/gl-kmwan/ -e /proc/oui-tertf/ "$ROOT"/usr "$ROOT"/lib/functions "$ROOT"/www 2>/dev/null || true)
[ -z "$LEFT" ] || fail "rewritten /proc paths still present in: $LEFT"
echo "Graft checks passed. Image: out/*-beryl-gl-*.img.gz"
