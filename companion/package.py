#!/usr/bin/env python3
"""Pack the two Vetro Root Companion TPKs into dist/.

The install TPK carries the UI app, the on-boot service and the payloads; the
restore TPK carries the same app built with RESTORE and a manifest whose label
says Restore. Both are unsigned: an owner signs them with their own profile.
"""
import hashlib
import os
import re
import subprocess
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, 'src')
DIST = os.path.join(HERE, 'dist')
# The recovered Tizen 3.1 .NET host and the shim library are the ones the app package ships to the
# same TVs, so the repository keeps a single copy: app/native/.
NATIVE = os.path.join(HERE, os.pardir, 'app', 'native')


def manifest_version(manifest):
    text = open(os.path.join(SRC, manifest), encoding='utf-8').read()
    return re.search(r'<manifest package="[^"]+" version="([0-9.]+)"', text).group(1)


def build(outdir, project, constants=None):
    args = ['dotnet', 'build', os.path.join(SRC, project), '-c', 'Release', '-o', outdir,
            '--nologo', '-v', 'quiet']
    if constants:
        args.append('-p:DefineConstants=' + constants)
    subprocess.run(args, check=True)


def pack(tpk, entries):
    with zipfile.ZipFile(os.path.join(DIST, tpk), 'w', zipfile.ZIP_DEFLATED) as z:
        for name, path in entries:
            z.write(path, name) if path else z.writestr(name, '')
    print('wrote', os.path.join('dist', tpk),
          'sha256', hashlib.sha256(open(os.path.join(DIST, tpk), 'rb').read()).hexdigest())


def app_entries(outdir):
    """The files a Tizen .NET app package needs, whatever the variant."""
    icon = os.path.join(SRC, 'icon.png')
    return [
        ('res/', None), ('res/icon.png', icon),
        ('bin/', None),
        ('bin/VetroPhysmapProbe.dll', os.path.join(outdir, 'VetroPhysmapProbe.dll')),
        ('bin/VetroPhysmapProbe.deps.json', os.path.join(outdir, 'VetroPhysmapProbe.deps.json')),
        ('bin/VetroPhysmapProbe.runtimeconfig.json', os.path.join(outdir, 'VetroPhysmapProbe.runtimeconfig.json')),
        ('lib/', None), ('shared/', None), ('shared/res/', None),
        ('shared/res/icon.png', icon),
        ('VetroPhysmapProbe.deps.json', os.path.join(outdir, 'VetroPhysmapProbe.deps.json')),
    ]


def main():
    os.makedirs(DIST, exist_ok=True)
    version = manifest_version('tizen-manifest.xml')
    if version != manifest_version('tizen-manifest-restore.xml'):
        raise SystemExit('the two manifests disagree on the version')

    build_dir = os.path.join(HERE, 'build')
    restore_dir = os.path.join(HERE, 'build-restore')
    svc_dir = os.path.join(HERE, 'svc-build')
    r12_dir = os.path.join(HERE, 'r12probe-build')
    build(build_dir, 'VetroPhysmapProbe.csproj')
    build(svc_dir, 'PhysmapSvc.csproj', constants='SERVICE')
    build(r12_dir, os.path.join('r12probe', 'r12probe.csproj'))

    install = [
        ('tizen-manifest.xml', os.path.join(SRC, 'tizen-manifest.xml')),
        *app_entries(build_dir),
        ('bin/dotnet1720', os.path.join(NATIVE, 'dotnet1720')),
        ('bin/libsystemd-shared-244.so', os.path.join(NATIVE, 'libsystemd-shared-244.so')),
        ('bin/PhysmapSvc.dll', os.path.join(svc_dir, 'PhysmapSvc.dll')),
        ('bin/PhysmapSvc.deps.json', os.path.join(svc_dir, 'PhysmapSvc.deps.json')),
        ('bin/PhysmapSvc.runtimeconfig.json', os.path.join(svc_dir, 'PhysmapSvc.runtimeconfig.json')),
        ('bin/R12Probe.dll', os.path.join(r12_dir, 'R12Probe.dll')),
        ('bin/R12Probe.runtimeconfig.json', os.path.join(r12_dir, 'R12Probe.runtimeconfig.json')),
        ('bin/R12Probe.deps.json', os.path.join(r12_dir, 'R12Probe.deps.json')),
        ('bin/vetro-cve.elf', os.path.join(SRC, 'vetro-cve.elf')),
        ('bin/vetro-physprobe.elf', os.path.join(SRC, 'vetro-physprobe.elf')),
    ]
    pack('VetroPhysmapPersist-%s.tpk' % version, install)

    build(restore_dir, 'VetroPhysmapProbe.csproj', constants='RESTORE')
    pack('VetroPhysmapPersistRestore-%s.tpk' % version,
         [('tizen-manifest.xml', os.path.join(SRC, 'tizen-manifest-restore.xml')), *app_entries(restore_dir)])

    for outdir in (build_dir, restore_dir):
        dll = open(os.path.join(outdir, 'VetroPhysmapProbe.dll'), 'rb').read()
        print(os.path.basename(outdir), 'dll sha256', hashlib.sha256(dll).hexdigest())


if __name__ == '__main__':
    main()
