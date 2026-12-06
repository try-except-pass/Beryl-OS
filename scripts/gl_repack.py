#!/usr/bin/env python3
"""Repack packages installed in GL's firmware root filesystem back into .ipk files for ImageBuilder.

GL doesn't publish its 4.x packages, but its firmware keeps the opkg database (usr/lib/opkg/info/<pkg>.control,
.list, .conffiles, .postinst, ...). This rebuilds an installable .ipk from that data and the installed files.
Runs inside the builder container. Output stays in /work (never in the repo: GL's binaries are personal-use only).

usage: gl_repack.py --rootfs /work/gl-rootfs --out DIR [options] PKG [PKG ...]
  --drop-dep PKG       remove this dependency everywhere (kmod-* deps are always removed)
  --exclude REGEX      leave out installed files whose path matches
  --prefer PKG         give this package an opkg epoch (9:) so it beats a feed package with the same name
  --rewrite OLD=NEW    same-length byte replacement in every shipped file (text, ELF, Lua bytecode)
  --policy FILE        python file with GL-specific rules (see scripts/gl_policy.py):
                         BOOT_ALLOW, PATCHES, ADD_DEPS, UI_ONLY, SYNTH, POSTINST_EXTRA
  --synth NAME         build a synthetic package defined in the policy's SYNTH
"""
import argparse, importlib.util, io, os, re, sys, tarfile

SCRIPTS = ("preinst", "postinst", "prerm", "postrm")
# Boot-time paths: shipped only when the policy whitelists them (BOOT_ALLOW). Every drop is printed.
BOOT_RE = re.compile(r"^/(etc/(uci-defaults|init\.d|hotplug\.d|board\.d|rc\.button|gl-switch\.d|modules(-boot)?\.d"
                     r"|gl_crontabs|crontabs|udhcpc\.user\.d)|lib/preinit)/")
DEFAULT_POSTINST = """#!/bin/sh
[ "${IPKG_NO_SCRIPT}" = "1" ] && exit 0
[ -s ${IPKG_INSTROOT}/lib/functions.sh ] || exit 0
. ${IPKG_INSTROOT}/lib/functions.sh
default_postinst $0 $@
"""
DEFAULT_PRERM = """#!/bin/sh
[ -s ${IPKG_INSTROOT}/lib/functions.sh ] || exit 0
. ${IPKG_INSTROOT}/lib/functions.sh
default_prerm $0 $@
"""


class Policy:
    BOOT_ALLOW, PATCHES, ADD_DEPS, UI_ONLY, SYNTH, POSTINST_EXTRA = set(), {}, {}, set(), {}, {}

    @classmethod
    def load(cls, path):
        p = cls()
        if path:
            spec = importlib.util.spec_from_file_location("gl_policy", path)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            for name in ("BOOT_ALLOW", "PATCHES", "ADD_DEPS", "UI_ONLY", "SYNTH", "POSTINST_EXTRA"):
                if hasattr(mod, name):
                    setattr(p, name, getattr(mod, name))
        return p


def read(path):
    with open(path, encoding="utf-8", errors="replace") as f:
        return f.read()


def parse_control(text):
    fields, order, key = {}, [], None
    for line in text.splitlines():
        if line.startswith((" ", "\t")) and key:
            fields[key] += "\n" + line
        elif ":" in line:
            key, val = line.split(":", 1)
            fields[key] = val.strip()
            order.append(key)
    return fields, order


def filter_depends(dep_str, drop):
    keep = []
    for item in [d.strip() for d in dep_str.split(",") if d.strip()]:
        alts = [a.strip() for a in item.split("|")]
        alts = [a for a in alts if not (a.split()[0].startswith("kmod-") or a.split()[0] in drop)]
        if alts:
            keep.append(" | ".join(alts))
    return ", ".join(keep)


def blob(tar, name, data, mode=0o644):
    ti = tarfile.TarInfo(name)
    ti.size, ti.mode, ti.mtime = len(data), mode, 0
    tar.addfile(ti, io.BytesIO(data))


def targz(build):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", format=tarfile.GNU_FORMAT) as tar:
        build(tar)
    return buf.getvalue()


