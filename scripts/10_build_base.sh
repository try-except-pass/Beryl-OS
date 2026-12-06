#!/usr/bin/env bash
# Phase 1: plain OpenWrt 24.10.8 travel-router image for the Raspberry Pi Zero 2 W
# (bcm27xx/bcm2710, "rpi-3" profile also boots the Zero 2 W) + Waveshare ETH/USB HUB HAT (B).
# Runs inside the builder container:  /project = this repo, /work = docker volume, output -> /project/out
set -euo pipefail

VER=24.10.8
IB=openwrt-imagebuilder-$VER-bcm27xx-bcm2710.Linux-x86_64
URL=https://downloads.openwrt.org/releases/$VER/targets/bcm27xx/bcm2710/$IB.tar.zst
SHA=a0b6d421da6bea1c4ce6be2f3ca66f49f48dfc2227b15b7a30f875b4dc4d3e2a

# Two builds at once corrupt each other: they share /work (opkg in one deletes files the other is installing)
if [ -z "${BERYL_LOCKED:-}" ]; then
  exec 9>/work/.build.lock
  flock -n 9 || { echo "Another build is running in this container volume"; exit 1; }
fi

cd /work
if [ ! -d "$IB" ]; then
  wget -q --show-progress -O ib.tar.zst "$URL"
  echo "$SHA  ib.tar.zst" | sha256sum -c -
  tar --zstd -xf ib.tar.zst && rm ib.tar.zst
fi
cd "$IB"

PACKAGES="
  kmod-usb-net-rtl8152 r8152-firmware usbutils
  kmod-usb-net-asix kmod-usb-net-asix-ax88179 kmod-usb-net-smsc95xx kmod-usb-net-cdc-ether
  kmod-brcmfmac cypress-firmware-43430-sdio brcmfmac-nvram-43430-sdio
  luci luci-ssl
  travelmate luci-app-travelmate
  wireguard-tools luci-proto-wireguard
  openvpn-mbedtls luci-app-openvpn
  tailscale kmod-tun ca-bundle
  iw nano htop
  kmod-fs-vfat kmod-nls-cp437 kmod-nls-iso8859-1
"
# Do NOT add `dtoverlay=dwc2,dr_mode=host` (Waveshare's advice for Raspberry Pi OS). OpenWrt's bcm27xx kernel
# only has the built-in dwc_otg USB driver, no dwc2. That overlay switches the USB port to dwc2, which leaves it
# with no driver, so the HAT never appears. dwc_otg already runs the port in host mode.
# An earlier build edited this template in place, so remove the line if it's there.
CFG=target/linux/bcm27xx/image/config.txt
sed -i '/^dtoverlay=dwc2/d' "$CFG"
! grep -q '^dtoverlay=dwc2' "$CFG" || { echo "FAILED to remove dwc2 overlay from $CFG"; exit 1; }

# Diagnostics without a serial cable: the green ACT LED shows a heartbeat once the kernel runs
# (rc.local later switches it to fast blinking when the boot finishes).
grep -q '^dtparam=act_led_trigger=heartbeat' "$CFG" || sed -i '/^\[all\]/a dtparam=act_led_trigger=heartbeat' "$CFG"
grep -q '^dtparam=act_led_trigger=heartbeat' "$CFG" || { echo "FAILED to set ACT LED heartbeat in $CFG"; exit 1; }

# Optional settings for Phase 2 (set by 20_graft_gl.sh). With none of them set, this builds the plain Phase 1 image.
#   EXTRA_PACKAGES   more packages (or -pkg removals) for this build
#   LOCAL_IPKS       directory of local .ipk files (GL repacks) offered to ImageBuilder
#   EXTRA_FILES      space-separated directories merged over /project/files
#   IMAGE_TAG        image name tag (default beryl)
#   ROOTFS_PARTSIZE  root partition size in MB (ImageBuilder default 104)
EXTRA_PACKAGES=${EXTRA_PACKAGES:-}
LOCAL_IPKS=${LOCAL_IPKS:-}
EXTRA_FILES=${EXTRA_FILES:-}
IMAGE_TAG=${IMAGE_TAG:-beryl}
ROOTFS_PARTSIZE=${ROOTFS_PARTSIZE:-}

# Local packages: always reset, so a Phase 1 build never sees stale GL packages (GL's newer lua-eco would win).
rm -rf packages/local
if [ -n "$LOCAL_IPKS" ]; then
  mkdir -p packages/local
  cp -a "$LOCAL_IPKS"/. packages/local/
fi
# package_index signs the index with ImageBuilder's local key, which only `make image` creates: on a fresh ImageBuilder
# it doesn't exist yet and package_index fails silently. _check_keys creates it (ImageBuilder's own target).
make -s _check_keys || { echo "_check_keys FAILED"; exit 1; }
make package_index >/dev/null || { echo "package_index FAILED (run 'make package_index' in the ImageBuilder for the error)"; exit 1; }

