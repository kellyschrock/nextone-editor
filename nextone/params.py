"""Parameter table for the BOSS Nextone Special.

Offsets are written in wire form (four 7-bit bytes), exactly as they appear on
the SysEx bus; absolute addresses are computed by summing the linear forms.

A parameter's stored ("raw") value is its displayed value plus `ofs`
(e.g. EQ gains -20..+20 dB are stored as 0..40).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Iterator, Union

from .protocol import Kind, to_linear

INT1, INT2, ASCII16 = Kind.INT1, Kind.INT2, Kind.ASCII16


@dataclass(frozen=True)
class Param:
    offset: int
    key: str
    label: str
    min: int
    max: int
    init: Union[int, str]
    ofs: int = 0
    kind: Kind = INT1

    def to_raw(self, value):
        if self.kind is ASCII16:
            s = str(value)
            if len(s) > 16:
                raise ValueError(f"{self.key}: name longer than 16 characters")
            if any(not self.min <= ord(c) <= self.max for c in s):
                raise ValueError(f"{self.key}: characters must be ASCII {self.min}-{self.max}")
            return s.ljust(16)
        value = int(value)
        if not self.min <= value <= self.max:
            raise ValueError(f"{self.key}: {value} outside {self.min}..{self.max}")
        return value + self.ofs

    def from_raw(self, raw):
        if self.kind is ASCII16:
            return raw
        return raw - self.ofs

    def in_range(self, raw) -> bool:
        if self.kind is ASCII16:
            return all(self.min <= ord(c) <= self.max for c in raw)
        return self.min <= raw - self.ofs <= self.max


@dataclass(frozen=True)
class Block:
    key: str
    offset: int
    items: tuple = field(default_factory=tuple)
    readable: bool = True  # False: the amp ignores RQ1 for this block

    @property
    def is_leaf(self) -> bool:
        return all(isinstance(i, Param) for i in self.items)

    def span(self) -> int:
        """Number of bytes covered by this leaf block (linear)."""
        last = max(self.items, key=lambda p: to_linear(p.offset))
        return to_linear(last.offset) + last.kind.nbytes


def P(offset, key, label, lo, hi, init, ofs=0, kind=INT1):
    return Param(offset, key, label, lo, hi, init, ofs, kind)


def _eq_gain(offset, key, label):
    return P(offset, key, label, -20, 20, 0, 20)


def _geq(start, prefix=""):
    bands = ["31", "62", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"]
    labels = ["31Hz", "62Hz", "125Hz", "250Hz", "500Hz", "1kHz", "2kHz", "4kHz", "8kHz", "16kHz"]
    out = [P(start + i, f"{prefix}geq_{b}", f"GEQ {l}", -24, 24, 0, 24) for i, (b, l) in enumerate(zip(bands, labels))]
    out.append(P(start + 10, f"{prefix}geq_level", "GEQ LEVEL", -24, 24, 0, 24))
    return out


def _peq(start, prefix=""):
    """Low cut .. level: the 11-parameter parametric EQ layout used throughout."""
    s = start
    return [
        P(s + 0x0, f"{prefix}low_cut", "LOW CUT", 0, 17, 0),
        _eq_gain(s + 0x1, f"{prefix}low_gain", "LOW GAIN"),
        P(s + 0x2, f"{prefix}lowmid_freq", "LOW-MID FREQ", 0, 27, 13),
        P(s + 0x3, f"{prefix}lowmid_q", "LOW-MID Q", 0, 5, 1),
        _eq_gain(s + 0x4, f"{prefix}lowmid_gain", "LOW-MID GAIN"),
        P(s + 0x5, f"{prefix}highmid_freq", "HIGH-MID FREQ", 0, 27, 23),
        P(s + 0x6, f"{prefix}highmid_q", "HIGH-MID Q", 0, 5, 1),
        _eq_gain(s + 0x7, f"{prefix}highmid_gain", "HIGH-MID GAIN"),
        _eq_gain(s + 0x8, f"{prefix}high_gain", "HIGH GAIN"),
        P(s + 0x9, f"{prefix}high_cut", "HIGH CUT", 0, 14, 14),
        _eq_gain(s + 0xA, f"{prefix}level", "LEVEL"),
    ]


# ---------------------------------------------------------------- system

SYSTEM_MAIN = (
    P(0x00, "custom_mode", "CUSTOM MODE", 0, 1, 1),
    P(0x01, "input_level", "INPUT LEVEL", -20, 20, 0, 20),
    P(0x02, "send_return_sw", "SEND/RETURN SW", 0, 1, 1),
    P(0x03, "send_return_mode", "SEND/RETURN MODE", 0, 1, 0),
    P(0x04, "send_level", "SEND LEVEL", 0, 100, 50),
    P(0x05, "return_level", "RETURN LEVEL", 0, 100, 50),
    P(0x06, "send_return_position", "SEND/RETURN POSITION", 0, 1, 0),
    P(0x07, "eq_sw", "EQ SW", 0, 1, 0),
    *_peq(0x08, "eq_"),
    P(0x13, "eq_position", "EQ POSITION", 0, 1, 1),
    P(0x14, "line_out_air_feel", "LINE OUT AIR FEEL", 0, 2, 0),
    P(0x15, "usb1_in_level", "USB1 IN LEVEL", 0, 100, 25),
    P(0x16, "usb1_out_level", "USB1 OUT LEVEL", 0, 100, 50),
    P(0x17, "usb2_in_level", "USB2 IN LEVEL", 0, 100, 50),
    P(0x18, "usb2_out_level", "USB2 OUT LEVEL", 0, 100, 50),
    P(0x19, "usb_loopback", "USB LOOPBACK", 0, 1, 0),
    P(0x1A, "eq_type", "EQ TYPE", 0, 1, 0),
    *_geq(0x1B),
)

SYSTEM_SETUP = (P(0x00, "tone_setting", "TONE SETTING", 0, 3, 0, kind=INT2),)

SYSTEM_MIDI = (
    P(0x00, "rx_channel", "RX CHANNEL", 0, 15, 0),
    P(0x01, "cc_ch_select", "CC# CH SELECT", 1, 63, 16),
    P(0x02, "cc_solo_sw", "CC# SOLO SW", 1, 63, 17),
    P(0x03, "cc_boost_sw", "CC# BOOST SW", 1, 63, 18),
    P(0x04, "cc_delay_sw", "CC# DELAY SW", 1, 63, 19),
    P(0x05, "cc_reverb_sw", "CC# REVERB SW", 1, 63, 20),
    P(0x06, "cc_send_return_sw", "CC# SEND/RETURN SW", 1, 63, 21),
    P(0x07, "cc_gafc_exp1", "CC# GA-FC EXP1", 1, 63, 48),
    P(0x08, "cc_gafc_exp2", "CC# GA-FC EXP2", 1, 63, 49),
    P(0x09, "pc_panel", "PC# PANEL", 0, 127, 0),
    P(0x0A, "pc_1", "PC# CH1", 0, 127, 1),
    P(0x0B, "pc_2", "PC# CH2", 0, 127, 2),
    P(0x0C, "pc_3", "PC# CH3", 0, 127, 3),
)

SYSTEM = Block("system", 0x00000000, (
    Block("main", 0x00000000, SYSTEM_MAIN),
    # Selects the active TONE SETTING (custom slot 1-4). Verified 2026-12-02:
    # the amp never answers RQ1 here, so treat it as write-only.
    Block("setup", 0x00010000, SYSTEM_SETUP, readable=False),
    Block("midi", 0x00020000, SYSTEM_MIDI),
))

# ---------------------------------------------------------------- patch

PATCH_COMMON = (
    P(0x00, "name", "PATCH NAME", 32, 125, "NEXTONE", kind=ASCII16),
    P(0x10, "ch_select", "CH SELECT", 0, 1, 0),
)

CHANNEL = (
    P(0x00, "boost_sw", "BOOST SW", 0, 1, 0),
    P(0x01, "boost_type", "BOOST TYPE", 0, 20, 0),
    P(0x02, "booster_gain", "BOOSTER GAIN", 0, 120, 50),
    P(0x03, "booster_level", "BOOSTER LEVEL", 0, 100, 40),
    P(0x04, "comp_sustain", "COMP SUSTAIN", 0, 100, 60),
    P(0x05, "comp_level", "COMP LEVEL", 0, 100, 40),
    P(0x06, "tone_sw", "TONE SW", 0, 1, 0),
    P(0x07, "tone_type", "TONE TYPE", 0, 1, 0),
    P(0x08, "tone_level", "TONE LEVEL", 0, 100, 50),
    P(0x09, "amp_eq_type", "AMP EQ TYPE", 0, 3, 0),
    P(0x0A, "amp_eq_mid_deep", "MID DEEP", 0, 1, 0),
    P(0x0B, "amp_eq_mid_shift", "MID SHIFT", 0, 100, 50),
    P(0x0C, "tube_select", "TUBE SELECT", 0, 3, 1),
    P(0x0D, "eq_sw", "EQ SW", 0, 1, 0),
    *_peq(0x0E, "eq_"),
    P(0x19, "eq_position", "EQ POSITION", 0, 1, 1),
    P(0x1A, "ns_sw", "NS SW", 0, 1, 0),
    P(0x1B, "ns_threshold", "NS THRESHOLD", 0, 100, 60),
    P(0x1C, "ns_release", "NS RELEASE", 0, 100, 80),
)

POWER_AMP = (
    P(0x00, "low_cut", "LOW CUT", 0, 100, 0),
    P(0x01, "high_cut", "HIGH CUT", 0, 100, 0),
    P(0x02, "bias", "BIAS", -50, 50, 7, 50),
    P(0x03, "sag", "SAG", -50, 50, 0, 50),
)

KNOB = (
    P(0x00, "clean_vol", "KNOB CLEAN VOL", 0, 127, 0),
    P(0x01, "lead_gain", "KNOB LEAD GAIN", 0, 127, 0),
    P(0x02, "lead_vol", "KNOB LEAD VOL", 0, 127, 0),
    P(0x03, "bass", "KNOB BASS", 0, 127, 0),
    P(0x04, "middle", "KNOB MIDDLE", 0, 127, 0),
    P(0x05, "treble", "KNOB TREBLE", 0, 127, 0),
    P(0x06, "delay", "KNOB DELAY", 0, 127, 0),
    P(0x07, "reverb", "KNOB REVERB", 0, 127, 0),
    P(0x08, "presence", "KNOB PRESENCE", 0, 127, 0),
)


def _ch_special(start, ch, gain_or_vol):
    c, C = ch, ch.upper()
    return [
        gain_or_vol,
        P(start + 0x1, f"{c}_vol", f"{C} VOL", 0, 100, 50),
        P(start + 0x2, f"{c}_eq_type", f"{C} EQ TYPE", 0, 1, 0),
        P(start + 0x3, f"{c}_eq_type_american", f"{C} EQ TYPE AMERICAN", 0, 1, 0),
        P(start + 0x4, f"{c}_eq_type_british", f"{C} EQ TYPE BRITISH", 0, 1, 0),
        P(start + 0x5, f"{c}_bass", f"{C} BASS", 0, 100, 50),
        P(start + 0x6, f"{c}_middle", f"{C} MIDDLE", 0, 100, 50),
        P(start + 0x7, f"{c}_treble", f"{C} TREBLE", 0, 100, 50),
        P(start + 0x8, f"{c}_boost", f"{C} BOOST", 0, 127, 64),
        P(start + 0x9, f"{c}_delay", f"{C} DELAY", 0, 127, 64),
        P(start + 0xA, f"{c}_reverb", f"{C} REVERB", 0, 127, 64),
        P(start + 0xB, f"{c}_custom_bottom", f"{C} CUSTOM BOTTOM", 0, 100, 0),
        P(start + 0xC, f"{c}_custom_top", f"{C} CUSTOM TOP", 0, 100, 0),
        P(start + 0xD, f"{c}_presence", f"{C} PRESENCE", 0, 100, 50),
        P(start + 0xE, f"{c}_solo_sw", f"{C} SOLO SW", 0, 1, 0),
        P(start + 0xF, f"{c}_solo_level", f"{C} SOLO LEVEL", 0, 100, 50),
    ]


CH_SPECIAL = (
    *_ch_special(0x00, "clean", P(0x00, "extra_headroom", "EXTRA HEADROOM", 0, 1, 0)),
    *_ch_special(0x10, "lead", P(0x10, "lead_gain", "LEAD GAIN", 0, 100, 50, 10)),
)

CH_EQ = (
    P(0x00, "sw", "EQ SW", 0, 1, 0),
    P(0x01, "type", "EQ TYPE", 0, 1, 0),
    *_peq(0x02, "peq_"),
    *_geq(0x0D),
)

CH_EFFECT = (
    P(0x00, "effect_sw", "EFFECT SW", 0, 1, 0),
    P(0x01, "effect_type", "EFFECT TYPE", 0, 1, 0),
    P(0x02, "delay_type", "DELAY TYPE", 0, 2, 1),
    P(0x03, "delay_time", "DELAY TIME", 1, 2000, 400, kind=INT2),
    P(0x05, "delay_feedback", "DELAY FEEDBACK", 0, 100, 22),
    P(0x06, "delay_high_cut", "DELAY HIGH CUT", 0, 14, 14),
    P(0x07, "delay_level", "DELAY EFFECT LEVEL", 0, 120, 50),
    P(0x08, "delay_mod_rate", "DELAY MOD RATE", 0, 100, 40),
    P(0x09, "delay_mod_depth", "DELAY MOD DEPTH", 0, 100, 55),
    P(0x0A, "delay_range", "DELAY RANGE", 0, 1, 1),
    P(0x0B, "delay_filter", "DELAY FILTER", 0, 1, 0),
    P(0x0C, "delay_feedback_phase", "DELAY FEEDBACK PHASE", 0, 1, 0),
    P(0x0D, "delay_effect_phase", "DELAY PHASE", 0, 1, 0),
    P(0x0E, "delay_mod_sw", "DELAY MOD SW", 0, 1, 0),
    P(0x0F, "tremolo_wave_shape", "TREMOLO WAVE SHAPE", 0, 100, 70),
    P(0x10, "tremolo_rate", "TREMOLO RATE", 20, 2000, 400, kind=INT2),
    P(0x12, "tremolo_depth", "TREMOLO DEPTH", 0, 100, 65),
    P(0x13, "tremolo_level", "TREMOLO LEVEL", 0, 100, 50),
    P(0x14, "reverb_sw", "REVERB SW", 0, 1, 0),
    P(0x15, "reverb_type", "REVERB TYPE", 0, 2, 0),
    P(0x16, "reverb_time", "REVERB TIME", 0, 99, 29),
    P(0x17, "reverb_pre_delay", "REVERB PRE DELAY", 0, 500, 10, kind=INT2),
    P(0x19, "reverb_low_cut", "REVERB LOW CUT", 0, 17, 14),
    P(0x1A, "reverb_high_cut", "REVERB HIGH CUT", 0, 14, 8),
    P(0x1B, "reverb_density", "REVERB DENSITY", 0, 10, 8),
    P(0x1C, "reverb_level", "REVERB EFFECT LEVEL", 0, 100, 35),
    P(0x1D, "reverb_spring_sens", "SPRING SENS", 0, 100, 5),
    P(0x1E, "reverb_spring_color", "SPRING COLOR", 0, 100, 100),
    P(0x1F, "send_return_sw", "SEND/RETURN SW", 0, 1, 1),
)


def _eq24(offset, key, label):
    return P(offset, key, label, -24, 24, 0, 24)


POWER_AMP_EQ = (
    P(0x00, "sw", "EQ SW", 0, 1, 0),
    _eq24(0x01, "low_gain", "LOW GAIN"),
    P(0x02, "lowmid_freq", "LOW-MID FREQ", 0, 27, 13),
    P(0x03, "lowmid_q", "LOW-MID Q", 0, 5, 1),
    _eq24(0x04, "lowmid_gain", "LOW-MID GAIN"),
    P(0x05, "highmid_freq", "HIGH-MID FREQ", 0, 27, 23),
    P(0x06, "highmid_q", "HIGH-MID Q", 0, 5, 1),
    _eq24(0x07, "highmid_gain", "HIGH-MID GAIN"),
    _eq24(0x08, "high_gain", "HIGH GAIN"),
    _eq24(0x09, "level", "LEVEL"),
    P(0x0A, "extra_headroom", "EXTRA HEADROOM", 0, 1, 0),
)

TUBE = (
    P(0x00, "bias", "BIAS", 0, 100, 57),
    P(0x01, "sag", "SAG", -50, 50, 0, 50),
    P(0x02, "eq_sw", "EQ SW", 0, 1, 0),
    _eq24(0x03, "eq_low_gain", "LOW GAIN"),
    P(0x04, "eq_lowmid_freq", "LOW-MID FREQ", 0, 27, 13),
    P(0x05, "eq_lowmid_q", "LOW-MID Q", 0, 5, 1),
    _eq24(0x06, "eq_lowmid_gain", "LOW-MID GAIN"),
    P(0x07, "eq_highmid_freq", "HIGH-MID FREQ", 0, 27, 23),
    P(0x08, "eq_highmid_q", "HIGH-MID Q", 0, 5, 1),
    _eq24(0x09, "eq_highmid_gain", "HIGH-MID GAIN"),
    _eq24(0x0A, "eq_high_gain", "HIGH GAIN"),
    _eq24(0x0B, "eq_level", "LEVEL"),
)

TUBES = ("6v6", "6l6", "el84", "el34")


def _channel_v2(key, offset):
    return Block(key, offset, (
        Block("pre_eq", 0x00, CH_EQ),
        Block("post_eq", 0x20, CH_EQ),
        Block("effect", 0x40, CH_EFFECT),
    ))


PATCH_ITEMS = (
    Block("common", 0x0000, PATCH_COMMON),
    Block("clean_ch", 0x0020, CHANNEL),
    Block("lead_ch", 0x0040, CHANNEL),
    *(Block(f"power_amp_{t}", 0x0060 + 4 * i, POWER_AMP) for i, t in enumerate(TUBES)),
    Block("knob", 0x0200, KNOB),
    Block("ch_special", 0x0210, CH_SPECIAL),
    _channel_v2("clean_v2", 0x0300),
    _channel_v2("lead_v2", 0x0400),
    *(Block(f"power_amp_eq_{t}", 0x0500 + 0x10 * i, POWER_AMP_EQ) for i, t in enumerate(TUBES)),
    *(Block(f"clean_tube_{t}", 0x0600 + 0x10 * i, TUBE) for i, t in enumerate(TUBES)),
    *(Block(f"lead_tube_{t}", 0x0640 + 0x10 * i, TUBE) for i, t in enumerate(TUBES)),
)


def patch_block(key: str, offset: int) -> Block:
    return Block(key, offset, PATCH_ITEMS)


ROOT = Block("", 0, (
    SYSTEM,
    *(patch_block(f"custom{i + 1}", 0x10000000 + 0x10000 * i) for i in range(4)),
    patch_block("temporary", 0x60000000),
))

# ---------------------------------------------------------------- lookup


@dataclass(frozen=True)
class LeafBlock:
    path: str
    addr: int  # linear
    block: Block

    @property
    def size(self) -> int:
        return self.block.span()


@dataclass(frozen=True)
class ParamRef:
    path: str
    addr: int  # linear
    param: Param
    readable: bool = True


def iter_leaf_blocks(block: Block = ROOT, base: int = 0, prefix: str = "") -> Iterator[LeafBlock]:
    addr = base + to_linear(block.offset)
    path = f"{prefix}.{block.key}" if prefix and block.key else (block.key or prefix)
    if block.is_leaf:
        yield LeafBlock(path, addr, block)
        return
    for child in block.items:
        yield from iter_leaf_blocks(child, addr, path)


def iter_params(block: Block = ROOT) -> Iterator[ParamRef]:
    for leaf in iter_leaf_blocks(block):
        for p in leaf.block.items:
            yield ParamRef(f"{leaf.path}.{p.key}", leaf.addr + to_linear(p.offset), p, leaf.block.readable)


PARAMS: dict[str, ParamRef] = {r.path: r for r in iter_params()}
LEAVES: dict[str, LeafBlock] = {l.path: l for l in iter_leaf_blocks()}


def find_leaves(prefix: str = "", readable_only: bool = False) -> list[LeafBlock]:
    """Leaf blocks whose path equals or starts with `prefix.`."""
    out = [l for l in LEAVES.values()
           if not prefix or l.path == prefix or l.path.startswith(prefix + ".")]
    if not out:
        raise KeyError(f"no block matches {prefix!r}")
    if readable_only:
        out = [l for l in out if l.block.readable]
    return out


def get_param(path: str) -> ParamRef:
    try:
        return PARAMS[path]
    except KeyError:
        raise KeyError(f"unknown parameter {path!r}") from None
