"""A picture from outside looks in the library as its own program shows it, and a picture cut out
stays cut out: colour profiles, turned and clear pictures, 16 bits, the edge of what is cut out.

Every file goes through the app's server as the page sends it. What is right is said by the colour
engine of Pillow (littlecms) from the file itself, never by `convert("RGB")`: that drops a profile
as the server did, and the tests held the one to the other."""
import io
import os
import struct
import subprocess
import sys
import time
import unittest

import numpy as np
from PIL import Image, ImageCms, ImageDraw, ImageOps

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import test_import_rust as imports  # noqa: E402
from test_library_rust import SERVER, cargo  # noqa: E402
from nyxdiffusion import brought  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402


def setUpModule():
    subprocess.run([cargo(), "build", "--quiet", "--bin", "nyxd-serve"], cwd=SERVER, check=True)


def fixed(*numbers):
    return b"".join(struct.pack(">i", int(round(number * 65536))) for number in numbers)


def profile(space, tags, kind=b"mntr", connection=b"XYZ "):
    """An ICC profile of version 2 by hand: its head and the tags given."""
    body, table, at = b"", b"", 128 + 4 + 12 * len(tags)
    for name, data in tags:
        data += b"\0" * (-len(data) % 4)
        table += name + struct.pack(">II", at + len(body), len(data))
        body += data
    size = at + len(body)
    head = struct.pack(">I4s4s4s4s4s", size, b"none", b"\x02\x40\0\0", kind, space, connection) + struct.pack(">6H", 2026, 1, 1, 0, 0, 0)
    head += b"acsp" + b"\0" * 28 + fixed(0.9642, 1.0, 0.8249) + b"\0" * 48
    return head + struct.pack(">I", len(tags)) + table + body


def words(text):
    return b"desc\0\0\0\0" + struct.pack(">I", len(text) + 1) + text + b"\0" + b"\0" * 78


def point(*xyz):
    return b"XYZ \0\0\0\0" + fixed(*xyz)


def gamma(power):
    return b"curv\0\0\0\0" + struct.pack(">IH", 1, int(round(power * 256)))


def matrix(name, red, green, blue, power):
    return profile(b"RGB ", [(b"desc", words(name)), (b"wtpt", point(0.9642, 1.0, 0.8249)), (b"rXYZ", point(*red)), (b"gXYZ", point(*green)),
                             (b"bXYZ", point(*blue)), (b"rTRC", gamma(power)), (b"gTRC", gamma(power)), (b"bTRC", gamma(power))])


P3 = matrix(b"Display P3", (0.51512, 0.2412, -0.00105), (0.29198, 0.69225, 0.04189), (0.1571, 0.06657, 0.78407), 2.2)
ADOBE = matrix(b"Adobe RGB (1998)", (0.60974, 0.31111, 0.01947), (0.20528, 0.62567, 0.06087), (0.14919, 0.06322, 0.74457), 2.19921875)
SRGB = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
GREY = profile(b"GRAY", [(b"desc", words(b"Grey 1.0")), (b"wtpt", point(0.9642, 1.0, 0.8249)), (b"kTRC", gamma(1.0))])


def table():
    """A profile whose colours stand in a table (lut8, RGB to Lab): the red and the blue changed places."""
    steps = np.array([(r, g, b) for r in range(9) for g in range(9) for b in range(9)], dtype=np.float64) * 255 / 8
    swapped = Image.fromarray(steps[:, ::-1].round().astype(np.uint8).reshape(27, 27, 3))
    lab = ImageCms.applyTransform(swapped, ImageCms.buildTransform(ImageCms.createProfile("sRGB"), ImageCms.createProfile("LAB"), "RGB", "LAB"))
    levels = np.asarray(lab).reshape(-1, 3) ^ np.array([0, 128, 128], dtype=np.uint8)  # Pillow's a and b have a sign, a table's do not
    straight = bytes(range(256)) * 3
    body = b"mft1\0\0\0\0" + bytes([3, 3, 9, 0]) + fixed(1, 0, 0, 0, 1, 0, 0, 0, 1) + straight + levels.tobytes() + straight
    return profile(b"RGB ", [(b"desc", words(b"Table")), (b"wtpt", point(0.9642, 1.0, 0.8249)), (b"A2B0", body)], connection=b"Lab ")