# Always built from a copy: the NTFS project mount can lose exec bits
FILES_DIR=/work/files-merged
rm -rf "$FILES_DIR"
mkdir -p "$FILES_DIR"
cp -a /project/files/. "$FILES_DIR"/
for d in $EXTRA_FILES; do cp -a "$d"/. "$FILES_DIR"/; done
chmod 755 "$FILES_DIR"/etc/uci-defaults/* "$FILES_DIR"/etc/init.d/* "$FILES_DIR"/usr/sbin/* \
  "$FILES_DIR"/usr/libexec/rpcd/* "$FILES_DIR"/usr/bin/* 2>/dev/null || true

# No silent dropping: a wrong package name must fail the build, not ship an image without its Wi-Fi/Ethernet drivers.
FINAL=$(echo $PACKAGES $EXTRA_PACKAGES)

make image PROFILE=rpi-3 PACKAGES="$FINAL" FILES="$FILES_DIR" EXTRA_IMAGE_NAME="$IMAGE_TAG" \
  ${ROOTFS_PARTSIZE:+ROOTFS_PARTSIZE=$ROOTFS_PARTSIZE} || { echo "BUILD FAILED"; exit 1; }
ROOT=$(ls -d build_dir/target-*/root-bcm27xx)
# Verify the drivers the Pi needs are really in the image (Wi-Fi and HAT Ethernet)
# (No `find | grep -q`: with pipefail, grep exiting early gives find SIGPIPE and a false failure.)
for mod in brcmfmac r8152; do
  [ -n "$(find "$ROOT/lib/modules" -name "${mod}.ko*" -print -quit)" ] \
    || { echo "MISSING KERNEL MODULE: $mod"; exit 1; }
done
echo "Driver check passed: brcmfmac and r8152 present."

# ABI gate: every program and library must find the shared libraries it needs inside the image.
python3 - "$ROOT" <<'PY'
import os, subprocess, sys
root = sys.argv[1]
dirs = ["lib", "usr/lib", "usr/local/lib"]
pathfile = os.path.join(root, "etc/ld-musl-aarch64.path")
if os.path.exists(pathfile):
    dirs += [l.strip().lstrip("/") for l in open(pathfile) if l.strip()]
have = set()
for d in dirs:
    p = os.path.join(root, d)
    if os.path.isdir(p):
        have.update(os.listdir(p))
bad, checked = [], 0
for dp, dn, fn in os.walk(root):
    for f in fn:
        full = os.path.join(dp, f)
        if os.path.islink(full) or f.endswith(".ko"):
            continue
        try:
            with open(full, "rb") as fh:
                if fh.read(4) != b"\x7fELF":
                    continue
        except OSError:
            continue
        out = subprocess.run(["readelf", "-dW", full], capture_output=True, text=True).stdout
        checked += 1
        # A program may name its own library directory (RUNPATH), e.g. /usr/lib/sudo
        extra = set()
        for line in out.splitlines():
            if "(RUNPATH)" in line or "(RPATH)" in line:
                for d in line.split("[", 1)[1].rstrip("]").split(":"):
                    p = os.path.join(root, d.replace("$ORIGIN", "/" + os.path.relpath(dp, root)).lstrip("/"))
                    if os.path.isdir(p):
                        extra.update(os.listdir(p))
        for line in out.splitlines():
            if "(NEEDED)" in line:
                lib = line.split("[", 1)[1].rstrip("]")
                if lib not in have and lib not in extra:
                    bad.append(f"{os.path.relpath(full, root)}: missing {lib}")
print(f"ABI gate: {checked} ELF files checked")
if bad:
    print("ABI GATE FAILED:\n  " + "\n  ".join(bad))
    sys.exit(1)
PY

# Size gate: the settings overlay lives in the root partition after the squashfs. Keep enough room for it.
SQ=$(stat -c %s "$(ls -d build_dir/target-*/linux-bcm27xx_bcm2710)/root.squashfs")
PART_MB=${ROOTFS_PARTSIZE:-104}
FREE_MB=$(( PART_MB - SQ / 1048576 ))
echo "Size: squashfs $((SQ / 1048576)) MB, root partition $PART_MB MB, about $FREE_MB MB left for settings"
[ "$FREE_MB" -ge 40 ] || { echo "SIZE GATE FAILED: less than 40 MB left for settings (raise ROOTFS_PARTSIZE)"; exit 1; }

mkdir -p /project/out
# Pad the image with zeros to the end of its last partition. ImageBuilder's file stops right after the squashfs,
# but the root partition runs further. Flashing then leaves the card's old data in the overlay area, and fstools
# finds a stale ext4 there ("bad geometry ... mount_root: failed to mount"), so nothing can be saved: no network
# config, no uci-defaults, no DHCP/SSH. Full-size zeros make every flash start clean.
SRC=$(ls bin/targets/bcm27xx/bcm2710/*-"$IMAGE_TAG"-bcm27xx-*squashfs-factory.img.gz)
RAW=/work/factory-$IMAGE_TAG.img
gunzip -c "$SRC" > "$RAW" || [ $? -eq 2 ]
python3 - "$RAW" <<'PY'
import struct, sys
path = sys.argv[1]
with open(path, "r+b") as f:
    mbr = f.read(512)
    end = 0
    for i in range(4):
        e = mbr[446 + i * 16: 446 + (i + 1) * 16]
        start, size = struct.unpack("<II", e[8:16])
        if e[4]:
            end = max(end, (start + size) * 512)
    f.seek(0, 2)
    before = f.tell()
    if end > before:
        f.truncate(end)
    print(f"padded image from {before} to {max(end, before)} bytes")
PY
gzip -9 -n -c "$RAW" > "/project/out/$(basename "$SRC")"
rm -f "$RAW"
gzip -t "/project/out/$(basename "$SRC")"
ls -l /project/out/
echo "Image ready in out/ - flash it with Raspberry Pi Imager or balenaEtcher."
