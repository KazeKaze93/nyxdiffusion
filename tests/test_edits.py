"""A picture edited in another program (nyxdiffusion/edits.py and the core's /edits routes)."""
import io
import os
import shutil
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import edits  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import CLIENT, Works  # noqa: E402


def png(colour, size=(16, 12)):
    buffer = io.BytesIO()
    Image.new("RGB", size, colour).save(buffer, "PNG")
    return buffer.getvalue()


class EditsTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.works = Works(FakeHost(), os.path.join(self.root, "data"))
        self.draft = self.works.library.add(Image.new("RGB", (16, 12), "red"), {"prompt": "a cat", "seed": 5}, "sheet1")
        self.works.library.mark(self.draft["id"], {"picked": True})
        # The watcher is not started here: look() is called by the tests themselves.
        patcher = mock.patch.object(edits.Edits, "start", lambda own: None)
        patcher.start()
        self.addCleanup(patcher.stop)

    def saved_again(self, path, colour):
        with open(path, "wb") as handle:
            handle.write(png(colour))
        later = time.time() - 5
        os.utime(path, (later, later))

    def test_a_saved_file_comes_back_as_a_version_and_a_later_save_as_one_more(self):
        image = self.works.library.open(self.draft["id"])
        path = self.works.edits.save(image, self.draft["id"], self.draft["id"], "seed 5")
        self.assertEqual(os.path.basename(path), "seed-5-%s.png" % self.draft["id"][:8])
        self.assertEqual(self.works.edits.look(), [])                      # not saved again yet
        self.saved_again(path, "blue")
        first = self.works.edits.look()
        self.assertEqual(len(first), 1)
        version = self.works.library.get(first[0])
        self.assertEqual((version["kind"], version["parent"], version["from"], version["params"]["fixed"]),
                         ("final", self.draft["id"], self.draft["id"], "edit"))
        self.assertEqual(self.works.library.open(first[0]).getpixel((0, 0)), (0, 0, 255))
        self.assertEqual(self.works.edits.look(), [])
        self.saved_again(path, "green")
        os.utime(path, (time.time() - 3, time.time() - 3))
        second = self.works.edits.look()
        self.assertEqual(self.works.library.get(second[0])["from"], first[0])
        self.assertEqual(self.works.edits.changes, 2)
        self.assertEqual(self.works.answer_edits_state({"id": self.draft["id"]})[1], {"changes": 2, "newest": second[0]})
        names = [version["made"] for version in self.works.library.versions(self.draft["id"])[1]]
        self.assertEqual(names, ["draft", "fixed", "fixed"])

    def test_a_file_just_saved_is_left_until_it_settles_and_a_gone_file_is_forgotten(self):
        path = self.works.edits.save(self.works.library.open(self.draft["id"]), self.draft["id"], self.draft["id"], "x")
        with open(path, "wb") as handle:
            handle.write(png("blue"))
        self.assertEqual(self.works.edits.look(now=os.stat(path).st_mtime + 0.2), [])
        os.remove(path)
        self.assertEqual(self.works.edits.look(), [])
        self.assertEqual(self.works.edits.watched(), [])

    def test_open_is_for_this_machine_only_and_remembers_the_editor(self):
        body = {"id": self.draft["id"], "editor": "system", CLIENT: "192.168.1.9"}
        self.assertEqual(self.works.answer_edit_open(body)[0], 403)
        self.assertEqual(self.works.answer_editors({CLIENT: "192.168.1.9"})[1]["editors"], [])
        launched = []
        with mock.patch.object(FakeHost, "can_open_folder", lambda own: True), \
                mock.patch.object(edits, "launch", lambda editor, path: launched.append((editor["id"], os.path.basename(path)))):
            status, made = self.works.answer_edit_open(dict(body, **{CLIENT: "127.0.0.1"}))
            self.assertEqual(status, 200)
            self.assertEqual(made["draft"], self.draft["id"])
            self.assertEqual(launched, [("system", made["file"])])
            self.assertEqual(self.works.answer_editors({CLIENT: "127.0.0.1"})[1]["chosen"], "system")
            self.assertEqual(self.works.answer_edit_open({"id": "nope", CLIENT: "127.0.0.1"})[0], 404)
        # Kept across a restart.
        self.assertEqual(edits.Edits(self.works.edits.folder, lambda *given: None).editor, "system")

    def test_a_dropped_file_is_the_newest_version(self):
        status, made = self.works.answer_edit_take(png("blue"), {"id": self.draft["id"]})
        self.assertEqual(status, 200)
        self.assertEqual((made["picture"]["parent"], made["picture"]["params"]["fixed"]), (self.draft["id"], "edit"))
        status, again = self.works.answer_edit_take(png("green"), {"id": made["picture"]["id"]})
        self.assertEqual(again["picture"]["from"], made["picture"]["id"])
        self.assertEqual(self.works.answer_edit_take(b"not a picture", {"id": self.draft["id"]})[0], 400)
        self.assertEqual(self.works.answer_edit_take(png("blue"), {"id": "nope"})[0], 404)

    def test_editors_end_with_the_system_one(self):
        with mock.patch.object(edits, "_app_path", lambda exe: ""), mock.patch.dict(os.environ, {"ProgramFiles": self.root}):
            krita = os.path.join(self.root, "Krita (x64)", "bin")
            os.makedirs(krita)
            open(os.path.join(krita, "krita.exe"), "wb").close()
            found = edits.editors()
        if os.name == "nt":
            self.assertEqual([one["id"] for one in found], ["krita", "system"])
        self.assertEqual(found[-1]["id"], "system")

    @unittest.skipUnless(os.name == "nt", "Steam's folders are looked for on Windows")
    def test_an_editor_bought_on_steam_is_found_in_any_steam_library(self):
        steam = os.path.join(self.root, "Steam")
        other = os.path.join(self.root, "SteamLibrary")
        os.makedirs(os.path.join(steam, "steamapps"))
        krita = os.path.join(other, "steamapps", "common", "Krita", "krita", "bin")
        os.makedirs(krita)
        open(os.path.join(krita, "krita.exe"), "wb").close()
        with open(os.path.join(steam, "steamapps", "libraryfolders.vdf"), "w", encoding="utf-8") as handle:
            handle.write('"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"%s"\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"%s"\n\t}\n}\n'
                         % (steam.replace("\\", "\\\\"), other.replace("\\", "\\\\")))
        with mock.patch.object(edits, "_app_path", lambda exe: ""), \
                mock.patch.dict(os.environ, {"ProgramFiles": os.path.join(self.root, "none"), "ProgramFiles(x86)": self.root,
                                             "ProgramW6432": os.path.join(self.root, "none")}), \
                mock.patch("winreg.OpenKey", side_effect=OSError):
            self.assertEqual(edits._steam_libraries(), [steam, other])
            found = edits.editors()
        self.assertEqual(found[0], {"id": "krita", "name": "Krita", "path": os.path.join(krita, "krita.exe")})


if __name__ == "__main__":
    unittest.main()