def colourful(size=(96, 64)):
    """Smooth colours through the whole cube, and a grey ramp."""
    x, y = np.meshgrid(np.linspace(0, 1, size[0]), np.linspace(0, 1, size[1]))
    made = np.stack([x, y, (np.sin(x * 9 + y * 5) + 1) / 2], axis=-1)
    made[:8] = x[:8, :, None]
    return Image.fromarray((made * 255).round().astype(np.uint8))


def in_srgb(image, icc):
    """What littlecms makes of it."""
    return ImageCms.profileToProfile(image, io.BytesIO(icc), ImageCms.createProfile("sRGB"), outputMode="RGB")


def apart(one, other):
    return np.abs(np.asarray(one, dtype=np.int16) - np.asarray(other, dtype=np.int16))


class Colours(imports.Both):
    def build(self):
        library = Library(self.engine_folder)
        self.own = library.add(Image.new("RGB", (40, 48), (90, 30, 20)), {"prompt": "p", "seed": 3}, "%032x" % 1)["id"]
        library.close()

    def begin(self):
        self.build()
        self.start()

    def kept(self, answer):
        """The picture the library keeps, as it lies on the disk."""
        self.assertEqual(answer[0], 200, answer)
        with Image.open(os.path.join(self.server_folder, "images", answer[1]["picture"]["id"] + ".png")) as image:
            image.load()
            return image

    def taken(self, data):
        return self.kept(self.ask("/import", data, "application/octet-stream"))


