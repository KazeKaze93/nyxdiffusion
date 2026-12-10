import os
import sys
import tempfile
import shutil
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from nyxdiffusion import batching  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


class BatchingTest(unittest.TestCase):
    def test_a_sheet_is_made_in_passes(self):
        self.assertEqual(batching.passes(10, 4), [4, 4, 2])
        self.assertEqual(batching.passes(3, 8), [3])
        self.assertEqual(batching.passes(5, 1), [1, 1, 1, 1, 1])
        self.assertEqual(batching.size({"batch": 20}), batching.MOST)
        self.assertEqual(batching.size({"batch": "x"}), 1)
        self.assertEqual(batching.size({}), 1)

    def test_what_goes_one_picture_at_a_time_says_why(self):
        plain = {"batch": 4, "sampler": "euler", "prompt": "a lighthouse", "negative": ""}
        self.assertEqual(batching.why_not(plain), "")
        self.assertEqual(batching.why_not(dict(plain, batch=1, regions={"x": 1})), "")
        cases = [
            ({"prompt": "a {sg:Scene:Night} lighthouse"}, "Words drawn"),
            ({"prompt": "a {red|blue} lighthouse"}, "Words drawn"),
            ({"negative": "__bad_words__"}, "Words drawn"),
            ({"_references": [{"kind": "character"}]}, "References"),
            ({"_controls": [{"kind": "depth"}]}, "Guides"),
            ({"regions": {"parts": []}}, "Regions"),
            ({"turbo": True}, "Turbo"),
            ({"early": True}, "half-way"),
            ({"transparent": True}, "Transparent"),
            ({"sampler": "some_addon_sampler"}, "This sampler"),
        ]
        for change, said in cases:
            self.assertIn(said, batching.why_not(dict(plain, **change)), change)


class BatchRequestTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-test-")

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_the_request_keeps_a_batch_only_where_the_host_makes_one(self):
        class BatchHost(FakeHost):
            def batches(self):
                return True

        works = Works(BatchHost(), self.folder, os.path.join(self.folder, "styles"))
        self.assertEqual(works.clean({"batch": 4})["batch"], 4)
        self.assertEqual(works.clean({"batch": 99})["batch"], batching.MOST)
        self.assertNotIn("batch", works.clean({"batch": 1}))
        self.assertNotIn("batch", works.clean({}))
        options = works.answer_options()[1]["batch"]
        self.assertEqual((options["can"], options["most"]), (True, batching.MOST))
        other = Works(FakeHost(), self.folder, os.path.join(self.folder, "styles"))
        self.assertNotIn("batch", other.clean({"batch": 4}))
        self.assertFalse(other.answer_options()[1]["batch"]["can"])


if __name__ == "__main__":
    unittest.main()


class PassesTest(unittest.TestCase):
    """ComfyHost.generate() with the model pass stubbed: which pictures go into which pass."""

    def host(self, fail_above=None):
        from nyxdiffusion.comfy import ComfyHost

        host = object.__new__(ComfyHost)
        passes = []

        def made(request, params, references, family, early=None, resume=None, batch=None):
            seeds = [one["seed"] for one in batch] if batch else [params["seed"]]
            if fail_above is not None and len(seeds) > fail_above:
                raise RuntimeError("CUDA out of memory. Tried to allocate 2.00 GiB")
            passes.append(seeds)
            return ["picture %d" % seed for seed in seeds], "model.safetensors", None

        host._made = made
        host._on_queue = lambda run, stopped: run()
        host._check_sampling = lambda request: None
        host._check_mix = lambda model, mix: None
        return host, passes

    def make(self, host, **request):
        made = []
        host.generate(dict({"prompt": "a lighthouse", "negative": "", "sampler": "euler", "seed": 10}, **request), request.pop("count", 5),
                      lambda image, params, infotext: made.append((image, params["seed"], params.get("batch"))), lambda: False)
        return made

    def test_pictures_go_in_passes_with_their_own_seeds(self):
        host, passes = self.host()
        made = self.make(host, batch=2, count=5)
        self.assertEqual(passes, [[10, 11], [12, 13], [14]])
        self.assertEqual(made, [("picture 10", 10, 2), ("picture 11", 11, 2), ("picture 12", 12, 2), ("picture 13", 13, 2), ("picture 14", 14, None)])
        # What cannot go in a batch goes one at a time.
        host, passes = self.host()
        self.make(host, batch=4, count=3, sampler="euler_dy")
        self.assertEqual(passes, [[10], [11], [12]])

    def test_a_pass_with_no_memory_is_made_again_with_half_as_many(self):
        host, passes = self.host(fail_above=2)
        made = self.make(host, batch=8, count=6)
        self.assertEqual(passes, [[10, 11], [12, 13], [14, 15]])
        self.assertEqual([seed for _, seed, _ in made], list(range(10, 16)))
        # Another error is not taken for that.
        host, passes = self.host()
        host._made = lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("The model pass broke."))
        with self.assertRaisesRegex(RuntimeError, "broke"):
            self.make(host, batch=4, count=4)
