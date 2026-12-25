"""The person of a picture put into the clothes of another picture and the pose of a third (Change,
answer_instruct's "outfit"). Each is a pass of its own, the pose first: told of both at once, the
edit models take the face of the clothes' picture. And a pose is never shown to them as the picture
it is taken from: they would take the person along. They get its skeleton.

The words are in English, never translated: they are told to a model."""

from typing import Any, Dict, List, Optional

POSE = ("Change only the pose of the person in image 1: they take the pose drawn as coloured lines in image 2, an OpenPose map of the head, "
        "arms and legs. The lines themselves are not drawn. The face, eyes, hairstyle, hair colour, clothes and the background stay those of image 1.")
CLOTHES = ("Change only the clothes of the person in image 1: dress them in the clothes and shoes from image 2. The face, eyes, hairstyle and "
           "hair colour, the pose and the background of image 1 stay exactly as they are.")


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
