"""A LoRA's weight over the steps (nyxdiffusion/lora_steps.py), with a stand-in model."""
import copy
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

try:
    import torch
except ImportError:
    torch = None

from nyxdiffusion import lora_steps  # noqa: E402


class ScheduleTest(unittest.TestCase):
    def test_the_list_is_read_as_loractl_writes_it(self):
        self.assertIsNone(lora_steps.schedule_of("0.8", 25))
        self.assertIsNone(lora_steps.schedule_of("", 25))
        self.assertEqual(lora_steps.schedule_of("1@0.5, 0@0", 25), [(0.0, 0.0), (0.5, 1.0)])
        self.assertEqual(lora_steps.schedule_of("1@0,0.2@25", 25), [(0.0, 1.0), (1.0, 0.2)])   # step 25 of 25
        self.assertEqual(lora_steps.schedule_of("1@1", 25), [(1.0, 1.0)])                     # 1 is the last share, not step 1
        self.assertEqual(lora_steps.schedule_of("1@13", 25), [(0.5, 1.0)])
        with self.assertRaises(ValueError):
            lora_steps.schedule_of("1@half", 25)

    def test_the_weight_goes_in_a_straight_line_and_stays_outside(self):
        schedule = [(0.2, 0.0), (0.6, 1.0)]
        self.assertEqual(lora_steps.weight_at(schedule, 0.0), 0.0)
        self.assertAlmostEqual(lora_steps.weight_at(schedule, 0.4), 0.5)
        self.assertEqual(lora_steps.weight_at(schedule, 0.9), 1.0)
        self.assertEqual(lora_steps.weight_at([(0.5, 0.7)], 0.1), 0.7)

    def test_the_host_sees_the_lora_on_the_text_encoder_alone(self):
        text, found = lora_steps.split("1girl, <lora:Hero:0@0,0.8@0.5>, <lora:Look:0.6>, smile", 25)
        self.assertEqual(text, "1girl, <lora:Hero:0.8:0>, <lora:Look:0.6>, smile")
        self.assertEqual(found, [("Hero", [(0.0, 0.0), (0.5, 0.8)])])
        self.assertEqual(lora_steps.split("no tags", 25), ("no tags", []))
        self.assertEqual(lora_steps.flat("<lora:Hero:1@0,0.25@1>", 25), "<lora:Hero:1>")

    def test_the_step_of_a_call_from_the_runs_noise_levels(self):
        levels = [14.0, 7.0, 3.0, 1.0, 0.0]          # four steps
        self.assertEqual(lora_steps.share_of(14.0, levels), 0.0)
        self.assertAlmostEqual(lora_steps.share_of(7.0, levels), 1 / 3.0)
        self.assertAlmostEqual(lora_steps.share_of(5.0, levels), 1 / 3.0)   # a second call within step two
        self.assertEqual(lora_steps.share_of(1.0, levels), 1.0)
        share = lora_steps.share_from_options(lambda: 0.25)
        self.assertEqual(share(3.0, {"sample_sigmas": levels}), 2 / 3.0)
        self.assertEqual(share(3.0, {}), 0.25)
        self.assertIsNone(lora_steps.share_from_options()(3.0, {}))


class RefusedTest(unittest.TestCase):
    def test_a_list_that_cannot_be_read_or_one_in_a_region_is_refused_before_the_queue(self):
        self.assertIsNone(lora_steps.problem({"prompt": "<lora:Hero:0@0,1@0.5>", "negative": "", "steps": 25}))
        self.assertIn("WEIGHT@WHEN", lora_steps.problem({"prompt": "<lora:Hero:1@soon>"}))
        self.assertIn("region", lora_steps.problem({"prompt": "a", "regions": {"prompts": ["<lora:Hero:0@0,1@1>", "b"]}}))
        self.assertIsNone(lora_steps.problem({"prompt": "a", "regions": {"prompts": ["<lora:Hero:0.7>", "b"]}}))

        import shutil
        import tempfile

        from nyxdiffusion.host import FakeHost
        from nyxdiffusion.web import Works

        folder = tempfile.mkdtemp()
        try:
            works = Works(FakeHost(), folder)
            status, body = works.answer_sheet({"request": {"prompt": "a cat <lora:Hero:1@soon>", "count": 1}})
            self.assertEqual(status, 400)
            self.assertIn("WEIGHT@WHEN", body["error"])
            self.assertEqual(works.answer_jobs()[1]["jobs"], [])
        finally:
            shutil.rmtree(folder, ignore_errors=True)


@unittest.skipIf(torch is None, "needs torch")
class OverStepsTest(unittest.TestCase):
    def test_the_lora_is_added_at_the_weight_of_each_step_and_taken_off_after(self):
        from nyxdiffusion.masked_lora import Delta

        class Model(torch.nn.Module):
            def __init__(self):
                torch.nn.Module.__init__(self)
                self.layer = torch.nn.Linear(4, 4, bias=False)
                torch.nn.init.zeros_(self.layer.weight)

            def forward(self, x, t, **c):
                return self.layer(x)

        model = Model()
        delta = Delta(full=torch.eye(4))
        over = lora_steps.OverSteps([({"layer": delta}, [(0.0, 0.0), (1.0, 1.0)])], lora_steps.share_from_options())
        self.assertIs(copy.deepcopy({"w": over})["w"], over)
        levels = [10.0, 5.0, 2.0, 0.0]               # three steps: shares 0, 0.5, 1
        wrapped = over.wrapper(model)
        x = torch.ones(1, 4)
        made = [wrapped(model, {"input": x, "timestep": torch.tensor([sigma]),
                                "c": {"transformer_options": {"sample_sigmas": torch.tensor(levels)}}})
                for sigma in levels[:3]]
        self.assertEqual([float(out[0, 0]) for out in made], [0.0, 0.5, 1.0])
        self.assertEqual(over.weights, [[0.0], [0.5], [1.0]])
        self.assertEqual(float(model(x, None)[0, 0]), 0.0)                  # the hooks are off again
        # A call whose step cannot be told is an error, and leaves no hook behind.
        with self.assertRaises(RuntimeError):
            wrapped(model, {"input": x, "timestep": torch.tensor([5.0]), "c": {}})
        self.assertEqual(len(model.layer._forward_hooks), 0)

    def test_a_wrapper_that_was_there_runs_inside(self):
        order = []
        over = lora_steps.OverSteps([], lambda sigma, options: 0.0)
        wrapped = over.wrapper(None, lambda apply_model, args: order.append("inner") or args["input"])
        wrapped(lambda x, t, **c: x, {"input": torch.zeros(1), "timestep": 1.0, "c": {}})
        self.assertEqual(order, ["inner"])


if __name__ == "__main__":
    unittest.main()
