#!/usr/bin/env python3
"""Let T3 Code's Linux program start on Oracle's UEK kernel.

UEK refuses a program whose last ELF note segment is over 4 MiB on disk, and T3 Code keeps its
JavaScript in one (https://github.com/pingdotgg/t3code/issues/12628). This shortens that segment's
size on disk to end before the large note. The size in memory, which the program reads it by, stays.
Run it again after every T3 Code update.

    python3 scripts/t3-uek-fix.py <path to the t3 executable>
"""
import os
import shutil
import struct
import sys
import tempfile

LIMIT = 4 * 1024 * 1024
PT_NOTE = 4


def patches(f):
    """(offset of p_filesz, new value) for each note segment that is too large."""
    head = f.read(64)
    if len(head) < 64 or head[:6] != b"\x7fELF\x02\x01":
        raise SystemExit("not a 64-bit little-endian ELF program")
    (phoff,) = struct.unpack_from("<Q", head, 32)
    phentsize, phnum = struct.unpack_from("<HH", head, 54)
    out = []
    for i in range(phnum):
        at = phoff + i * phentsize
        f.seek(at)
        p_type, _, offset, _, _, filesz, _, _ = struct.unpack("<IIQQQQQQ", f.read(56))
        if p_type != PT_NOTE or filesz <= LIMIT:
            continue
        end = 0
        while end < filesz:
            f.seek(offset + end)
            namesz, descsz, _ = struct.unpack("<III", f.read(12))
            size = 12 + ((namesz + 3) & ~3) + ((descsz + 3) & ~3)
            if end + size > LIMIT:
                break
            end += size
        out.append((at + 32, end))
    return out


def main():
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    path = os.path.realpath(sys.argv[1])
    with open(path, "rb") as f:
        todo = patches(f)
    if not todo:
        print("nothing to change")
        return
    # a new file in its place: a running t3 keeps the old one, and a crash leaves one whole
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path))
    os.close(fd)
    try:
        shutil.copy2(path, tmp)
        with open(tmp, "r+b") as f:
            for at, size in todo:
                f.seek(at)
                f.write(struct.pack("<Q", size))
        os.replace(tmp, path)
    except BaseException:
        os.unlink(tmp)
        raise
    print(f"changed {len(todo)} size field(s) in {path}")


if __name__ == "__main__":
    main()