class ProfileTest(Colours):
    def test_a_profile_is_followed_at_every_door(self):
        """[COLOUR-001] A photo in Display P3 or Adobe RGB came in with its numbers as if they were sRGB's: duller.
        Opened, dropped, pasted and from the watched folder it goes through /import."""
        self.begin()
        image = colourful()

        def follows(name, made, right):
            # Between the steps of a table every program goes its own way: there the mean says whether it was followed.
            self.assertLessEqual(apart(made, right).mean() if name == "table" else apart(made, right).max(), 2)
        for name, icc in (("P3", P3), ("Adobe", ADOBE), ("table", table())):
            right = in_srgb(image, icc)
            self.assertGreater(apart(image, right).max(), 40, "the profile changes nothing")
            for kind, options in (("PNG", {}), ("WEBP", {"lossless": True}), ("TIFF", {})):
                with self.subTest(name, kind=kind):
                    data = imports.enc(image, kind, icc_profile=icc, **options)
                    follows(name, self.taken(data), right)
                    self.assertLessEqual(apart(brought.brought(data), right).max(), 1)
            with self.subTest(name, kind="JPEG"):
                data = imports.enc(image, "JPEG", icc_profile=icc, quality=100, subsampling=0)
                follows(name, self.taken(data), in_srgb(Image.open(io.BytesIO(data)), icc))
        data, right = imports.enc(image, "PNG", icc_profile=P3), in_srgb(image, P3)
        with self.subTest("an edit dropped on its picture"):
            self.assertLessEqual(apart(self.kept(self.ask("/edits/take?id=" + self.own, data, "application/octet-stream")), right).max(), 2)
        with self.subTest("a reference, which ControlNet reads too"):
            status, answer = self.ask("/references/add?name=a", data, "application/octet-stream")
            self.assertEqual(status, 200)
            with Image.open(os.path.join(self.server_folder, "references", answer["card"]["id"] + ".png")) as card:
                self.assertLessEqual(apart(card, right).max(), 2)
        with self.subTest("the colours of a file, for Colour match"):
            told = [self.ask("/adjust/colours/file?name=a", one, "application/octet-stream")[1] for one in (data, imports.enc(right, "PNG"))]
            self.assertEqual(*[[round(value) for value in one["mean"]] for one in told])

    def test_srgb_by_a_profile_keeps_its_numbers_and_alpha_is_not_touched(self):
        """[COLOUR-001] A profile that says sRGB moves nothing; an alpha stays as it is beside converted colours."""
        self.begin()
        image = colourful()
        self.assertEqual(apart(self.taken(imports.enc(image, "PNG", icc_profile=SRGB)), image).max(), 0)
        clear = image.copy()
        alpha = Image.linear_gradient("L").resize(image.size)
        clear.putalpha(alpha)
        made = self.taken(imports.enc(clear, "PNG", icc_profile=P3))
        self.assertEqual(apart(made.getchannel("A"), alpha).max(), 0)
        self.assertLessEqual(apart(made.convert("RGB"), in_srgb(image, P3)).max(), 2)
        grey = image.convert("L")
        made = self.taken(imports.enc(grey, "PNG", icc_profile=GREY))
        light = np.asarray(grey) / 255.0  # its curve is straight: the numbers are light itself
        right = np.where(light <= 0.0031308, light * 12.92, 1.055 * light ** (1 / 2.4) - 0.055) * 255
        self.assertLessEqual(float(np.abs(np.asarray(made)[..., 1] - right).max()), 1.5)
        self.assertGreater(apart(made, grey.convert("RGB")).max(), 40)

    def test_a_picture_of_the_library_is_read_as_it_was(self):
        """[COLOUR-001] What is in the library already keeps its numbers, though its file carries a profile."""
        self.begin()
        image = colourful((40, 48))
        path = os.path.join(self.server_folder, "images", self.own + ".png")
        data = imports.enc(image, "PNG", icc_profile=P3)
        with open(path, "wb") as handle:
            handle.write(data)
        self.ask("/mark", {"id": self.own, "picked": True})
        made = self.kept(self.ask("/frame/keep", {"id": self.own, "source": self.own, "frame": {"flip_x": True}}))
        self.assertEqual(apart(ImageOps.mirror(made), image).max(), 0)
        with open(path, "rb") as handle:
            self.assertEqual(handle.read(), data)

    def test_no_profile_stops_a_picture(self):
        """[COLOUR-001] A broken or odd profile: the picture comes in with the numbers it has."""
        self.begin()
        image = colourful()
        cut, endless = P3[:200], bytearray(P3)
        endless[128:132] = b"\xff\xff\xff\xff"
        ink = profile(b"CMYK", [(b"desc", words(b"Ink")), (b"wtpt", point(0.9642, 1.0, 0.8249))], kind=b"prtr", connection=b"Lab ")
        for name, icc in (("junk", b"junk" * 50), ("cut short", cut), ("a mad count of tags", bytes(endless)), ("CMYK", ink), ("grey, on colours", GREY)):
            for kind in ("PNG", "WEBP"):
                with self.subTest(name, kind=kind):
                    data = imports.enc(image, kind, icc_profile=icc, **({"lossless": True} if kind == "WEBP" else {}))
                    self.assertEqual(apart(self.taken(data), image).max(), 0)
                    self.assertEqual(apart(brought.brought(data), image).max(), 0)
        inks = Image.fromarray(self.noise(40, 30, 4), "CMYK")
        plain, with_ink = (self.taken(imports.enc(inks, "JPEG", quality=95, **more)) for more in ({}, {"icc_profile": ink}))
        self.assertEqual(apart(plain, with_ink).max(), 0)


