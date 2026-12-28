"""Neck, waist, shoulder and mobility exercises, through the real analyzer.

These run against the EXACT rule configs the backend seeds (a backend Jest test
fails if the fixture drifts from `seed-exercises.ts`).

Several of these movements happen partly TOWARDS the camera, so a flat
stick-figure would prove little. Each pose here is a 3-D body, posed in metres
and photographed by a simulated webcam: perspective, distance, camera height,
keypoints that fall outside the picture and go missing, and pixel noise. It is
still a simulation - it does not show how YOLO behaves on real people.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Callable, Optional

import numpy as np
import pytest

from app.exercises.base import BaseExerciseAnalyzer, RuleConfig
from app.exercises.registry import build_analyzer, is_supported
from app.feedback.codes import ErrorCode
from app.landmarks.registry import Keypoint, Landmark, PoseFrame
from app.state.resting import RestingLevel

FIXTURES = Path(__file__).parent / "fixtures"
CONFIGS: dict = json.loads(
    (FIXTURES / "extended_exercise_rule_configs.json").read_text(encoding="utf-8")
)
W, H = 480, 360
FOCAL = 377.0  # ~65 degree webcam
DT = 0.1

V = np.array


def rot(axis: str, deg: float) -> np.ndarray:
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    return {
        "x": V([[1, 0, 0], [0, c, -s], [0, s, c]]),
        "y": V([[c, 0, s], [0, 1, 0], [-s, 0, c]]),
        "z": V([[c, -s, 0], [s, c, 0], [0, 0, 1]]),
    }[axis]


def body(
    *,
    seated: float = 0.0,
    pitch: float = 0.0,
    bend: float = 0.0,
    turn: float = 0.0,
    head_turn: float = 0.0,
    nod: float = 0.0,
    arms: Optional[dict[str, tuple[V, V]]] = None,
    heel: float = 0.0,
    knee_lift: float = 0.0,
    kick: float = 0.0,
    shift: tuple[float, float, float] = (0.0, 0.0, 0.0),
) -> dict[str, np.ndarray]:
    """Joint positions in metres. x = patient's left, y = up, z = forwards.

    seated 0..1 blends standing to sitting. pitch leans the trunk forwards,
    bend to the patient's left, turn rotates it to the left. nod lowers the
    chin. arms gives (upper arm, forearm) unit directions per side. heel lifts
    the whole body in metres.
    """
    thigh = math.radians(90 * seated)
    points: dict[str, np.ndarray] = {}
    for side, sign in (("left", 1), ("right", -1)):
        ankle = V([sign * 0.1, 0.08, 0.0])
        knee = ankle + V([0, 0.42, 0.0])
        points[f"{side}_ankle"], points[f"{side}_knee"] = ankle, knee
        points[f"{side}_hip"] = knee + 0.42 * V([0, math.cos(thigh), -math.sin(thigh)])
        if kick:
            k = math.radians(kick)
            points[f"{side}_ankle"] = knee + 0.42 * V([0, -math.cos(k), math.sin(k)])
    if knee_lift:
        points["left_ankle"] = points["left_ankle"] + V([0, knee_lift, 0])

    pelvis = (points["left_hip"] + points["right_hip"]) / 2
    trunk = rot("z", -bend) @ rot("x", pitch) @ rot("y", turn)
    chest = pelvis + trunk @ V([0, 0.5, 0])
    default = (V([0, -1.0, 0]), V([0, -1.0, 0]))
    for side, sign in (("left", 1), ("right", -1)):
        shoulder = chest + trunk @ V([sign * 0.18, 0, 0])
        upper, fore = (arms or {}).get(side, default)
        points[f"{side}_shoulder"] = shoulder
        points[f"{side}_elbow"] = shoulder + 0.30 * upper
        points[f"{side}_wrist"] = shoulder + 0.30 * upper + 0.25 * fore
    head = trunk @ rot("y", head_turn) @ rot("x", nod)
    neck = chest + trunk @ V([0, 0.08, 0])
    for name, p in {
        "nose": (0, 0.09, 0.12),
        "left_eye": (0.03, 0.12, 0.09), "right_eye": (-0.03, 0.12, 0.09),
        "left_ear": (0.07, 0.115, 0.01), "right_ear": (-0.07, 0.115, 0.01),
    }.items():
        points[name] = neck + head @ V(p)
    offset = V(shift) + V([0, heel, 0])
    return {name: p + offset for name, p in points.items()}


class Camera:
    """view: "front", or the side of the patient that faces the lens."""

    def __init__(self, view: str, distance: float, height: float, noise=0.0, yaw=0.0):
        angle = {"front": 0.0, "left": 90.0, "right": -90.0}[view] + yaw
        self.view, self.noise = view, noise
        self.rng = np.random.default_rng(7)
        self.world = rot("y", -angle)
        self.distance, self.height = distance, height

    def shoot(self, points: dict[str, np.ndarray]) -> PoseFrame:
        pixels, normalized = {}, {}
        far = {"left": "right", "right": "left"}.get(self.view)
        for name, p in points.items():
            x, y, z = self.world @ p
            depth = self.distance - z
            u = W / 2 + FOCAL * x / depth + self.rng.normal(0, self.noise)
            v = H / 2 - FOCAL * (y - self.height) / depth + self.rng.normal(0, self.noise)
            if not (0 <= u < W and 0 <= v < H):
                continue  # out of the picture: YOLO would not report it
            if far and name == f"{far}_ear":
                continue  # hidden behind the head
            conf = 0.65 if far and name.startswith(far) else 0.95
            pixels[Landmark(name)] = Keypoint(u, v, conf)
            normalized[Landmark(name)] = Keypoint(u / W, v / H, conf)
        return PoseFrame(pixels=pixels, normalized=normalized, width=W, height=H)


# --- one movement per exercise: effort 0 = start position, 1 = full movement


def arm(direction: V) -> tuple[V, V]:
    return direction, direction


def front_raise(e: float, *, sides=("left", "right"), sideways=False, curl=False, full=88):
    a = math.radians(full * e)
    result = {}
    for side in sides:
        sign = 1 if side == "left" else -1
        up = V([sign * math.sin(a), -math.cos(a), 0]) if sideways else V([0, -math.cos(a), math.sin(a)])
        b = math.radians(150 * e)
        result[side] = (V([0, -1.0, 0]), V([0, -math.cos(b), math.sin(b)])) if curl else arm(up)
    return body(arms=result)


def external(e: float, *, sides=("left", "right"), full=55, abduct=0.0):
    result = {}
    for side, sign in (("left", 1), ("right", -1)):
        r = math.radians(full * e if side in sides else 0)
        ab = math.radians(abduct)
        result[side] = (
            V([sign * math.sin(ab), -math.cos(ab), 0]),
            V([sign * math.sin(r), 0, math.cos(r)]),
        )
    return body(arms=result)


def wall(e: float, *, sides=("left", "right"), full=160, hands_down=False):
    result = {}
    for side, sign in (("left", 1), ("right", -1)):
        a = math.radians(88 + (full - 88) * (e if side in sides else 0))
        upper = V([sign * math.sin(a), -math.cos(a), 0])
        result[side] = (upper, upper if hands_down else V([0, 1.0, 0]))
    return body(arms=result)


def sit_stand(e: float, side="left", full=1.0):
    # Trunk leans forwards mid-way, as it does in a real rise.
    return body(seated=1 - e * full, pitch=8 + 30 * math.sin(math.pi * e * full))


class Case:
    def __init__(self, move: Callable, view: Optional[str], distance, height, sided, partial):
        self.move, self.view, self.sided = move, view, sided
        self.distance, self.height, self.partial = distance, height, partial

    def camera(self, side="left", **kw) -> Camera:
        return Camera(self.view or side, self.distance, self.height, **kw)


def towards(side: str) -> int:
    return 1 if side == "left" else -1


CASES = {
    "neck-flexion": Case(lambda e, s="left": body(nod=45 * e), None, 1.0, 1.4, True, 0.3),
    "neck-extension": Case(lambda e, s="left": body(nod=-45 * e), None, 1.0, 1.4, True, 0.3),
    "seated-trunk-rotation": Case(
        lambda e, s="left": body(seated=1, turn=40 * e * towards(s)), "front", 1.5, 0.9, True, 0.3),
    "seated-side-bending": Case(
        lambda e, s="left": body(seated=1, bend=25 * e * towards(s)), "front", 1.5, 0.9, True, 0.4),
    "standing-side-bends": Case(
        lambda e, s="left": body(bend=30 * e * towards(s)), "front", 1.8, 1.2, True, 0.45),
    "front-arm-raise": Case(lambda e, s=None: front_raise(e), "front", 1.8, 1.2, False, 0.5),
    "shoulder-external-rotation": Case(lambda e, s=None: external(e), "front", 1.3, 1.3, False, 0.4),
    "wall-arm-slides": Case(lambda e, s=None: wall(e), "front", 1.6, 1.4, False, 0.4),
    "sit-to-stand": Case(sit_stand, None, 2.8, 0.9, True, 0.5),
    "heel-to-toe-raises": Case(lambda e, s="left": body(heel=0.06 * e), None, 1.8, 0.6, True, 0.25),
}
SLUGS = sorted(CASES)
SIDED = [s for s in SLUGS if CASES[s].sided]


def as_stored(value):
    """Key order as PostgreSQL jsonb returns it: by length, then bytewise."""
    if isinstance(value, dict):
        return {k: as_stored(value[k]) for k in sorted(value, key=lambda k: (len(k), k))}
    return [as_stored(v) for v in value] if isinstance(value, list) else value


def make(slug: str, side: Optional[str] = "left") -> BaseExerciseAnalyzer:
    return build_analyzer(
        RuleConfig.from_payload(
            {
                **as_stored(CONFIGS[slug]["ruleConfig"]),
                "exerciseSlug": slug,
                "side": side.upper() if side and CASES[slug].sided else None,
            }
        )
    )


class Session:
    def __init__(self, slug: str, side="left", camera: Optional[Camera] = None):
        self.case = CASES[slug]
        self.side = side
        self.analyzer = make(slug, side)
        self.camera = camera or self.case.camera(side)
        self.now = 1000.0
        self.codes: set[ErrorCode] = set()
        self.messages: list[str] = []
        self.guidance: list[str] = []
        self.rep_codes: list[dict] = []
        self.last = None

    def show(self, points, frames=1):
        for _ in range(frames):
            self.now += DT
            self.last = self.analyzer.analyze(
                self.camera.shoot(points), people_detected=1, now=self.now
            )
            self.codes |= {e.code for e in self.last.errors}
            self.messages += [e.message for e in self.last.errors]
            if self.last.guidance:
                self.guidance.append(self.last.guidance)
            if self.last.rep_event:
                score, _, _, errors = self.analyzer.flush_rep()
                self.rep_codes.append(
                    {"errors": errors, "ok": self.analyzer.is_rep_correct(score, errors)}
                )

    def reps(self, times=1, move=None, peak=1.0, hold=8) -> int:
        move = move or (lambda e: self.case.move(e, self.side))
        ramp = [i / 8 for i in range(9)]
        for _ in range(times):
            self.show(move(0.0), 15)
            for e in ramp:
                self.show(move(peak * e))
            self.show(move(peak), hold)
            for e in reversed(ramp):
                self.show(move(peak * e))
            self.show(move(0.0), 10)
        return self.analyzer.rep_count


# --- configuration ---------------------------------------------------------


def test_fixture_has_all_ten():
    assert set(CONFIGS) == set(CASES) and len(CASES) == 10
    assert all(is_supported(slug) for slug in CASES)


LEGS = {"left_knee", "right_knee", "left_ankle", "right_ankle"}


@pytest.mark.parametrize("slug", SLUGS)
def test_only_needed_landmarks_are_required(slug):
    needed = {lm.value for lm in make(slug).config.required_landmarks}
    if slug in ("sit-to-stand", "heel-to-toe-raises"):
        assert {"left_hip", "left_knee", "left_ankle"} <= needed
        assert not any(n.startswith("right") for n in needed)
    else:
        assert not needed & LEGS
    if slug == "heel-to-toe-raises":
        assert "left_shoulder" not in needed
    if slug.startswith("neck"):
        assert needed == {"nose", "left_ear", "left_shoulder"}


@pytest.mark.parametrize("slug", SLUGS)
def test_unneeded_body_parts_really_are_out_of_frame(slug):
    """At its own recommended distance, an upper-body exercise works with the
    legs outside the picture."""
    if slug in ("sit-to-stand", "heel-to-toe-raises"):
        return
    frame = CASES[slug].camera().shoot(CASES[slug].move(0.0))
    assert not any(Landmark(n) in frame.pixels for n in ("left_ankle", "right_ankle"))


# --- counting --------------------------------------------------------------


@pytest.mark.parametrize("noise", (0.0, 1.0))
@pytest.mark.parametrize("side", ("left", "right"))
@pytest.mark.parametrize("slug", SLUGS)
def test_each_full_movement_counts_once(slug, side, noise):
    session = Session(slug, side, CASES[slug].camera(side, noise=noise))
    assert session.reps(3) == 3, (session.codes, set(session.messages))
    assert ErrorCode.WRONG_CAMERA_VIEW not in session.codes
    assert ErrorCode.PARTIAL_BODY_VISIBLE not in session.codes
    # A good repetition is recorded as a correct one.
    assert all(rep["ok"] for rep in session.rep_codes)


@pytest.mark.parametrize("slug", SLUGS)
def test_clean_movement_raises_no_form_errors(slug):
    session = Session(slug)
    session.reps(2)
    # INCOMPLETE_ROM may flash while still travelling through the peak band.
    assert session.codes <= {ErrorCode.INCOMPLETE_ROM}, set(session.messages)


@pytest.mark.parametrize("slug", SLUGS)
def test_partial_movement_is_not_counted(slug):
    session = Session(slug)
    if session.analyzer.range is None:
        assert session.reps(3, peak=CASES[slug].partial) == 0
        return
    # The target is the patient's own, so they first have to show it.
    assert session.reps(1) == 1
    assert session.reps(2, peak=CASES[slug].partial) == 1


@pytest.mark.parametrize("slug", SLUGS)
def test_standing_still_with_jitter_counts_nothing(slug):
    session = Session(slug, camera=CASES[slug].camera(noise=2.0))
    session.show(CASES[slug].move(0.0), 300)
    assert session.analyzer.rep_count == 0


@pytest.mark.parametrize("slug", SLUGS)
def test_wobbling_at_the_peak_counts_once(slug):
    session = Session(slug)
    move = CASES[slug].move
    session.show(move(0.0), 15)
    for i in range(40):
        session.show(move(0.92 + 0.08 * (i % 2)))
    session.show(move(0.0), 15)
    assert session.analyzer.rep_count == 1


@pytest.mark.parametrize("slug", SLUGS)
def test_very_long_hold_never_double_counts(slug):
    assert Session(slug).reps(1, hold=250) <= 1


@pytest.mark.parametrize("slug", SLUGS)
def test_cues_follow_the_movement(slug):
    session = Session(slug)
    session.reps(2)
    cues = CONFIGS[slug]["ruleConfig"]["movementStateConfig"]["cues"]
    expected = {cues[k].replace("{side}", "left") for k in ("UP", "DOWN", "REP")}
    assert expected <= set(session.guidance)
    assert not any("{" in g for g in session.guidance)


# --- directions ------------------------------------------------------------


@pytest.mark.parametrize(
    "slug", ("seated-trunk-rotation", "seated-side-bending", "standing-side-bends")
)
@pytest.mark.parametrize("side,wrong", (("left", "right"), ("right", "left")))
def test_wrong_direction_is_not_counted(slug, side, wrong):
    session = Session(slug, side)
    assert session.reps(2, move=lambda e: CASES[slug].move(e, wrong)) == 0
    assert ErrorCode.WRONG_SIDE_MOVEMENT in session.codes
    assert any(f"to your {wrong}" in m for m in session.messages)


@pytest.mark.parametrize("move", ("neck-flexion", "neck-extension"))
def test_nodding_the_opposite_way_is_not_counted(move):
    other = "neck-extension" if move == "neck-flexion" else "neck-flexion"
    session = Session(move)
    assert session.reps(2, move=CASES[other].move) == 0
    assert ErrorCode.EXCESSIVE_MOVEMENT in session.codes


# --- movements that merely look similar ------------------------------------


def test_shoulder_movement_is_not_neck_movement():
    session = Session("neck-flexion", camera=Camera("left", 1.6, 1.2))
    assert session.reps(2, move=lambda e: body(pitch=35 * e)) == 0
    assert ErrorCode.TRUNK_COMPENSATION in session.codes


def test_turning_only_the_head_is_not_trunk_rotation():
    assert Session("seated-trunk-rotation").reps(
        2, move=lambda e: body(seated=1, head_turn=60 * e)) == 0


def test_leaning_is_not_trunk_rotation():
    session = Session("seated-trunk-rotation")
    assert session.reps(2, move=lambda e: body(seated=1, bend=25 * e)) == 0
    assert ErrorCode.TRUNK_LEAN in session.codes


def test_tilting_only_the_head_is_not_side_bending():
    def move(e):
        points = body(seated=1)
        points["nose"] = points["nose"] + V([0.08 * e, 0, 0])
        return points
    assert Session("seated-side-bending").reps(2, move=move) == 0


@pytest.mark.parametrize("arm_side", ("left", "right"))
def test_one_arm_is_enough_for_a_front_raise(arm_side):
    assert Session("front-arm-raise").reps(
        2, move=lambda e: front_raise(e, sides=(arm_side,))) == 2


def test_curling_is_not_a_front_raise():
    assert Session("front-arm-raise").reps(
        2, move=lambda e: front_raise(e, curl=True)) == 0


def test_raising_sideways_is_flagged():
    session = Session("front-arm-raise")
    session.reps(1, move=lambda e: front_raise(e, sideways=True))
    assert any("not out to the side" in m for m in session.messages)


def test_raising_overhead_is_flagged_and_counts_once():
    session = Session("front-arm-raise", camera=Camera("front", 2.2, 1.3))
    assert session.reps(2, move=lambda e: front_raise(e, full=165)) == 2
    assert any("Shoulder height is enough" in m for m in session.messages)


def test_lifting_the_whole_arm_is_not_external_rotation():
    session = Session("shoulder-external-rotation")

    def move(e):
        a = math.radians(70 * e)
        return body(arms={"left": arm(V([math.sin(a), -math.cos(a), 0]))})

    assert session.reps(2, move=move) == 0
    assert ErrorCode.ELBOW_DRIFT in session.codes


def test_elbow_leaving_the_side_is_flagged():
    session = Session("shoulder-external-rotation")
    session.show(external(0.0, abduct=26), 10)
    assert any("tucked" in m for m in session.messages)


def test_wall_slide_needs_both_arms():
    session = Session("wall-arm-slides")
    assert session.reps(2, move=lambda e: wall(e, sides=("left",))) == 0
    assert ErrorCode.ASYMMETRIC_LOAD in session.codes


def test_wall_slide_with_straight_arms_is_paused():
    session = Session("wall-arm-slides", camera=Camera("front", 2.4, 1.4))
    assert session.reps(1, move=lambda e: wall(e, hands_down=True, full=100)) == 0
    assert any("hands point up" in m for m in session.messages)


def test_straightening_the_leg_while_seated_is_not_standing():
    assert Session("sit-to-stand").reps(
        2, move=lambda e: body(seated=1, pitch=5, kick=85 * e)) == 0


def test_not_standing_fully_is_flagged():
    session = Session("sit-to-stand")
    session.reps(1, move=lambda e: body(seated=1 - 0.78 * e))
    assert any("Stand up fully" in m for m in session.messages)


def test_lifting_one_foot_is_not_a_heel_raise():
    assert Session("heel-to-toe-raises").reps(
        2, move=lambda e: body(knee_lift=0.12 * e)) == 0


def test_squatting_is_not_a_heel_raise():
    session = Session("heel-to-toe-raises")
    assert session.reps(3, move=lambda e: body(seated=0.4 * e)) == 0
    assert ErrorCode.KNEE_FLEXED in session.codes


def test_heel_raise_recovers_after_the_patient_moves():
    session = Session("heel-to-toe-raises")
    assert session.reps(2) == 2
    # Steps away from the camera, then carries on.
    moved = (-0.5, 0.0, 0.0)
    session.show(body(shift=moved), 160)
    before = session.analyzer.rep_count
    assert before == 2
    assert session.reps(2, move=lambda e: body(heel=0.06 * e, shift=moved)) == before + 2


# --- camera position -------------------------------------------------------


@pytest.mark.parametrize("slug", SLUGS)
def test_wrong_view_pauses_counting(slug):
    case = CASES[slug]
    wrong = "left" if case.view == "front" else "front"
    session = Session(slug, camera=Camera(wrong, case.distance + 0.6, case.height))
    assert session.reps(2) == 0
    assert not session.last.tracking_valid


@pytest.mark.parametrize("slug", [s for s in SLUGS if CASES[s].view is None])
def test_wrong_side_to_camera_pauses_counting(slug):
    session = Session(slug, "left", CASES[slug].camera("right"))
    assert session.reps(2) == 0
    assert session.codes & {ErrorCode.WRONG_SIDE_FACING, ErrorCode.PARTIAL_BODY_VISIBLE}


@pytest.mark.parametrize("slug", SLUGS)
def test_missing_landmark_gives_this_exercises_own_advice(slug):
    analyzer = make(slug)
    positioning = analyzer.config.positioning
    assert positioning and "{" not in positioning

    frame = CASES[slug].camera().shoot(CASES[slug].move(0.0))
    hidden = analyzer.config.required_landmarks[-1]
    pixels = {k: v for k, v in frame.pixels.items() if k is not hidden}
    result = analyzer.analyze(
        PoseFrame(pixels=pixels, normalized=frame.normalized, width=W, height=H),
        people_detected=1, now=1.0)
    message = result.errors[0].message
    assert not result.tracking_valid
    assert message.startswith(positioning.rstrip("."))
    assert hidden.value.replace("_", " ") in message
    # Only the full-body exercise may ask for the whole body.
    assert ("entire body" in message) == (slug == "sit-to-stand")

    nobody = analyzer.analyze(None, people_detected=0, now=2.0)
    assert nobody.errors[0].message == positioning


def test_exercises_without_advice_keep_the_original_wording():
    old = json.loads(
        (FIXTURES / "side_exercise_rule_configs.json").read_text(encoding="utf-8"))
    config = old["elbow-extension"]["ruleConfig"]
    analyzer = build_analyzer(RuleConfig.from_payload(
        {**config, "exerciseSlug": "elbow-extension", "side": "LEFT"}))
    empty = PoseFrame(pixels={}, normalized={}, width=W, height=H)
    message = analyzer.analyze(empty, people_detected=1, now=1.0).errors[0].message
    assert message.startswith("Move back so your full body is visible (cannot see: ")
    nobody = analyzer.analyze(None, people_detected=0, now=2.0)
    assert nobody.errors[0].message == "Step into view so the camera can see your whole body."


# --- resting level ---------------------------------------------------------


def test_resting_level_warms_up_ignores_dips_and_forgets():
    level = RestingLevel()
    assert level.push(10.0, 0.0) is None
    for i in range(1, 50):
        value = level.push(10.0 if i % 3 else 5.0, i * DT)
    assert value == pytest.approx(10.0)
    for i in range(50, 250):
        value = level.push(4.0, i * DT)
    assert value == pytest.approx(4.0)
