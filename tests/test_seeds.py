"""Seeds from 0 to 2^64 - 1, digit for digit (nyxdiffusion/seeds.py): what is asked is what is made,
kept and written into the file."""
import json
import os
import shutil
import sys
import tempfile
import time
import unittest

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import seeds  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.library import Library, read_parameters  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

try:
    import torch
except ImportError:
    torch = None

MOST = 2 ** 64 - 1


class SeedsTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder, True)
        self.works = Works(FakeHost(), self.folder, [])

    def done(self, answer):
        self.assertEqual(answer[0], 200, answer)
        for _ in range(500):
            job = self.works.queue.get(answer[1]["job"]["id"])
            if job is not None and job.state in ("done", "failed", "cancelled"):
                self.assertEqual(job.state, "done", job.error)
                return job.pictures
            time.sleep(0.02)
        self.fail("the job did not end")

    def test_the_seeds_of_before_count_on_as_before(self):
        """[GEN-093] Only past the largest is there anything new: it goes on from 0."""
        self.assertEqual([seeds.after(seed, 3) for seed in (0, 41, 2 ** 31 - 1, 2 ** 32 - 1)], [3, 44, 2 ** 31 + 2, 2 ** 32 + 2])
        self.assertEqual([seeds.after(MOST - 1, number) for number in range(4)], [MOST - 1, MOST, 0, 1])

    def test_a_batch_of_the_largest_seeds(self):
        """[GEN-093] Each picture has the seed it was made with, in its record, its file and after
        a new start; a seed as it was limited to before is another picture."""
        self.done(self.works.answer_sheet({"request": {"prompt": "a lighthouse", "count": 3, "seed": MOST - 1, "width": 256, "height": 256}}))
        pictures = self.works.answer_library()[1]["sheets"][0]["pictures"]
        self.assertEqual([one["params"]["seed"] for one in pictures], [MOST - 1, MOST, 0])
        self.assertEqual([one["params"]["seed"] for one in Library(self.works.library.folder).sheets()[0]["pictures"]], [MOST - 1, MOST, 0])
        self.assertEqual(self.works.settings()["seed"], MOST - 1)
        self.assertEqual(json.loads(json.dumps(pictures[1]))["params"]["seed"], MOST)
        with Image.open(self.works.library.path(pictures[1]["id"])) as kept:
            self.assertEqual(read_parameters(kept.info["parameters"])["seed"], MOST)
            seen = kept.convert("RGB").tobytes()
        self.assertEqual(FakeHost.draw(MOST, 256, 256).tobytes(), seen)
        self.assertNotEqual(FakeHost.draw(2 ** 32 - 1, 256, 256).tobytes(), seen)
        # More like it, each tool that takes a seed of its own, and what works on several spots.
        self.done(self.works.answer_sheet({"like": {"id": pictures[1]["id"], "strength": 0.2, "count": 2}}))
        self.assertEqual([one["params"]["seed"] for one in self.works.answer_library()[1]["sheets"][0]["pictures"]], [MOST, MOST])
        picture = pictures[1]["id"]
        # What the engine was asked for, what the record says and what the file says.
        host, asked = self.works.host, []
        finish, repaint = host.finish, host.repaint
        host.finish = lambda image, params, how: asked.append(params["seed"]) or finish(image, params, how)
        host.repaint = lambda image, mask, params, how: asked.append(how["seed"]) or repaint(image, mask, params, how)
        made = [self.works.library.get(one) for one in self.done(self.works.answer_redraw({"id": picture, "prompt": "a tower", "count": 2, "seed": MOST}))]
        self.assertEqual((asked, [one["params"]["seed"] for one in made], [one["params"]["redraw"]["seed"] for one in made]), ([MOST, 0], [MOST, 0], [MOST, 0]))
        asked.clear()
        made = [self.works.library.get(one) for one in self.done(self.works.answer_extend({"id": picture, "sides": {"right": 64, "left": 64}, "count": 2, "seed": MOST}))]
        # Two sides, each with a seed of its own.
        self.assertEqual((asked, [one["params"]["extend"]["seed"] for one in made]), ([MOST, 999, 0, 1000], [MOST, 0]))
        again = Library(self.works.library.folder)
        self.addCleanup(again.close)
        self.assertEqual([again.get(one["id"])["params"]["extend"]["seed"] for one in made], [MOST, 0])

    @unittest.skipIf(torch is None, "no torch here")
    def test_torch_draws_from_each_of_them(self):
        """[GEN-093] The noise of a batch of the largest seeds is that of each alone, a second
        stage's too (the seed plus one)."""
        from nyxdiffusion.comfy import _NoisePerPicture

        def make(x, seed=None):
            generator = torch.Generator().manual_seed(seed)
            return lambda sigma, sigma_next: torch.randn(x.shape, generator=generator)

        x = torch.zeros(3, 4, 8, 8)
        each = [MOST - 1, MOST, 0]
        for more in (0, 1):
            drawn = _NoisePerPicture(each)._each(make)(x, seed=seeds.after(each[0], more))(1, 0)
            for at, seed in enumerate(each):
                alone = make(x[:1], seed=seeds.after(seed, more))(1, 0)
                self.assertTrue(torch.equal(drawn[at:at + 1], alone), (more, seed))
        # Not the largest one: on the processor torch, and so ComfyUI, goes by the last 32 bits.
        self.assertFalse(torch.equal(make(x, seed=12345678901234567890)(1, 0), make(x, seed=2 ** 32 - 1)(1, 0)))


if __name__ == "__main__":
    unittest.main()