class WholeTest(Colours):
    def same(self, data, right):
        """Both sides take the file in as `right`, mode and all."""
        for made in (self.taken(data), brought.brought(data).convert(right.mode)):
            self.assertEqual((made.mode, made.size), (right.mode, right.size))
            self.assertEqual(apart(made, right).max(), 0)
        self.assertIn(brought.brought(data).mode, (right.mode, "L", "LA"))

    def test_what_is_clear_in_a_palette_or_a_gif_stays_clear(self):
        """[COLOUR-004] A small PNG of the web and a GIF with clear parts came in opaque."""
        self.begin()
        shape = Image.new("RGBA", (50, 40), (0, 0, 0, 0))
        ImageDraw.Draw(shape).ellipse((8, 6, 40, 34), fill=(200, 40, 30, 255))
        palette = Image.new("P", shape.size, 0)
        palette.putpalette([0, 0, 0, 200, 40, 30, 20, 90, 200] + [0] * 759)
        ImageDraw.Draw(palette).ellipse((8, 6, 40, 34), fill=1)
        ImageDraw.Draw(palette).rectangle((0, 36, 49, 39), fill=2)
        ImageDraw.Draw(shape).rectangle((0, 36, 49, 39), fill=(20, 90, 200, 128))
        self.same(imports.enc(palette, "PNG", transparency=bytes([0, 255, 128])), shape)
        ImageDraw.Draw(shape).rectangle((0, 36, 49, 39), fill=(20, 90, 200, 255))
        gif = self.taken(imports.enc(palette, "GIF", transparency=0))
        self.assertEqual(apart(gif.getchannel("A"), shape.getchannel("A")).max(), 0)
        seen = np.asarray(shape)[..., 3] > 0
        self.assertEqual(apart(gif, shape)[seen].max(), 0)
        for mode, clear in (("RGB", (200, 40, 30)), ("L", 7), ("1", 0)):
            with self.subTest(mode):
                plain = palette.convert("RGB").convert(mode) if mode != "L" else Image.fromarray((np.asarray(palette) * 7).astype(np.uint8))
                right = plain.convert("RGBA")
                right.putalpha(Image.fromarray(np.where((np.asarray(plain).reshape(40, 50, -1) == np.array(clear)).all(axis=-1), 0, 255).astype(np.uint8)))
                self.same(imports.enc(plain, "PNG", transparency=clear), right)
        # Nothing clear in it: an ordinary picture.
        self.same(imports.enc(palette, "PNG", transparency=bytes([255, 255, 255])), palette.convert("RGB"))

    def test_a_png_and_a_webp_are_turned_as_they_say(self):
        """[COLOUR-005] Only a JPEG was turned upright; a PNG or a WebP lay on its side."""
        self.begin()
        image = colourful((40, 24))
        image.putalpha(Image.linear_gradient("L").resize(image.size))
        for turn in range(1, 9):
            exif = Image.Exif()
            exif[0x0112] = turn
            for kind, options in (("PNG", {}), ("WEBP", {"lossless": True, "exact": True})):
                with self.subTest(turn, kind=kind):
                    data = imports.enc(image, kind, exif=exif, **options)
                    self.same(data, ImageOps.exif_transpose(Image.open(io.BytesIO(data))))
        exif = Image.Exif()
        exif[0x0112] = 6
        whole = imports.enc(image, "PNG")
        late = whole[:-12] + imports.chunk(b"eXIf", exif.tobytes()[6:]) + whole[-12:]  # after the picture's data, as some programs write it
        self.assertEqual(self.taken(late).size, (24, 40))

    def test_sixteen_bits_keep_their_light(self):
        """[COLOUR-006] A grey PNG of 16 bits (a depth map, a scan) was white from 255 of 65535 on."""
        self.begin()
        ramp = np.linspace(0, 65535, 256 * 64).round().astype(np.uint16).reshape(64, 256)
        high = (ramp >> 8).astype(np.uint8)
        self.same(imports.enc(Image.fromarray(ramp), "PNG"), Image.fromarray(np.repeat(high[..., None], 3, axis=-1)))

        def by_hand(levels, colour, before=()):
            rows = [row.astype(">u2").tobytes() for row in levels]
            data = imports.png_by_hand(levels.shape[1], levels.shape[0], rows, before, colour=colour)
            head = struct.pack(">IIBBBBB", levels.shape[1], levels.shape[0], 16, colour, 0, 0, 0)
            return data[:8] + imports.chunk(b"IHDR", head) + data[33:]
        back = ramp[:, ::-1]
        both = np.dstack([high, high, high, (back >> 8).astype(np.uint8)])
        self.same(by_hand(np.dstack([ramp, back]), 4), Image.fromarray(both, "RGBA"))
        self.same(by_hand(np.dstack([ramp, back, ramp]), 2), Image.fromarray(np.dstack([high, (back >> 8).astype(np.uint8), high])))
        # The one clear grey is told by all its 16 bits.
        made = self.taken(by_hand(ramp[..., None], 0, [imports.chunk(b"tRNS", struct.pack(">H", int(ramp[10, 10])))]))
        self.assertEqual(int((np.asarray(made)[..., 3] == 0).sum()), int((ramp == ramp[10, 10]).sum()))


