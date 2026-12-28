"""The patient's own resting position, learned while they exercise.

Some movements cannot be judged against a fixed number. How wide a pair of
shoulders looks, or how high an ankle sits in the picture, depends on the
patient and on where the camera is; only the CHANGE from their own resting
position means anything. This keeps a short rolling history of one measurement
and reports its resting level.

Every measurement that uses it is LARGEST at rest (shoulders square to the
camera are widest, a hanging hand is furthest below the shoulder, a flat foot
is lowest in the picture), so the resting level is a high percentile of the
recent past. A percentile rather than the maximum, so one bad keypoint cannot
set it; a rolling window, so moving the chair is forgotten after a few seconds.
"""

from __future__ import annotations

from collections import deque
from typing import Optional

import numpy as np


class RestingLevel:
    #: Seconds of history. Longer than the maximum repetition duration of every
    #: exercise that uses it, so a held peak cannot become the new "rest" soon
    #: enough to be counted as a return.
    WINDOW_S = 15.0
    #: Nothing is reported until this much has been seen.
    WARM_UP_S = 1.0
    MIN_SAMPLES = 6
    PERCENTILE = 85.0

    def __init__(self) -> None:
        self._samples: deque[tuple[float, float]] = deque()

    def push(self, value: float, now: float) -> Optional[float]:
        """Record one measurement; return the resting level once known."""
        self._samples.append((now, value))
        while now - self._samples[0][0] > self.WINDOW_S:
            self._samples.popleft()
        if (
            len(self._samples) < self.MIN_SAMPLES
            or now - self._samples[0][0] < self.WARM_UP_S
        ):
            return None
        return float(
            np.percentile([v for _, v in self._samples], self.PERCENTILE)
        )

    def clear(self) -> None:
        self._samples.clear()
