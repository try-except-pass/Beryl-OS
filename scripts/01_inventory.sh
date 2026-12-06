#!/usr/bin/env bash
# Phase 0: unpack the GL rootfs (case-sensitive Docker volume) and look for hardware coupling.
# Runs inside the builder container:  /project = this repo, /work = docker volume.
set -euo pipefail

ROOT=/work/gl-rootfs
OUT=/project/notes/inventory-raw.txt
IMG=$(ls /project/gl-rom/*op24*.bin 2>/dev/null | sort | tail -n1 || true)

rm -rf "$ROOT" && mkdir -p "$ROOT"
if [ -n "$IMG" ]; then
  # Source B: official GL sysupgrade image (tar with kernel + squashfs root)
  echo "Unpacking $(basename "$IMG")"
  T=/work/gl-img && rm -rf "$T" && mkdir -p "$T"
  tar -C "$T" -xf "$IMG"
  file "$T"/sysupgrade-*/root
  # We aren't root, so creating device nodes (/dev/console etc.) fails. Those aren't needed for the inventory,
  # so ignore those errors and keep extracting.
  unsquashfs -ignore-errors -no-exit-code -f -d "$ROOT" "$T"/sysupgrade-*/root >/dev/null 2>"$T/unsquash.err" || true
  grep -v 'could not create' "$T/unsquash.err" | tail -n5 || true
elif [ -f /project/gl-rom/gl-rom.tar.gz ]; then
  # Source A: /rom copied from the router
  tar -C "$ROOT" -xzf /project/gl-rom/gl-rom.tar.gz 2>/dev/null || true
else
  echo "No firmware found in gl-rom/"; exit 1
fi
[ -f "$ROOT/etc/openwrt_release" ] || { echo "Rootfs extraction failed"; exit 1; }

{
echo "===== openwrt_release";   cat "$ROOT/etc/openwrt_release"
echo "===== glversion";         cat "$ROOT/etc/glversion" 2>/dev/null || true
echo "===== arch";              cat "$ROOT/etc/opkg/arch.conf" 2>/dev/null || true
echo "===== musl";              ls "$ROOT"/lib/ld-musl-* "$ROOT"/lib/libc.so 2>/dev/null || true

STATUS="$ROOT/usr/lib/opkg/status"
echo "===== GL packages (gl-*, oui-*, gl-sdk4-*, glinet)"
grep '^Package:' "$STATUS" | awk '{print $2}' | grep -Ei '^(gl-|oui|gl_|glinet|tailscale)' | sort

echo "===== kmods required by the firmware"
grep '^Package: kmod-' "$STATUS" | awk '{print $2}' | sort

echo "===== GL package dependencies (non-GL)"
awk '/^Package:/{p=$2} /^Depends:/{if (p ~ /^(gl-|oui|glinet)/) {sub(/^Depends: /,""); print p": "$0}}' "$STATUS"

grepc() { # label, pattern
  echo "===== coupling: $1"
  grep -rIlE "$2" "$ROOT"/etc "$ROOT"/usr/lib/lua "$ROOT"/usr/share "$ROOT"/usr/bin "$ROOT"/usr/sbin "$ROOT"/lib 2>/dev/null \
    | sed "s#^$ROOT##" | sort | head -n 60 || true
}
grepc "gl-hw-info / proc"      'gl-hw-info|/proc/gl'
grepc "board name / model"     'board_name|mt3000|MT3000'
grepc "flash partitions"       '/dev/mtd|"art"|\bart\b.*mtd|factory|fw_printenv|fw_setenv'
grepc "LEDs / buttons / gpio"  '/sys/class/leds|gpio|gl_button|switch-button'
grepc "MTK Wi-Fi (bad sign)"   'apcli|\bra0\b|\brax0\b|iwpriv|mtwifi|/etc/wireless/mediatek|mtkwifi'
grepc "nl80211/mac80211 Wi-Fi" 'wpa_supplicant|hostapd|mac80211|iw dev'
grepc "upgrade / cloud"        'goodcloud|sysupgrade|fw-download|firmware.*check|ota'

echo "===== ELF binaries that GL added (arch check)"
for f in $(grep -h -v '/$' "$ROOT"/usr/lib/opkg/info/{gl-,oui}*.list 2>/dev/null | sort -u | head -n 400); do
  [ -f "$ROOT$f" ] && file -b "$ROOT$f" | grep -q ELF && echo "$f: $(file -b "$ROOT$f" | cut -c1-80)"
done | head -n 80 || true
} > "$OUT" 2>&1 || true

echo "Wrote $OUT ($(wc -l < "$OUT") lines)"
