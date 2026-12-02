"""Open-source editor library for the BOSS Nextone Special amplifier."""

from .device import DeviceError, Nextone
from .params import PARAMS, get_param

__all__ = ["Nextone", "DeviceError", "PARAMS", "get_param"]
