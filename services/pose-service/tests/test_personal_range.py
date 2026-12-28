"""Targets that adapt to the patient.

The reported problem: a patient bent their neck to the left as far as it would
go, was told to go further, and nothing was ever counted.
"""

from __future__ import annotations

import time

import pytest

from app.exercises.base import RANGE_ANGLE, RuleConfig
from app.exercises.registry import build_analyzer
from app.state.movement import (
    Direction,
    MovementConfig,
    MovementMachine,
    MovementState,
)
from app.state.personal_range import PersonalRange, PersonalRangeConfig
from app.services.backend_client import AnalyzerContext
from tests import test_session_autoclose as socket
from tests import test_side_exercises as side

NECK = PersonalRangeConfig(
    floor=8, ceiling=60, limit=80, neutral_band=(-12.0, 12.0)
)
MOVEMENT = MovementConfig(
    primary_angle="x",
    direction=Direction.INCREASING,
    rest_angle=5,
    peak_angle=15,
    hysteresis_deg=3,
    min_state_frames=2,
    cooldown_ms=500,
    min_rep_duration_ms=700,
)
DT = 0.14


class Patient:
    """Drives range and machine exactly as the analyzer does."""

    def __init__(self, config=NECK, movement=MOVEMENT, start=0.0, **known):
        self.range = PersonalRange(config, movement, **known)
        self.machine = MovementMachine(config=movement)
        self.at = start
        self.now = 0.0
        self.new_bests = 0

    def hold(self, angle: float, seconds: float = 0.6):
        for _ in range(max(1, round(seconds / DT))):
            self.now += DT
            before = self.machine.state
            thresholds = self.range.thresholds(angle, before, self.now)
            if thresholds:
                self.machine.config = thresholds
            event = self.machine.update(
                angle if thresholds else None, tracking_valid=True, now=self.now
            )
            self.new_bests += self.range.settle(
                before, self.machine.state, event is not None
            )

    def rep(self, degrees: float) -> bool:
        """Out to ``degrees`` from the start and back. Was it counted?"""
        before = self.machine.rep_count
        self.hold(self.at, 1.2)
        for share in (0.3, 0.6, 0.85, 1.0, 1.0, 1.0, 1.0, 0.7, 0.4, 0.1):
            self.hold(self.at + degrees * share, 0.28)
        self.hold(self.at, 1.2)
        return self.machine.rep_count == before + 1


# ---------------------------------------------------------------------------
# The target
# ---------------------------------------------------------------------------


def test_the_first_comfortable_repetition_counts_and_sets_the_target():
    patient = Patient()
    assert patient.range.snapshot(0).calibrating
    assert patient.rep(12)
    assert patient.range.target == pytest.approx(0.8 * 12, abs=0.5)
    assert not patient.range.snapshot(0).calibrating


def test_going_further_raises_the_target():
    patient = Patient()
    patient.rep(50)
    first = patient.range.target
    patient.rep(55)
    assert first == pytest.approx(40, abs=1)
    assert patient.range.target == pytest.approx(44, abs=1)
    assert patient.new_bests == 1


def test_their_best_is_never_required_again():
    """Otherwise the fourth good repetition is the last one that counts."""
    patient = Patient()
    assert all(patient.rep(degrees) for degrees in (50, 55, 50, 48, 46, 45))


def test_a_much_smaller_movement_does_not_count():
    patient = Patient()
    patient.rep(50)
    assert not patient.rep(20)


def test_two_short_tries_bring_the_target_down():
    """Overdoing the first repetition must not end the session."""
    patient = Patient()
    patient.rep(50)
    assert [patient.rep(30) for _ in range(3)] == [False, False, True]
    assert patient.range.best == pytest.approx(50, abs=1), "the best is kept"


def test_small_sways_are_not_tries():
    patient = Patient()
    patient.rep(50)
    for _ in range(6):
        patient.rep(6)
    assert patient.machine.rep_count == 1
    assert patient.range.target == pytest.approx(40, abs=1)


