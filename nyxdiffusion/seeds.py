"""The seeds of pictures, films, sounds and 3D models: whole numbers from 0 to 2^64 - 1, all that
torch's generators and ComfyUI take. -1 asks for a random one."""

MOST = 2 ** 64 - 1


def after(seed, number):
    # type: (int, int) -> int
    """The seed `number` further on: the next pictures of a batch. After the largest comes 0."""
    return (int(seed) + int(number)) % (MOST + 1)
