"""Straight leg raise: lying on the back, one leg straight, the other bent.

It used to measure the largest shoulder-hip-knee angle, which reads 180 with
the leg flat, while waiting for something under 30. No repetition could ever
be counted. These tests lie a skeleton down and lift its legs.
"""

from __future__ import annotations

import json
import math
import random
from pathlib import Path

import pytest

from app.exercises.base import RANGE_ANGLE, RuleConfig
from app.exercises.registry import build_analyzer
from app.feedback.codes import ErrorCode
from app.landmarks.registry import Keypoint, Landmark, PoseFrame

SLUG = "straight-leg-raise"
CONFIG = json.loads(
    (Path(__file__).parent / "fixtures" / "straight_leg_raise_rule_config.json")
    .read_text(encoding="utf8")
)[SLUG]["ruleConfig"]

DT = 0.14
TRUNK, THIGH, SHIN = 110.0, 80.0, 80.0
HIP = (220.0, 330.0)


def _leg(raise_deg: float, knee_deg: float):
    """Knee and ankle for a thigh ``raise_deg`` above flat, knee at an angle."""
    thigh = math.radians(raise_deg)
    shin = math.radians(raise_deg - (180.0 - knee_deg))
    knee = (HIP[0] + THIGH * math.cos(thigh), HIP[1] - THIGH * math.sin(thigh))
    return knee, (
        knee[0] + SHIN * math.cos(shin),
        knee[1] - SHIN * math.sin(shin),
    )


BENT = (45.0, 90.0)  # knee up, foot on the floor


def lying(
    lift=0.0,
    *,
    leg="left",
    knee=180.0,
    other=BENT,
    trunk=0.0,
    head="left",
    noise=0.0,
    roll=0.0,
) -> PoseFrame:
    lean = math.radians(trunk)
    shoulder = (HIP[0] - TRUNK * math.cos(lean), HIP[1] - TRUNK * math.sin(lean))
    points = {}
    for name in ("left", "right"):
        shape = (lift, knee) if name == leg else other
        points[f"{name}_shoulder"] = shoulder
        points[f"{name}_hip"] = HIP
        points[f"{name}_knee"], points[f"{name}_ankle"] = _leg(*shape)
    pixels = {}
    turn = math.radians(roll)
    for name, (x, y) in points.items():
        x, y = x - 240, y - 240
        x, y = (
            240 + x * math.cos(turn) - y * math.sin(turn),
            240 + x * math.sin(turn) + y * math.cos(turn),
        )
        if head == "right":
            x = 480 - x
        pixels[Landmark(name)] = Keypoint(
            x=x + random.gauss(0, noise), y=y + random.gauss(0, noise), confidence=0.95
        )
    return PoseFrame(pixels=pixels, normalized=pixels, width=480, height=480)


class Session:
    def __init__(self, **known):
        self.analyzer = build_analyzer(
            RuleConfig.from_payload({**CONFIG, "exerciseSlug": SLUG}), **known
        )
        self.now = 100.0
        self.codes: set[ErrorCode] = set()
        self.last = None

    def show(self, frame, times=1):
        for _ in range(times):
            self.now += DT
            self.last = self.analyzer.analyze(frame, people_detected=1, now=self.now)
            self.codes |= {e.code for e in self.last.errors}

    def raises(self, times=3, to=45.0, build=None, **pose) -> int:
        build = build or (lambda lift: lying(lift, **pose))
        path = [i / 7 for i in range(1, 8)]
        for _ in range(times):
            for _ in range(10):
                self.show(build(0.0))
            for share in path + [1.0] * 5 + path[::-1]:
                self.show(build(to * share))
            for _ in range(8):
                self.show(build(0.0))
        return self.analyzer.rep_count


@pytest.fixture(autouse=True)
def _seed():
    random.seed(7)


@pytest.mark.parametrize("head", ("left", "right"))
@pytest.mark.parametrize("leg", ("left", "right"))
@pytest.mark.parametrize("noise", (0.0, 2.0))
def test_each_lift_counts_once_on_either_leg(leg, head, noise):
    session = Session()
    assert session.raises(5, leg=leg, head=head, noise=noise) == 5


def test_a_clean_lift_raises_no_form_errors():
    session = Session()
    session.raises(3)
    assert session.codes == set()


def test_it_counts_with_the_other_leg_flat_too():
    assert Session().raises(3, other=(0.0, 180.0)) == 3


@pytest.mark.parametrize("roll", (-8, 8))
def test_a_tilted_camera_makes_no_difference(roll):
    assert Session().raises(3, roll=roll) == 3


def test_a_pillow_under_the_shoulders_makes_no_difference():
    assert Session().raises(3, trunk=12.0) == 3


def test_lying_still_counts_nothing():
    session = Session()
    for _ in range(400):
        session.show(lying(0.0, noise=2.0))
    assert session.analyzer.rep_count == 0


def test_a_small_lift_counts_nothing():
    assert Session().raises(4, to=15.0) == 0


@pytest.mark.parametrize("other", (BENT, (0.0, 180.0)))
@pytest.mark.parametrize("bend", (60.0, 90.0, 120.0, 140.0))
def test_lifting_a_bent_knee_counts_nothing_and_says_why(bend, other):
    """Whether the resting leg is bent or flat must not hide it."""
    session = Session()

    def march(lift):
        return lying(lift, knee=180.0 - (180.0 - bend) * min(1.0, lift / 20), other=other)

    assert session.raises(3, to=80.0, build=march) == 0
    assert ErrorCode.KNEE_FLEXED in session.codes


def test_a_slightly_soft_knee_counts_but_is_corrected():
    session = Session()
    assert session.raises(3, knee=157.0, to=50.0) == 3
    assert ErrorCode.KNEE_FLEXED in session.codes


def test_sliding_the_heel_is_not_a_lift():
    session = Session()

    def slide(up):
        return lying(up, knee=180.0 - 2 * up, other=(0.0, 180.0))

    assert session.raises(3, to=45.0, build=slide) == 0


@pytest.mark.parametrize("trunk", (30.0, 60.0))
def test_sitting_up_is_not_a_lift(trunk):
    session = Session()
    assert session.raises(3, to=trunk, build=lambda t: lying(0.0, trunk=t)) == 0


def test_standing_up_is_not_lying_down():
    session = Session()
    assert session.raises(2, roll=90) == 0
    assert ErrorCode.TRUNK_LEAN in session.codes


def test_the_target_is_the_patients_own():
    session = Session()
    assert session.raises(3, to=28.0) == 3, "a weak leg still counts"
    snapshot = session.last.personal_range
    assert snapshot.best == pytest.approx(28, abs=2)
    assert snapshot.target == 25, "the least that counts"


def test_the_target_never_asks_for_more_than_the_other_knee():
    session = Session()
    session.raises(1, to=75.0)
    assert session.last.personal_range.target == 45


def test_how_far_it_was_lifted_is_stored():
    session = Session()
    session.raises(1, to=40.0)
    _, _, angles, _ = session.analyzer.flush_rep()
    assert angles[RANGE_ANGLE]["max"] == pytest.approx(40, abs=1.5)