class Repacker:
    def __init__(self, a):
        self.a = a
        self.policy = Policy.load(a.policy)
        self.rewrites = []
        for r in a.rewrite:
            old, new = r.split("=", 1)
            if len(old) != len(new):
                sys.exit(f"ERROR: --rewrite must keep the length: {old!r} ({len(old)}) vs {new!r} ({len(new)})")
            self.rewrites.append((old.encode(), new.encode()))
        self.patched = set()
        self.rewrite_hits = {}
        self.leftover_proc = {}

    # ---- file content: policy patch, then same-length rewrites ----
    def content(self, path, data):
        patch = self.policy.PATCHES.get(path)
        if patch:
            data = patch(data)
            self.patched.add(path)
        for old, new in self.rewrites:
            n = data.count(old)
            if n:
                data = data.replace(old, new)
                self.rewrite_hits[path] = self.rewrite_hits.get(path, 0) + n
        for m in set(re.findall(rb"/proc/(?:gl-|oui-|dns_mark)[A-Za-z0-9_./-]*", data)):
            self.leftover_proc.setdefault(m.decode(errors="replace"), set()).add(path)
        return data

    def add_files(self, tar, root, files):
        seen = set()
        for rel in sorted(files):
            parts = rel.split("/")
            for i in range(1, len(parts)):
                d = "/".join(parts[:i])
                if d not in seen:  # always 0755: unsquashfs ran as non-root, extracted dir modes aren't GL's
                    seen.add(d)
                    ti = tarfile.TarInfo("./" + d)
                    ti.type, ti.mode, ti.mtime = tarfile.DIRTYPE, 0o755, 0
                    tar.addfile(ti)
            if rel in seen:
                continue
            seen.add(rel)
            full = os.path.join(root, rel)
            ti = tar.gettarinfo(full, arcname="./" + rel)
            ti.uid = ti.gid = 0
            ti.uname = ti.gname = "root"
            ti.mtime = 0
            if ti.isreg():
                with open(full, "rb") as f:
                    data = self.content("/" + rel, f.read())
                ti.size = len(data)
                tar.addfile(ti, io.BytesIO(data))
            else:
                tar.addfile(ti)

    def select_files(self, listed):
        files, dropped, missing = [], [], []
        for path in listed:
            rel = path.lstrip("/")
            if any(re.search(x, path) for x in self.a.exclude):
                dropped.append(path)
            elif BOOT_RE.search(path) and path not in self.policy.BOOT_ALLOW:
                dropped.append(path)
            elif not os.path.lexists(os.path.join(self.a.rootfs, rel)):
                missing.append(path)
            else:
                files.append(rel)
        return files, dropped, missing

    def write_ipk(self, pkg, fields, order, files, conffiles, scripts):
        root = self.a.rootfs
        drop = set(self.a.drop_dep)
        deps = fields.get("Depends", "")
        if pkg in self.policy.UI_ONLY:
            deps = "libc, gl-sdk4-ui-core"
        deps = filter_depends(deps, drop)
        extra = [d for d in self.policy.ADD_DEPS.get(pkg, []) if d not in deps]
        deps = ", ".join([x for x in [deps] + extra if x])
        if deps:
            fields["Depends"] = deps
            if "Depends" not in order:
                order.insert(2, "Depends")
        elif "Depends" in fields:
            del fields["Depends"]
            order.remove("Depends")
        if pkg in self.a.prefer and not fields["Version"].startswith("9:"):
            fields["Version"] = "9:" + fields["Version"]
        if not fields.get("Description"):
            fields["Description"] = f"{pkg} (repacked from GL firmware)"
            if "Description" not in order:
                order.append("Description")
        fields["Installed-Size"] = str(sum(os.lstat(os.path.join(root, f)).st_size for f in files))
        control = "".join(f"{k}: {fields[k]}\n" for k in order if k in fields)

        scripts = dict(scripts)
        scripts.setdefault("postinst", DEFAULT_POSTINST)
        scripts.setdefault("prerm", DEFAULT_PRERM)
        if pkg in self.policy.POSTINST_EXTRA:
            body = scripts["postinst"].rstrip("\n").split("\n")
            # run our extra lines before the package's own postinst body (after the shebang)
            scripts["postinst"] = "\n".join(body[:1] + [self.policy.POSTINST_EXTRA[pkg].rstrip("\n")] + body[1:]) + "\n"

        def build_control(tar):
            blob(tar, "./control", control.encode())
            kept = [c for c in conffiles if c.lstrip("/") in files]
            if kept:
                blob(tar, "./conffiles", ("\n".join(kept) + "\n").encode())
            for s in SCRIPTS:
                if s in scripts:
                    blob(tar, "./" + s, scripts[s].encode(), 0o755)

        def build_outer(tar):
            blob(tar, "./debian-binary", b"2.0\n")
            blob(tar, "./data.tar.gz", targz(lambda t: self.add_files(t, root, files)))
            blob(tar, "./control.tar.gz", targz(build_control))

        ver = fields["Version"].split(":", 1)[-1]
        name = f"{pkg}_{ver}_{fields.get('Architecture', 'all')}.ipk"
        with open(os.path.join(self.a.out, name), "wb") as f:
            f.write(targz(build_outer))
        return name

    def repack(self, pkg):
        info = os.path.join(self.a.rootfs, "usr/lib/opkg/info")
        ctl_path = os.path.join(info, pkg + ".control")
        if not os.path.exists(ctl_path):
            sys.exit(f"ERROR: {pkg} is not installed in {self.a.rootfs}")
        fields, order = parse_control(read(ctl_path))
        lst = os.path.join(info, pkg + ".list")
        listed = [l.split("\t")[0].strip() for l in (read(lst).splitlines() if os.path.exists(lst) else [])]
        files, dropped, missing = self.select_files([p for p in listed if p])
        cf = os.path.join(info, pkg + ".conffiles")
        conffiles = read(cf).split() if os.path.exists(cf) else []
        scripts = {}
        for s in SCRIPTS:
            sp = os.path.join(info, f"{pkg}.{s}")
            if os.path.exists(sp):
                scripts[s] = read(sp)
        name = self.write_ipk(pkg, fields, order, files, conffiles, scripts)
        self.report(name, files, dropped, missing)

    def synth(self, pkg):
        spec = self.policy.SYNTH.get(pkg)
        if not spec:
            sys.exit(f"ERROR: no SYNTH entry for {pkg} in the policy")
        fields = dict(spec["control"])
        fields.setdefault("Package", pkg)
        order = ["Package", "Version", "Depends", "Section", "Architecture", "Description"]
        order += [k for k in fields if k not in order]
        if not fields.get("Description"):
            sys.exit(f"ERROR: synthetic package {pkg} needs a Description (ipkg-make-index skips it otherwise)")
        files, dropped, missing = self.select_files(spec["files"])
        if missing:
            sys.exit(f"ERROR: synthetic package {pkg}: files missing from the GL rootfs: {missing}")
        name = self.write_ipk(pkg, fields, order, files, spec.get("conffiles", []), spec.get("scripts", {}))
        self.report(name, files, dropped, missing)

    @staticmethod
    def report(name, files, dropped, missing):
        note = f"  ({len(dropped)} dropped)" if dropped else ""
        note += f"  ({len(missing)} listed but missing)" if missing else ""
        print(f"{name}: {len(files)} files{note}")
        for p in dropped:
            print(f"    DROPPED {p}")

    def finish(self):
        for path, n in sorted(self.rewrite_hits.items()):
            print(f"  rewrote {n}x in {path}")
        problems = 0
        for path in self.policy.PATCHES:
            if path not in self.patched:
                # a patch that was never applied would ship the unpatched GL file without a word
                print(f"ERROR: patch target {path} is not in this repack set")
                problems += 1
        olds = [o.decode() for o, _ in self.rewrites]
        for s, paths in sorted(self.leftover_proc.items()):
            if any(s.startswith(o) for o in olds):
                print(f"ERROR: {s} still present in {sorted(paths)}")
                problems += 1
            else:
                print(f"  warning: {s} (no replacement) used by {len(paths)} file(s), e.g. {sorted(paths)[0]}")
        if problems:
            sys.exit(1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rootfs", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--drop-dep", action="append", default=[])
    ap.add_argument("--exclude", action="append", default=[])
    ap.add_argument("--prefer", action="append", default=[])
    ap.add_argument("--rewrite", action="append", default=[])
    ap.add_argument("--policy")
    ap.add_argument("--synth", action="append", default=[])
    ap.add_argument("packages", nargs="*")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    r = Repacker(a)
    for pkg in a.packages:
        r.repack(pkg)
    for pkg in a.synth:
        r.synth(pkg)
    r.finish()


if __name__ == "__main__":
    main()
