"""Deterministic analytical Jetson hardware capacity estimators.

Strictly decoupled from `backend.app.engine` (empirical local profiler).
"""

from .jetson_profiles import (
    JETSON_PROFILE_MAP,
    JETSON_PROFILES,
    get_jetson_profile,
    list_jetson_profiles,
)
from .roofline import (
    estimate_jetson_by_id,
    estimate_jetson_matrix,
    estimate_jetson_profile,
)

__all__ = [
    "JETSON_PROFILES",
    "JETSON_PROFILE_MAP",
    "estimate_jetson_by_id",
    "estimate_jetson_matrix",
    "estimate_jetson_profile",
    "get_jetson_profile",
    "list_jetson_profiles",
]