def cut_out(under, size=(200, 160)):
    """A shape with a hard edge; `under`: the colour hidden under what is clear."""
    image = Image.new("RGB", size, under)
    alpha = Image.new("L", size, 0)
    inside = (40, 30, 160, 130)
    bars = Image.new("RGB", size, (190, 120, 60))
    for x in range(40, 160, 12):
        ImageDraw.Draw(bars).rectangle((x, 0, x + 5, size[1]), fill=(170, 105, 70))
    ImageDraw.Draw(alpha).ellipse(inside, fill=255)
    image.paste(bars, (0, 0), alpha)
    image.putalpha(alpha)
    return image


def on_grey(image):
    flat = Image.new("RGB", image.size, (128, 128, 128))
    flat.paste(image, (0, 0), image)
    return flat


class EdgeTest(Colours):
    def build(self):
        library = Library(self.engine_folder)
        self.ids = {}
        for name, under in (("black", (0, 0, 0)), ("white", (255, 255, 255))):
            self.ids[name] = library.add(cut_out(under), {"prompt": "p", "seed": 3}, "%032x" % (1 + len(self.ids)))["id"]
            library.mark(self.ids[name], {"picked": True})
        library.close()

    def test_what_is_hidden_does_not_come_over_the_edge(self):
        """[COLOUR-003] Work that mixes neighbours drew a dark or light fringe round a picture cut out, of the
        colour hidden under its clear parts. What is hidden makes no difference now."""
        self.begin()
        ellipse = [[0.25, 0.2], [0.75, 0.2], [0.75, 0.8], [0.25, 0.8]]

        def adjust(op, **more):
            return "/adjust/keep", {"stack": {"v": 1, "steps": [dict({"op": op, "on": True}, **more)], "parts": []}}
        doings = {
            "straighten": ("/frame/keep", {"frame": {"angle": 3}}),
            "warp": ("/warp/keep", {"warp": {"cut": [{"how": "lasso", "points": [[0.05, 0.05], [0.95, 0.05], [0.95, 0.95], [0.05, 0.95]]}],
                                            "pins": [[0.5, 0.5]], "to": [[0.513, 0.507]]}}),
            "spot": ("/retouch/keep", {"retouch": {"strokes": [{"points": [[0.21, 0.5]], "size": 0.05, "how": "spot"}], "detail": 12}}),
            "tone": ("/retouch/keep", {"retouch": {"strokes": [{"points": ellipse, "size": 0.1, "how": "tone"}], "detail": 12}}),
            "sharpen": adjust("sharpen", amount=100, radius=2, edges=0), "clarity": adjust("clarity", amount=60),
            "bloom": adjust("bloom", amount=60, threshold=50, spread=40), "haze": adjust("haze", amount=50),
            "aberration": adjust("aberration", amount=50),
        }
        for name, (path, body) in doings.items():
            with self.subTest(name):
                black, white = (self.kept(self.ask(path, dict(body, id=self.ids[one], source=self.ids[one]))) for one in ("black", "white"))
                self.assertEqual(black.mode, "RGBA")
                self.assertEqual(apart(black.getchannel("A"), white.getchannel("A")).max(), 0)
                self.assertLessEqual(apart(on_grey(black), on_grey(white)).max(), 1)
                if name not in ("straighten", "warp"):  # what is clear stays as it was under its clearness
                    clear = np.asarray(white)[..., 3] == 0
                    self.assertTrue((np.asarray(white)[clear][:, :3] == 255).all())
        # And the edge has the shape's own colours, not some third one.
        black = self.kept(self.ask("/frame/keep", {"id": self.ids["black"], "source": self.ids["black"], "frame": {"angle": 3}}))
        half = np.asarray(black)[np.asarray(black)[..., 3] > 20]
        self.assertGreater(int(half[:, 0].min()), 150)

    def test_enlarging_draws_no_fringe(self):
        """[COLOUR-003] Enlarged with no pass of the model, by Lanczos (an upscale model is given the same picture):
        no dark or light line of the hidden colour."""
        self.begin()
        works = self.works
        made = {}
        for under in (0, 255):
            kept = works.library.add(cut_out((under,) * 3), {"prompt": "p", "seed": 3}, "%032x" % (50 + under))
            works.library.mark(kept["id"], {"picked": True})
            self.assertEqual(works.answer_finish({"ids": [kept["id"]], "how": {"enlarge_only": True, "scale": 2.0, "upscaler": "Lanczos"}})[0], 200)
            end = time.monotonic() + 30
            while works.queue.busy() and time.monotonic() < end:
                time.sleep(0.02)
            job = works.answer_jobs()[1]["jobs"][-1]
            self.assertEqual(job["state"], "done", job["error"])
            final = [one for one in works.library.tray() if one["id"] == kept["id"]][0]["final"]
            with Image.open(works.library.path(final)) as image:
                self.assertEqual((image.mode, image.size), ("RGBA", (400, 320)))
                made[under] = image.copy()
        self.assertLessEqual(apart(on_grey(made[0]), on_grey(made[255])).max(), 1)
        plain = colourful()
        self.assertIs(brought.filled(plain, Image.new("L", plain.size, 255)), plain)


