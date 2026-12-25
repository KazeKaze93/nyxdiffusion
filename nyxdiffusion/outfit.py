"""The person of a picture put into the clothes of another picture and the pose of a third (Change,
answer_instruct's "outfit"). Each is a pass of its own, the pose first: told of both at once, the
edit models take the face of the clothes' picture. And a pose is never shown to them as the picture
it is taken from: they would take the person along. They get its skeleton.

The words are in English, never translated: they are told to a model."""

from typing import Any, Dict, List, Optional

# Short on purpose: told more of the stick figure, FLUX.2 Klein draws it into the picture, or a second person beside the first.
POSE = "Change the pose of the person in image 1 to match the pose in image 2. Keep the character, clothes, art style and background."
CLOTHES = ("Change only the clothes of the person in image 1: dress them in the clothes and shoes from image 2. The face, eyes, hairstyle and "
           "hair colour, the pose and the background of image 1 stay exactly as they are.")


# Places among the points of a body (pose_edit): the nose, eyes and ears; the neck; the hips.
HEAD, NECK, HIPS = (0, 14, 15, 16, 17), 1, (8, 11)


def passes(outfit, more):
    # type: (Dict[str, Any], str) -> List[Dict[str, str]]
    """What is asked of the model, in order: {"by": "pose" or "clothes", "words"}; the user's own
    words go with the last."""
    made = []
    if outfit.get("pose") or outfit.get("pose_ref"):
        made.append({"by": "pose", "words": POSE})
    if outfit.get("clothes"):
        made.append({"by": "clothes", "words": CLOTHES})
    if made and more.strip():
        made[-1]["words"] += " " + more.strip()
    return made


def stick_figure(figure, width, height):
    # type: (Dict[str, Any], int, int) -> Any
    """The pose as an edit model is shown it: arms, legs and trunk as OpenPose draws them, the head an
    oval. Without the fingers and the points of a face, whose thin lines it copies onto the person."""
    from PIL import Image, ImageDraw

    from . import pose_edit

    picture = Image.new("RGB", (width, height))
    canvas = ImageDraw.Draw(picture)
    thick = max(4, max(width, height) // 76)
    body = [None if point is None else (point[0] * width, point[1] * height) for point in figure["body"]]
    for (first, second), colour in zip(pose_edit.LIMBS, pose_edit.COLOURS):
        a, b = body[first - 1], body[second - 1]
        if a is None or b is None or first - 1 in HEAD or second - 1 in HEAD:
            continue
        canvas.line([a, b], fill=colour, width=thick * 2)
        for x, y in (a, b):
            canvas.ellipse([x - thick, y - thick, x + thick, y + thick], fill=colour)
    head, neck = [body[number] for number in HEAD if body[number] is not None], body[NECK]
    if head:
        x, y = sum(point[0] for point in head) / len(head), sum(point[1] for point in head) / len(head)
        # As large as the way to the neck tells, within what a head can be in this frame.
        away = 0.055 * height if neck is None else 0.62 * ((x - neck[0]) ** 2 + (y - neck[1]) ** 2) ** 0.5
        tall = min(max(away, 0.02 * height), 0.16 * height)
        if neck is not None:
            canvas.line([neck, (x, y)], fill=pose_edit.COLOURS[12], width=thick * 2)
        canvas.ellipse([x - tall * 0.8, y - tall, x + tall * 0.8, y + tall], fill=(0, 0, 255))
    return picture


def below_the_head(figure):
    # type: (Dict[str, Any]) -> float
    """From where down a picture of clothes is shown to the model, in shares of its height: the edit
    models take the hair and the face of whoever wears the clothes along with them. 0.0, all of it,
    where the head is not seen to be above the shoulders, or little would be left."""
    body = figure["body"]
    head = [body[number][1] for number in HEAD if body[number] is not None]
    neck, hips = body[NECK], [body[number][1] for number in HIPS if body[number] is not None]
    if not head or neck is None or max(head) >= neck[1] or (hips and min(hips) <= neck[1]):
        return 0.0
    # The chin is about half way from the nose to the neck.
    chin = (max(head) + neck[1]) / 2.0
    return chin if 0.02 < chin < 0.6 else 0.0


def largest(figures):
    # type: (List[Dict[str, Any]]) -> Optional[Dict[str, Any]]
    """The figure that takes the most of the picture: the one whose pose is meant."""
    def size(figure):
        points = [point for point in figure["body"] if point is not None]
        if len(points) < 2:
            return 0.0
        across, down = [point[0] for point in points], [point[1] for point in points]
        return (max(across) - min(across)) * (max(down) - min(down))

    return max(figures, key=size) if figures else None
