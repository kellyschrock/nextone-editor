"""Command line interface.

    python -m nextone ports
    python -m nextone identity
    python -m nextone list [prefix]          # parameter table, no amp needed
    python -m nextone dump [prefix] [--raw]  # read values from the amp
    python -m nextone check                  # read everything, flag out-of-range values
    python -m nextone get <path>
    python -m nextone set <path> <value>
"""

from __future__ import annotations

import argparse
import sys

import mido

from . import protocol as proto
from .device import Nextone
from .params import PARAMS, find_leaves, get_param


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="nextone")
    ap.add_argument("--port", default="NEXTONE", help="substring of the MIDI port name")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("ports")
    sub.add_parser("identity")
    p = sub.add_parser("list"); p.add_argument("prefix", nargs="?", default="")
    p = sub.add_parser("dump"); p.add_argument("prefix", nargs="?", default=""); p.add_argument("--raw", action="store_true")
    sub.add_parser("check")
    p = sub.add_parser("get"); p.add_argument("path")
    p = sub.add_parser("set"); p.add_argument("path"); p.add_argument("value")
    a = ap.parse_args(argv)

    if a.cmd == "ports":
        print("inputs: ", mido.get_input_names())
        print("outputs:", mido.get_output_names())
        return 0

    if a.cmd == "list":
        for path, ref in PARAMS.items():
            if not a.prefix or path.startswith(a.prefix):
                p = ref.param
                print(f"{proto.to_wire(ref.addr):08X}  {path:55s} {p.min}..{p.max}  init={p.init!r}")
        return 0

    with Nextone(a.port) as amp:
        if a.cmd == "identity":
            print(amp.identity)
        elif a.cmd == "dump":
            for leaf in find_leaves(a.prefix, readable_only=True):
                vals = amp.read_raw_leaf(leaf) if a.raw else amp.read_leaf(leaf)
                for k, v in vals.items():
                    print(f"{leaf.path}.{k} = {v!r}")
        elif a.cmd == "check":
            bad = 0
            total = 0
            for leaf in find_leaves(readable_only=True):
                raws = amp.read_raw_leaf(leaf)
                for p in leaf.block.items:
                    total += 1
                    if not p.in_range(raws[p.key]):
                        bad += 1
                        print(f"OUT OF RANGE {leaf.path}.{p.key}: raw={raws[p.key]!r} "
                              f"display={p.from_raw(raws[p.key])!r} range={p.min}..{p.max}")
            print(f"{total} parameters read, {bad} out of range")
            return 1 if bad else 0
        elif a.cmd == "get":
            print(amp.get(a.path))
        elif a.cmd == "set":
            ref = get_param(a.path)
            value = a.value if ref.param.kind is proto.Kind.ASCII16 else int(a.value)
            amp.set(a.path, value)
            print(f"{a.path} = {amp.get(a.path)!r}" if ref.readable else f"{a.path} <- {value!r} (write-only)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
