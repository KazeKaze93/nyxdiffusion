"""nyxdiffusion.films_in: a film is read as a film, never as a list of other files. And the networks
that are kept as pickles are read as weights alone."""
import ast
import io
import os
import re
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from nyxdiffusion import films_in  # noqa: E402

try:
    import av
    from PIL import Image
except ImportError:  # pragma: no cover
    av = None

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIST = "ffconcat version 1.0\nfile film.mp4\n"


@unittest.skipIf(av is None, "needs PyAV")
class FilmsIn(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.film, self.list = os.path.join(folder.name, "film.mp4"), os.path.join(folder.name, "list.mp4")
        with av.open(self.film, "w") as out:
            stream = out.add_stream("mpeg4", rate=8)
            stream.width, stream.height, stream.pix_fmt = 64, 64, "yuv420p"
            for _ in range(4):
                out.mux(stream.encode(av.VideoFrame.from_image(Image.new("RGB", (64, 64), "red"))))
            out.mux(stream.encode())
        with open(self.list, "w", encoding="utf-8") as out:
            out.write(LIST)

    def pictures(self, opened):
        with opened as film:
            return sum(1 for _ in film.decode(video=0))

    def test_a_list_is_not_opened(self):
        """[SAFE-036] Films and sounds are, a list of other files is not."""
        self.assertEqual(self.pictures(films_in.opened(self.film)), 4)
        self.assertEqual(self.pictures(av.open(self.list)), 4)
        with self.assertRaises(av.error.FFmpegError):
            films_in.opened(self.list)

    def test_what_the_core_opens(self):
        """[SAFE-036] The same for ComfyUI's own readers of films; writing, bytes and a named kind work as before."""
        usual = av.open
        self.addCleanup(setattr, av, "open", usual)
        films_in.guard()
        once = av.open
        films_in.guard()
        self.assertIs(av.open, once)
        for given in ((self.film,), (self.film, "r")):
            self.assertEqual(self.pictures(av.open(*given)), 4)
        with open(self.film, "rb") as data:
            self.assertEqual(self.pictures(av.open(io.BytesIO(data.read()), mode="r")), 4)
        self.assertEqual(self.pictures(av.open(self.film, format="mp4")), 4)
        with self.assertRaises(av.error.FFmpegError):
            av.open(self.list, mode="r")
        for to in (io.BytesIO(), self.film + ".mp4"):
            with av.open(to, mode="w", format="mp4") as out:
                stream = out.add_stream("mpeg4", rate=8)
                stream.width, stream.height, stream.pix_fmt = 64, 64, "yuv420p"
                out.mux(stream.encode(av.VideoFrame.from_image(Image.new("RGB", (64, 64)))))
                out.mux(stream.encode())


class OneList(unittest.TestCase):
    def test_the_same_kinds_as_the_server(self):
        """[SAFE-036] One list in two languages."""
        with open(os.path.join(REPO, "app", "server", "src", "film.rs"), encoding="utf-8") as source:
            said = re.search(r'"-format_whitelist", "(.*?)"\];', source.read(), re.S).group(1)
        self.assertEqual("".join(said.replace("\\", "").split()), films_in.KINDS)

    def test_every_film_is_opened_through_it(self):
        """[SAFE-036] av.open itself is for writing."""
        for name in os.listdir(os.path.join(REPO, "nyxdiffusion")):
            if name.endswith(".py") and name != "films_in.py":
                with open(os.path.join(REPO, "nyxdiffusion", name), encoding="utf-8") as source:
                    for call in re.findall(r"\bav\.open\([^\n]*?\)", source.read()):
                        self.assertIn('"w"', call, name)


class Weights(unittest.TestCase):
    def test_pickles_are_read_as_weights(self):
        """[SAFE-037] Said at each place, not left to what this version of torch does by itself."""
        found = 0
        for folder, _, names in os.walk(os.path.join(REPO, "nyxdiffusion")):
            for name in names:
                if name.endswith(".py"):
                    with open(os.path.join(folder, name), encoding="utf-8-sig") as source:
                        tree = ast.parse(source.read())
                    for call in ast.walk(tree):
                        if isinstance(call, ast.Call) and isinstance(call.func, ast.Attribute) and call.func.attr == "load" and getattr(call.func.value, "id", "") == "torch":
                            found += 1
                            said = {one.arg: getattr(one.value, "value", None) for one in call.keywords}
                            self.assertIs(said.get("weights_only"), True, "%s:%d" % (name, call.lineno))
        self.assertGreater(found, 5)


if __name__ == "__main__":
    unittest.main()
