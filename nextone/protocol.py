"""Roland SysEx framing for the BOSS Nextone Special.

Addresses on the wire are four 7-bit bytes ("wire" form, e.g. 0x60000400).
Arithmetic on addresses must be done on the packed 28-bit integer ("linear"
form), otherwise adding offsets can carry into bit 7 of a byte.
"""

from __future__ import annotations

from enum import Enum

ROLAND_ID = 0x41
MODEL_ID = (0x00, 0x00, 0x00, 0x57)
CMD_RQ1 = 0x11
CMD_DT1 = 0x12

IDENTITY_REQUEST = (0x7E, 0x7F, 0x06, 0x01)  # Universal non-realtime, without F0/F7


class Kind(Enum):
    INT1 = 1  # one 7-bit byte
    INT2 = 2  # two bytes, 7 bits each, MSB first
    ASCII16 = 16  # 16 ASCII characters, space padded

    @property
    def nbytes(self) -> int:
        return self.value


def to_linear(wire: int) -> int:
    """0x60000400 (four 7-bit bytes) -> packed 28-bit integer."""
    return (
        ((wire >> 24) & 0x7F) << 21
        | ((wire >> 16) & 0x7F) << 14
        | ((wire >> 8) & 0x7F) << 7
        | (wire & 0x7F)
    )


def to_wire(linear: int) -> int:
    """Packed 28-bit integer -> four 7-bit bytes as one int."""
    if not 0 <= linear < (1 << 28):
        raise ValueError(f"address out of range: {linear}")
    return (
        ((linear >> 21) & 0x7F) << 24
        | ((linear >> 14) & 0x7F) << 16
        | ((linear >> 7) & 0x7F) << 8
        | (linear & 0x7F)
    )


def seven_bit_bytes(linear: int) -> list[int]:
    """Packed integer -> list of four 7-bit bytes (MSB first)."""
    w = to_wire(linear)
    return [(w >> 24) & 0x7F, (w >> 16) & 0x7F, (w >> 8) & 0x7F, w & 0x7F]


def from_seven_bit_bytes(b: list[int] | tuple[int, ...]) -> int:
    """Four 7-bit bytes (MSB first) -> packed integer."""
    return (b[0] << 21) | (b[1] << 14) | (b[2] << 7) | b[3]


def checksum(data) -> int:
    return (128 - sum(data) % 128) % 128


def build_rq1(device_id: int, addr: int, size: int) -> list[int]:
    """SysEx data (without F0/F7) requesting `size` bytes at linear `addr`."""
    body = seven_bit_bytes(addr) + seven_bit_bytes(size)
    return [ROLAND_ID, device_id, *MODEL_ID, CMD_RQ1, *body, checksum(body)]


def build_dt1(device_id: int, addr: int, data) -> list[int]:
    """SysEx data (without F0/F7) writing `data` bytes at linear `addr`."""
    data = list(data)
    if any(not 0 <= x < 128 for x in data):
        raise ValueError(f"data bytes must be 7-bit: {data}")
    body = seven_bit_bytes(addr) + data
    return [ROLAND_ID, device_id, *MODEL_ID, CMD_DT1, *body, checksum(body)]


class ProtocolError(Exception):
    pass


def parse_dt1(msg, device_id: int | None = None) -> tuple[int, list[int]]:
    """Parse SysEx data (without F0/F7). Returns (linear addr, data bytes)."""
    msg = list(msg)
    if len(msg) < 12:
        raise ProtocolError(f"message too short: {msg}")
    if msg[0] != ROLAND_ID or tuple(msg[2:6]) != MODEL_ID or msg[6] != CMD_DT1:
        raise ProtocolError("not a Nextone DT1 message")
    if device_id is not None and msg[1] != device_id:
        raise ProtocolError(f"device id {msg[1]:02X} != {device_id:02X}")
    body = msg[7:-1]
    if checksum(body) != msg[-1]:
        raise ProtocolError("checksum mismatch")
    return from_seven_bit_bytes(body[:4]), body[4:]


def is_dt1(msg) -> bool:
    msg = list(msg)
    return len(msg) >= 12 and msg[0] == ROLAND_ID and tuple(msg[2:6]) == MODEL_ID and msg[6] == CMD_DT1


def encode_raw(raw, kind: Kind) -> list[int]:
    if kind is Kind.INT1:
        return [raw & 0x7F]
    if kind is Kind.INT2:
        return [(raw >> 7) & 0x7F, raw & 0x7F]
    if kind is Kind.ASCII16:
        s = str(raw)[:16].ljust(16)
        out = [ord(c) for c in s]
        if any(c > 0x7F for c in out):
            raise ValueError(f"non-ASCII characters in {s!r}")
        return out
    raise ValueError(kind)


def decode_raw(data, kind: Kind):
    data = list(data)
    if len(data) != kind.nbytes:
        raise ValueError(f"{kind.name} needs {kind.nbytes} bytes, got {len(data)}")
    if kind is Kind.INT1:
        return data[0]
    if kind is Kind.INT2:
        return (data[0] << 7) | data[1]
    return "".join(chr(c) for c in data)


def hexs(data) -> str:
    return " ".join(f"{x:02X}" for x in data)