class EditedTest(Colours):
    WORDS = ("a fox\nNegative prompt: blurry\nSteps: 20, Sampler: Euler a, CFG scale: 5, Seed: 3, Size: 40x48, Model hash: abc123, Model: dream, "
             "ADetailer model: face_yolov8n.pt, ADetailer confidence: 0.3, Hires upscale: 2, Hires upscaler: Latent, Lora hashes: \"ink: 12ab\", Version: v1.10")

    def build(self):
        library = Library(self.engine_folder)
        self.own = library.add(Image.new("RGB", (40, 48), (90, 30, 20)), {"prompt": "a fox", "seed": 3}, "%032x" % 1, self.WORDS)["id"]
        library.close()

    def test_an_edit_brings_the_words_of_its_version_back(self):
        """[COLOUR-009] Back from another editor the words were written anew from what the library knows: the hashes,
        Hires fix and ADetailer were gone, and "RNG: GPU" was added."""
        self.begin()
        data = imports.enc(Image.new("RGB", (40, 48), (9, 80, 20)), "PNG")
        made = self.kept(self.ask("/edits/take?id=" + self.own, data, "application/octet-stream"))
        self.assertEqual(made.info["parameters"], self.WORDS)
        image = Image.open(io.BytesIO(data))
        image.load()
        new = self.works._bring_edit(self.own, self.own, image)
        with Image.open(self.works.library.path(new)) as kept:
            self.assertEqual(kept.info["parameters"], self.WORDS)


class GrainTest(Colours):
    def build(self):
        library = Library(self.engine_folder)
        sky = np.linspace(90, 130, 256)[None, :, None].repeat(192, axis=0).repeat(3, axis=2)
        self.own = library.add(Image.fromarray(sky.round().astype(np.uint8)), {"prompt": "sky", "seed": 3}, "%032x" % 1)["id"]
        library.mark(self.own, {"picked": True})
        library.close()

    def test_adjust_in_turn_with_another_tool_lays_another_grain(self):
        """[COLOUR-007] Each Adjust after another tool laid the same grain on the last: it grew in a straight line."""
        self.begin()
        brighter = {"v": 1, "steps": [{"op": "levels", "on": True, "channels": {"all": {"black": 0, "gamma": 1.03, "white": 255, "out_black": 0, "out_white": 255}}}], "parts": []}
        source, noise = self.own, []
        for _ in range(5):
            answer = self.ask("/adjust/keep", {"id": self.own, "source": source, "stack": brighter})
            image = np.asarray(self.kept(answer), dtype=np.float64)[..., 0]
            # The sky goes from left to right alone: what differs down a column is grain.
            noise.append(float((image - image.mean(axis=0)).std()))
            # Made again from the same version it is the same picture.
            again = self.ask("/adjust/keep", {"id": self.own, "source": source, "stack": brighter})
            self.assertEqual(apart(self.kept(again), image[..., None].repeat(3, axis=2)).max(), 0)
            answer = self.ask("/frame/keep", {"id": self.own, "source": answer[1]["picture"]["id"], "frame": {"flip_y": True}})
            answer = self.ask("/frame/keep", {"id": self.own, "source": answer[1]["picture"]["id"], "frame": {"flip_y": True}})
            source = answer[1]["picture"]["id"]
        self.assertLess(noise[-1], noise[0] * 3, noise)


if __name__ == "__main__":
    unittest.main()