def test_a_token_movement_never_counts():
    patient = Patient()
    assert not any(patient.rep(6) for _ in range(5))


def test_the_target_stops_at_the_ceiling():
    patient = Patient(PersonalRangeConfig(8, 35, 80, neutral_band=(-12, 12)))
    patient.rep(70)
    assert patient.range.target == 35


def test_one_bad_frame_does_not_set_the_target():
    patient = Patient()
    patient.hold(0, 1.2)
    for angle in (10, 20, 20, 75, 20, 20, 10):
        patient.hold(angle, DT)
        patient.hold(min(angle, 20), DT)
    patient.hold(0, 1.2)
    assert patient.machine.rep_count == 1
    assert patient.range.best < 25


# ---------------------------------------------------------------------------
# The starting position
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("start", (-10, -5, 0, 5, 10))
def test_where_the_patient_starts_makes_no_difference(start):
    patient = Patient(start=start)
    assert all(patient.rep(14) for _ in range(4))
    assert patient.range.target == pytest.approx(0.8 * 14, abs=0.7)


def test_nothing_counts_before_the_starting_position_is_known():
    patient = Patient()
    for angle in (0, 15, 30, 15):
        patient.hold(angle, DT)
    assert patient.machine.state is MovementState.IDLE


def test_someone_who_never_stands_still_can_still_exercise():
    patient = Patient()
    for i in range(40):
        patient.hold(-6 if i % 2 else 6, DT)
    assert patient.range.neutral is not None


def test_moving_the_other_way_is_not_a_repetition():
    patient = Patient()
    patient.rep(20)
    for _ in range(4):
        patient.rep(-20)
    assert patient.machine.rep_count == 1
    assert abs(patient.range.neutral) < 1


# ---------------------------------------------------------------------------
# From one session to the next
# ---------------------------------------------------------------------------


def test_a_known_patient_starts_from_their_usual_range():
    patient = Patient(recent=40.0, best=50.0)
    assert not patient.range.snapshot(0).calibrating
    assert patient.range.target == pytest.approx(32)
    assert not patient.rep(15)
    assert patient.rep(38)
    assert patient.new_bests == 0, "beaten the target, not the best"
    patient.rep(54)
    assert patient.new_bests == 1


def test_a_joint_that_bends_the_other_way():
    squat = Patient(
        PersonalRangeConfig(30, 75, 130, reference=175),
        MovementConfig("k", Direction.DECREASING, 152, 140, 4, 2, 500, 700),
        start=172,
    )
    assert squat.rep(-45)
    assert squat.range.target == pytest.approx(0.8 * 48, abs=1)


@pytest.mark.parametrize(
    "bad",
    (
        {"floor": 8, "ceiling": 35, "limit": 70},
        {"floor": 8, "ceiling": 35, "limit": 70, "neutral": [0, 1], "reference": 0},
        {"floor": 40, "ceiling": 35, "limit": 70, "reference": 0},
    ),
)
def test_a_broken_config_is_refused(bad):
    with pytest.raises(ValueError):
        PersonalRangeConfig.from_dict(bad)


# ---------------------------------------------------------------------------
# Through the whole analyzer, with skeletons
# ---------------------------------------------------------------------------

UNEVEN = 10.5  # pixels: one shoulder about five degrees lower


@pytest.mark.parametrize("which", ("left", "right"))
@pytest.mark.parametrize("drop", (-UNEVEN, 0.0, UNEVEN))
def test_neck_bend_counts_whatever_the_shoulders_do(which, drop):
    """The bug as reported: a 16 degree bend, uneven shoulders, never counted."""
    runner = side.Runner(side.make("neck-side-bend", which.upper()))
    build = side.neck_pose(which, shoulder_hike_px=drop)
    side.run_cycles(runner, side.cycle(build, 0.0, 16.0), times=4)
    assert runner.reps == 4
    assert side.ErrorCode.INCOMPLETE_ROM not in runner.errors
    assert side.ErrorCode.WRONG_SIDE_MOVEMENT not in runner.errors


