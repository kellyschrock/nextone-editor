"""Talking to a connected Nextone over MIDI."""

from __future__ import annotations

import time

import mido

from . import protocol as proto
from .params import LeafBlock, ParamRef, find_leaves, get_param

PORT_MATCH = "NEXTONE"
SEND_INTERVAL = 0.02  # seconds between messages
READ_TIMEOUT = 2.0


class DeviceError(Exception):
    pass


def _find_port(names: list[str], match: str) -> str:
    for n in names:
        if match.upper() in n.upper():
            return n
    raise DeviceError(f"no MIDI port containing {match!r} (have: {names})")


class Nextone:
    def __init__(self, port_match: str = PORT_MATCH, device_id: int | None = None):
        self.inp = mido.open_input(_find_port(mido.get_input_names(), port_match))
        try:
            self.out = mido.open_output(_find_port(mido.get_output_names(), port_match))
        except Exception:
            self.inp.close()
            raise
        self._last_send = 0.0
        self.identity = None
        self.device_id = device_id if device_id is not None else self._identify()

    # ---- context manager

    def close(self):
        self.inp.close()
        self.out.close()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    # ---- low level

    def _send(self, data):
        wait = SEND_INTERVAL - (time.monotonic() - self._last_send)
        if wait > 0:
            time.sleep(wait)
        self.out.send(mido.Message("sysex", data=list(data)))
        self._last_send = time.monotonic()

    def _drain(self):
        for _ in self.inp.iter_pending():
            pass

    def _receive_sysex(self, deadline: float):
        while time.monotonic() < deadline:
            msg = self.inp.poll()
            if msg is None:
                time.sleep(0.002)
            elif msg.type == "sysex":
                return list(msg.data)
        return None

    def _identify(self) -> int:
        self._drain()
        self._send(proto.IDENTITY_REQUEST)
        deadline = time.monotonic() + READ_TIMEOUT
        while (r := self._receive_sysex(deadline)) is not None:
            # 7E <dev> 06 02 41 <family 2> <member 2> <rev 4>
            if len(r) >= 13 and r[0] == 0x7E and r[2:5] == [0x06, 0x02, proto.ROLAND_ID]:
                self.identity = {
                    "device_id": r[1],
                    "family": r[5:7],
                    "member": r[7:9],
                    "revision": r[9:13],
                }
                return r[1]
        raise DeviceError("no identity reply from amp")

    def read(self, addr: int, size: int) -> list[int]:
        """Read `size` bytes at linear `addr`. Handles replies split over several DT1s."""
        self._drain()
        self._send(proto.build_rq1(self.device_id, addr, size))
        buf: dict[int, int] = {}
        deadline = time.monotonic() + READ_TIMEOUT
        while len(buf) < size:
            r = self._receive_sysex(deadline)
            if r is None:
                raise DeviceError(f"timeout reading {size} bytes at {proto.to_wire(addr):08X} (got {len(buf)})")
            if not proto.is_dt1(r):
                continue
            a, data = proto.parse_dt1(r, self.device_id)
            for i, b in enumerate(data):
                if addr <= a + i < addr + size:
                    buf[a + i] = b
        return [buf[addr + i] for i in range(size)]

    def write(self, addr: int, data) -> None:
        self._send(proto.build_dt1(self.device_id, addr, data))

    # ---- parameter level

    def read_leaf(self, leaf: LeafBlock) -> dict[str, object]:
        """Read one leaf block. Returns {param key: display value}."""
        data = self.read(leaf.addr, leaf.size)
        out = {}
        for p in leaf.block.items:
            start = proto.to_linear(p.offset)
            raw = proto.decode_raw(data[start:start + p.kind.nbytes], p.kind)
            out[p.key] = p.from_raw(raw)
        return out

    def read_raw_leaf(self, leaf: LeafBlock) -> dict[str, object]:
        data = self.read(leaf.addr, leaf.size)
        out = {}
        for p in leaf.block.items:
            start = proto.to_linear(p.offset)
            out[p.key] = proto.decode_raw(data[start:start + p.kind.nbytes], p.kind)
        return out

    def dump(self, prefix: str = "") -> dict[str, object]:
        """Read every parameter under `prefix`. Returns {full path: display value}."""
        out = {}
        for leaf in find_leaves(prefix, readable_only=True):
            for k, v in self.read_leaf(leaf).items():
                out[f"{leaf.path}.{k}"] = v
        return out

    def get(self, path: str):
        ref: ParamRef = get_param(path)
        if not ref.readable:
            raise DeviceError(f"{path} is write-only (the amp does not answer reads)")
        raw = proto.decode_raw(self.read(ref.addr, ref.param.kind.nbytes), ref.param.kind)
        return ref.param.from_raw(raw)

    def set(self, path: str, value) -> None:
        ref: ParamRef = get_param(path)
        raw = ref.param.to_raw(value)  # validates range
        self.write(ref.addr, proto.encode_raw(raw, ref.param.kind))
