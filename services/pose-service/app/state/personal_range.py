"""A repetition target that fits the patient in front of the camera.

A fixed threshold asks everybody for the same angle. That is unfair twice over:
people differ in how far they can move, and in where they START - someone whose
left shoulder sits five degrees lower than the right had to bend their neck
five degrees further to the left than the rule intended, and could never be
seen returning to centre on the right. A patient giving their maximum was told
to go further, for ever.

So for the exercises that opt in, two things are learned instead:

1. **Neutral** - this patient's own starting angle, from the moment they are
   first still. Movement is measured from there. Exercises whose start is an
   anatomical fact rather than a habit (a straight knee) keep a fixed one.
2. **Range** - how far they have shown they can go. The target is a fraction
   of that, so it rises when they improve and a tiring patient still counts.

What it deliberately does not do is require each repetition to beat the last.
That target would climb to the patient's limit and then refuse everything,
and "past your best, every time" is not a safe instruction for a sore neck.
Beating their best is announced; it is never demanded.

A floor keeps a token movement from counting, a ceiling stops the target
chasing a hypermobile patient beyond a normal range, and two attempts in a row
that fall short bring the target back down.

FLOORS, CEILINGS AND FRACTIONS ARE PROTOTYPE VALUES requiring physiotherapist
review, like every other threshold in this project.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, replace
from statistics import median
from typing import Any, Mapping, Optional

from app.state.movement import Direction, MovementConfig, MovementState


@dataclass(frozen=True, slots=True)
class PersonalRangeConfig:
    """``movementStateConfig.personalRange``. Everything in degrees moved."""

    #: The least movement that can count as a repetition for anybody.
    floor: float
    #: The most the target will ever ask for, however far the patient can go.
    ceiling: float
    #: Beyond this the measurement, not the patient, is wrong.
    limit: float
    #: Fixed starting angle, or None to learn it within ``neutral_band``.
    reference: Optional[float] = None
    neutral_band: tuple[float, float] = (0.0, 0.0)
    #: How close to a learned neutral counts as having returned to it.
    rest_margin: float = 4.0

    @staticmethod
    def from_dict(raw: Mapping[str, Any]) -> "PersonalRangeConfig":
        band = raw.get("neutral")
        reference = raw.get("reference")
        if (band is None) == (reference is None):
            raise ValueError("personalRange needs either 'neutral' or 'reference'")
        config = PersonalRangeConfig(
            floor=float(raw["floor"]),
            ceiling=float(raw["ceiling"]),
            limit=float(raw["limit"]),
            reference=None if reference is None else float(reference),
            neutral_band=(0.0, 0.0) if band is None else (float(band[0]), float(band[1])),
            rest_margin=float(raw.get("restMargin", 4.0)),
        )
        if not 0 < config.floor <= config.ceiling <= config.limit:
            raise ValueError("personalRange needs 0 < floor <= ceiling <= limit")
        return config


@dataclass(frozen=True, slots=True)
class RangeSnapshot:
    #: Degrees moved from neutral right now, never negative.
    current: float
    target: float
    best: Optional[float]
    #: No repetition has shown what this patient can do yet.
    calibrating: bool


class PersonalRange:
    #: Share of the demonstrated range that later repetitions must reach.
    FRACTION = 0.8
    #: Must come back to within this share of the movement to have returned.
    REST_FRACTION = 0.35
    #: Consecutive attempts falling short before the target is lowered.
    MISSES_BEFORE_EASING = 2
    #: Smaller improvements than this are measurement noise, not a new best.
    NEW_BEST_MARGIN = 2.0

    #: Neutral is taken from a stretch this long...
    STILL_S = 1.0
    #: ...that varied by no more than this...
    STILL_DEG = 5.0
    #: ...or, failing that, from whatever they were doing by this time.
    GIVE_UP_S = 4.0
    #: A learned neutral may drift this far as the patient settles.
    MAX_DRIFT_DEG = 6.0

    def __init__(
        self,
        config: PersonalRangeConfig,
        movement: MovementConfig,
        *,
        recent: Optional[float] = None,
        best: Optional[float] = None,
    ) -> None:
        self.config = config
        self._movement = movement
        self._sign = 1.0 if movement.direction is Direction.INCREASING else -1.0
        self._neutral = config.reference
        self._first_neutral = config.reference
        #: What the target is based on. Falls when attempts keep missing.
        self._level = self._usable(recent)
        #: The furthest ever shown. Only ever rises.
        self.best = self._usable(best if best is not None else recent)
        self._still: deque[tuple[float, float]] = deque()
        self._waiting_since: Optional[float] = None
        self._previous = 0.0
        self._attempt = 0.0
        self._misses: list[float] = []

    def _usable(self, degrees: Optional[float]) -> Optional[float]:
        if degrees is None or degrees < self.config.floor:
            return None
        return min(degrees, self.config.limit)

    # -- what the rest of the analysis asks ----------------------------------

    @property
    def neutral(self) -> Optional[float]:
        return self._neutral

    @property
    def target(self) -> float:
        if self._level is None:
            return self.config.floor
        wanted = self._level * self.FRACTION
        return max(self.config.floor, min(wanted, self.config.ceiling))

    def moved(self, angle: float) -> float:
        """Degrees from neutral towards the peak; negative the other way."""
        assert self._neutral is not None
        return (angle - self._neutral) * self._sign

    def snapshot(self, angle: Optional[float]) -> RangeSnapshot:
        current = (
            max(0.0, self.moved(angle))
            if angle is not None and self._neutral is not None
            else 0.0
        )
        return RangeSnapshot(
            current=round(min(current, self.config.limit), 1),
            target=round(self.target, 1),
            best=None if self.best is None else round(self.best, 1),
            calibrating=self._level is None,
        )

    # -- per frame, before the movement machine ------------------------------

    def thresholds(
        self, angle: float, state: MovementState, now: float
    ) -> Optional[MovementConfig]:
        """This frame's rest and peak angles, or None until neutral is known."""
        if self.config.reference is None:
            self._learn_neutral(angle, state, now)
        if self._neutral is None:
            return None

        moved = self.moved(angle)
        # Two frames must agree on how far they got, so that one bad keypoint
        # cannot set a target the patient then has to live up to.
        self._attempt = max(self._attempt, min(moved, self._previous))
        self._previous = moved

        target = self.target
        if self.config.reference is not None:
            rest = self.moved(self._movement.rest_angle)
        else:
            rest = max(
                self.config.rest_margin,
                self.REST_FRACTION * max(target, min(self._attempt, self.config.limit)),
            )
        return replace(
            self._movement,
            rest_angle=self._neutral + self._sign * rest,
            peak_angle=self._neutral + self._sign * target,
            hysteresis_deg=max(
                0.5, min(self._movement.hysteresis_deg, (target - rest) / 3.0)
            ),
        )

    # -- per frame, after it ---------------------------------------------------

    def settle(self, before: MovementState, after: MovementState, counted: bool) -> bool:
        """Close the attempt if it has ended. True when it was a new best."""
        if counted:
            reached, self._attempt = self._attempt, 0.0
            self._misses.clear()
            return self._record(reached)
        if after is MovementState.UP and before is not MovementState.UP:
            reached, self._attempt = self._attempt, 0.0
            # A real try, as opposed to a sway: over the floor, or most of the
            # way to a target that has moved out of reach.
            if self._level is not None and self.config.floor <= reached < self.target:
                self._misses.append(reached)
                if len(self._misses) >= self.MISSES_BEFORE_EASING:
                    self._level = max(self._misses)
                    self._misses.clear()
        return False

    def _record(self, reached: float) -> bool:
        if reached > self.config.limit:
            return False
        new_best = (
            self.best is not None and reached >= self.best + self.NEW_BEST_MARGIN
        )
        self._level = max(self._level or 0.0, reached)
        self.best = max(self.best or 0.0, reached)
        return new_best

    def reset_attempt(self) -> None:
        """Tracking was interrupted: forget the movement, keep the patient."""
        self._attempt = 0.0
        self._previous = 0.0
        self._still.clear()

    # -- neutral -----------------------------------------------------------------

    def _learn_neutral(self, angle: float, state: MovementState, now: float) -> None:
        if self._neutral is not None and state is not MovementState.UP:
            self._still.clear()
            return

        self._still.append((now, angle))
        while now - self._still[0][0] > self.STILL_S:
            self._still.popleft()
        values = [value for _, value in self._still]
        filled = len(values) >= 4 and now - self._still[0][0] >= self.STILL_S * 0.7
        still = filled and max(values) - min(values) <= self.STILL_DEG
        low, high = self.config.neutral_band

        if self._neutral is None:
            if self._waiting_since is None:
                self._waiting_since = now
            here = median(values)
            if still and low <= here <= high:
                self._neutral = self._first_neutral = here
            elif filled and now - self._waiting_since >= self.GIVE_UP_S:
                # Never still, or standing at an unusual angle. Starting from
                # the nearest plausible neutral beats never starting at all.
                self._neutral = self._first_neutral = max(low, min(high, here))
            return

        # Already known: follow small shifts in posture while at rest. Not a
        # half-finished return - that would quietly shorten the next movement.
        if still and self._first_neutral is not None:
            here = median(values)
            if self.moved(here) <= self.config.rest_margin and low <= here <= high:
                drifted = self._neutral + 0.2 * (here - self._neutral)
                self._neutral = max(
                    self._first_neutral - self.MAX_DRIFT_DEG,
                    min(self._first_neutral + self.MAX_DRIFT_DEG, drifted),
                )
