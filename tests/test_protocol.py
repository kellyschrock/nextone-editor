"""Offline tests. Fixtures are real messages captured from the amp."""

import pytest

from nextone import protocol as proto
from nextone.params import LEAVES, PARAMS, get_param, iter_leaf_blocks
from nextone.protocol import Kind

# Captured 2026-12-02 from a Nextone Special (device id 00)
RQ1_TEMP_NAME = [0x41, 0x00, 0x00, 0x00, 0x00, 0x57, 0x11, 0x60, 0, 0, 0, 0, 0, 0, 0x10, 0x10]
DT1_TEMP_NAME = [0x41, 0x00, 0x00, 0x00, 0x00, 0x57, 0x12, 0x60, 0, 0, 0,
                 *b"NEXTONE SPECIAL ", 0x3E]
DT1_SYSTEM = [0x41, 0x00, 0x00, 0x00, 0x00, 0x57, 0x12, 0, 0, 0, 0,
              0x01, 0x14, 0x01, 0x00, 0x32, 0x32, 0x00, 0x01, 0x00, 0x14, 0x0D, 0x01,
              0x14, 0x19, 0x02, 0x14, 0x0F, 0x0B, 0x06]
DT1_INPUT_LEVEL_21 = [0x41, 0x00, 0x00, 0x00, 0x00, 0x57, 0x12, 0, 0, 0, 0x01, 0x15, 0x6A]


def test_address_conversion_roundtrip():
    for wire in (0x00000000, 0x60000000, 0x10030000, 0x60000440, 0x7F7F7F7F):
        assert proto.to_wire(proto.to_linear(wire)) == wire


def test_address_carry_uses_linear_math():
    # 0x7F + 1 must carry into the next 7-bit byte, not set bit 7
    assert proto.to_wire(proto.to_linear(0x0000007F) + 1) == 0x00000100


def test_build_rq1_matches_capture():
    assert proto.build_rq1(0, proto.to_linear(0x60000000), 16) == RQ1_TEMP_NAME


def test_build_dt1_matches_capture():
    assert proto.build_dt1(0, 1, [21]) == DT1_INPUT_LEVEL_21


def test_parse_dt1_name():
    addr, data = proto.parse_dt1(DT1_TEMP_NAME, 0)
    assert proto.to_wire(addr) == 0x60000000
    assert proto.decode_raw(data, Kind.ASCII16) == "NEXTONE SPECIAL "


def test_parse_dt1_bad_checksum():
    bad = DT1_TEMP_NAME[:-1] + [0x00]
    with pytest.raises(proto.ProtocolError):
        proto.parse_dt1(bad)


def test_system_capture_decodes_in_range():
    addr, data = proto.parse_dt1(DT1_SYSTEM, 0)
    leaf = LEAVES["system.main"]
    assert addr == leaf.addr
    for p in leaf.block.items:
        start = proto.to_linear(p.offset)
        if start + p.kind.nbytes > len(data):
            continue
        raw = proto.decode_raw(data[start:start + p.kind.nbytes], p.kind)
        assert p.in_range(raw), p.key
    assert get_param("system.main.eq_high_gain").param.from_raw(0x0F) == -5


def test_int2_encoding():
    assert proto.encode_raw(400, Kind.INT2) == [0x03, 0x10]
    assert proto.decode_raw([0x03, 0x10], Kind.INT2) == 400


def test_param_offsets_and_ranges():
    p = get_param("system.main.eq_low_gain").param
    assert p.to_raw(0) == 20 and p.to_raw(-20) == 0 and p.from_raw(40) == 20
    with pytest.raises(ValueError):
        p.to_raw(21)


def test_known_absolute_addresses():
    w = lambda path: proto.to_wire(get_param(path).addr)
    assert w("system.main.input_level") == 0x00000001
    assert w("system.midi.pc_3") == 0x0002000C
    assert w("temporary.common.name") == 0x60000000
    assert w("temporary.lead_v2.effect.delay_time") == 0x60000443
    assert w("custom4.lead_tube_el34.eq_level") == 0x1003067B


def test_table_integrity():
    paths = set()
    for leaf in iter_leaf_blocks():
        used = set()
        for p in leaf.block.items:
            start = proto.to_linear(p.offset)
            span = set(range(start, start + p.kind.nbytes))
            assert not (span & used), f"overlap in {leaf.path}.{p.key}"
            used |= span
            if p.kind is not Kind.ASCII16:
                assert p.min <= p.init <= p.max, f"{leaf.path}.{p.key} init out of range"
                assert 0 <= p.max + p.ofs < (128 if p.kind is Kind.INT1 else 16384)
                assert p.min + p.ofs >= 0
        paths.update(f"{leaf.path}.{p.key}" for p in leaf.block.items)
    assert len(paths) == len(PARAMS)