def test_the_first_repetition_is_not_cut_short_by_its_own_cue():
    runner = side.Runner(side.make("neck-side-bend", "LEFT"))
    side.run_cycles(runner, side.cycle(side.neck_pose("left"), 0.0, 30.0))
    first = list(runner.guidance)
    runner.guidance.clear()
    side.run_cycles(runner, side.cycle(side.neck_pose("left"), 0.0, 30.0))
    assert any("as far as is comfortable" in cue for cue in first)
    assert not any("Movement completed" in cue for cue in first)
    assert any("Movement completed" in cue for cue in runner.guidance)


def test_the_distance_moved_is_stored_with_the_repetition():
    runner = side.Runner(side.make("neck-side-bend", "LEFT"))
    side.run_cycles(runner, side.cycle(side.neck_pose("left"), 0.0, 30.0))
    _, _, angles, _ = runner.analyzer.flush_rep()
    assert angles[RANGE_ANGLE]["max"] == pytest.approx(30, abs=1)


def test_fixed_exercises_are_untouched():
    """No personalRange in the config: no range, and the old thresholds."""
    config = {
        key: value
        for key, value in side.CONFIGS["neck-side-bend"]["ruleConfig"].items()
    }
    movement = dict(config["movementStateConfig"])
    del movement["personalRange"]
    analyzer = build_analyzer(
        RuleConfig.from_payload(
            {
                **config,
                "movementStateConfig": movement,
                "exerciseSlug": "neck-side-bend",
                "side": "LEFT",
            }
        )
    )
    runner = side.Runner(analyzer)
    side.run_cycles(runner, side.cycle(side.neck_pose("left"), 0.0, 13.0), times=2)
    assert analyzer.range is None and runner.last.personal_range is None
    assert runner.reps == 0


# ---------------------------------------------------------------------------
# Over the real socket, with the names the backend and browser really use
# ---------------------------------------------------------------------------


@pytest.fixture
def _secrets(monkeypatch):
    from app.core import config

    monkeypatch.setenv("POSE_TICKET_SECRET", socket.SECRET)
    monkeypatch.setenv("POSE_SERVICE_TOKEN", socket.SECRET)
    config.get_settings.cache_clear()
    yield
    config.get_settings.cache_clear()


def test_range_travels_from_backend_to_browser_and_back(_secrets):
    build = side.neck_pose("left")
    poses = [build(0.0)] * 12
    poses += [build(d) for d in (6, 12, 18, *[22] * 10, 18, 12, 6)]
    poses += [build(0.0)] * 10
    context = AnalyzerContext.from_payload(
        {
            "sessionId": socket.SESSION_ID,
            "sessionStatus": "CREATED",
            "exerciseSlug": "neck-side-bend",
            "targetSets": 1,
            "repsPerSet": 5,
            "targetTotalReps": 5,
            "side": "LEFT",
            "recentRange": 15,
            "bestRange": 16.5,
            "ruleConfig": side.CONFIGS["neck-side-bend"]["ruleConfig"],
        }
    )
    client, backend = socket.build_client(poses, context)
    updates, reps = [], []
    with client.websocket_connect(f"/ws/session?ticket={socket.ticket()}") as ws:
        ws.receive_text()  # session:ready
        for _ in poses:
            for message in socket.drain(ws):
                (reps if message["type"] == "rep:completed" else updates).append(
                    message["data"]
                )
            time.sleep(0.1)

    assert updates[0]["range"] == {
        "current": 0.0,
        "target": 12.0,  # 80% of the 15 they usually manage
        "best": 16.5,
        "calibrating": False,
    }
    assert len(reps) == 1 and reps[0]["newBest"] is True
    stored = backend.reps[0]["angleSummary"][RANGE_ANGLE]["max"]
    assert stored == pytest.approx(22, abs=1)
