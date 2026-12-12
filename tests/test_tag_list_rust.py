"""The app's server lists the tags offered while the words are typed as the engine did
(app/server/src/tags.rs): GET /tags/list answers as Works.answer_tag_list. Both read one
tagger, found beside the engine's model folders or in the data folder, and the lists of two
copies of one data folder: the same files with every quirk Python's csv module has (quotes,
a byte-order mark, line ends, bytes that are not UTF-8, a field past its limit, odd counts,
names that differ in case only), changed between two askings.
"""
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_host_facts import Engine, Host  # noqa: E402
from test_library_rust import BINARY, REPO, free_port, setUpModule  # noqa: E402,F401

from nyxdiffusion import web  # noqa: E402

KEY = "the-key"

TAGGER = (
    "tag_id,name,category,count\r\n"
    "1,general,9,100\r\n"
    "2,1girl,0,500\r\n"
    "3, red_hair ,0, 40 \r\n"
    "4,hatsune_miku,4,90.7\r\n"
    "\r\n"
    '5,"quoted, name",0,30\r\n'
    '6,"a ""quoted"" tag",0,29\r\n'
    '7,ab"c"d,0,28\r\n'
    '8,"ab"cd,0,27\r\n'
    "9,\u0130stanbul,0,26\r\n"
    "10,\u039f\u0394\u039f\u03a3,0,26\r\n"
    "11,stra\u00dfe,0,26\r\n"
    "12,STRASSE,0,25\r\n"
    "13,tab\tname,0,24\r\n"
    "14,nul\x00byte,0,23\r\n"
    "15,count_inf,0,inf\r\n"
    "16,count_nan,0,nan\r\n"
    "17,count_neg,0,-7.9\r\n"
    "18,count_under,0,1_000\r\n"
    "19,count_arabic,0,\u0663\u0664\r\n"
    "20,short\r\n"
    "21,trailing,0,5,extra,fields\r\n"
    "22,rating_like,9.5,1\r\n"
    "23,lone_cr,0,3\r24,after_cr,0,2\r\n"
    '25,"two\r\nlines",0,1\r\n'
    '26,"lone\rcr inside",0,1\r\n'
).encode("utf-8")

LISTS = {
    "danbooru.csv": b"\xef\xbb\xbfname,category,count,aliases\r\n"
                    + "1girl,0,900,\"solo_female,one_girl\"\r\n"
                      "Red_Hair,0,9000,\"redhead,,red_hairs\"\r\n"
                      "smile,0, 70 , grin \r\n"
                      "bad row,0,many\r\n"
                      "empty count,0,\r\n"
                      ",0,5\r\n"
                      "  ,0,5\r\n"
                      "plus,0,+5\r\n"
                      "dash,0,--3\r\n"
                      "zero,0,-0\r\n"
                      "sup,0,\u00b2\r\n"
                      "circled,0,\u2460\r\n"
                      "half,0,\u00bd\r\n"
                      "alone\r\n"
                      "pair,3\r\n".encode("utf-8")
                    + b"caf\xe9,0,4\r"
                    + b'"open quote,0,1',
    "e621.CSV": "\ufeff\ufeffsecond_mark,0,10\n"
                "RED_HAIR,1,9500,\"ginger,redhead,ginger\"\n"
                "SMILE,0,70,\"smiling\"\n"
                "hatsune_miku,4,50,\"miku\"\n"
                "\u03bf\u03b4\u03bf\u03c2,0,30,road\n".encode("utf-8"),
    "huge.csv": ("fine,0,1\n" + "x" * 131073 + ",0,1\n").encode("utf-8"),
    "notes.txt": b"never,0,99\n",
    "_first.csv": b"underscore,0,8\n",
}


class TagsHost(Host):
    def __init__(self, folders):
        Host.__init__(self)
        self.folders = folders

    def model_folders(self):
        return self.folders


class TagListRustTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-tags-")
        models = os.path.join(self.root, "models")
        for kind in ("checkpoints", "loras"):
            os.makedirs(os.path.join(models, kind))
        self.folders = {"checkpoints": [os.path.join(models, "checkpoints")], "loras": [os.path.join(models, "loras") + os.sep],
                        "embeddings": [os.path.join(models, "missing", "embeddings")]}
        self.taggers = os.path.join(models, "Taggers")
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        for folder in (self.engine_folder, self.server_folder):
            os.makedirs(folder)
        self.works = web.Works(TagsHost(self.folders), self.engine_folder)
        self.engine = Engine(self.works, KEY)
        threading.Thread(target=self.engine.serve_forever, daemon=True).start()
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(self.engine.server_address[1]),
                                         "--data", self.server_folder, "--code", REPO],
                                        env=dict(os.environ, NYXD_WORKER_KEY=KEY), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 20
        while time.time() < end:
            try:
                urllib.request.urlopen("http://127.0.0.1:%d/" % self.port, timeout=1).close()
                return
            except (urllib.error.URLError, OSError):
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def tearDown(self):
        self.process.kill()
        self.process.wait()
        self.engine.shutdown()
        self.engine.server_close()
        self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    # ------------------------------------------------------------ helpers

    def write(self, path, data):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with io.open(path, "wb") as handle:
            handle.write(data)

    def tagger(self, root, name, data=TAGGER, onnx=True):
        if onnx:
            self.write(os.path.join(root, name, "model.onnx"), b"not a model")
        self.write(os.path.join(root, name, "selected_tags.csv"), data)

    def lists(self, files):
        """The same files into both data folders' "tags"."""
        for folder in (self.engine_folder, self.server_folder):
            for name, data in files.items():
                self.write(os.path.join(folder, "tags", name), data)

    def ask(self):
        try:
            with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/tags/list" % self.port, timeout=60) as answer:
                return answer.status, answer.headers, json.loads(answer.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, error.headers, json.loads(error.read().decode("utf-8") or "{}")

    def same(self):
        expected = self.works.answer_tag_list()
        status, headers, answer = self.ask()
        self.assertEqual(status, expected[0])
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(answer["folder"], os.path.join(self.server_folder, "tags"))
        self.assertEqual(expected[1]["folder"], os.path.join(self.engine_folder, "tags"))
        self.assertEqual(list(answer), ["tags", "sources", "folder"])
        self.assertEqual(answer["sources"], expected[1]["sources"])
        self.assertEqual(len(answer["tags"]), len(expected[1]["tags"]))
        for got, want in zip(answer["tags"], expected[1]["tags"]):
            self.assertEqual(got, want)
        return answer

    # ------------------------------------------------------------ the checks

    def test_every_quirk_is_read_as_the_engine_reads_it(self):
        self.tagger(self.taggers, "wd-vit")
        self.lists(LISTS)
        answer = self.same()
        self.assertEqual(answer["sources"], ["selected_tags.csv", "_first.csv", "danbooru.csv", "e621.CSV", "huge.csv"])
        by_name = dict((tag[0], tag) for tag in answer["tags"])
        # Merged across files by name without case: the name first read, the highest count's
        # category, the aliases of each file added (a file's own repeats kept, as Python does).
        self.assertEqual(answer["tags"][0], ["red_hair", 1, 9500, "redhead,red_hairs,ginger,ginger"])
        self.assertEqual(by_name["1girl"], ["1girl", 0, 900, "solo_female,one_girl"])
        self.assertEqual(by_name["smile"], ["smile", 0, 70, "grin,smiling"])
        self.assertEqual(by_name["\u039f\u0394\u039f\u03a3"], ["\u039f\u0394\u039f\u03a3", 0, 30, "road"], "a final sigma lowered")
        self.assertEqual((by_name["stra\u00dfe"][2], by_name["STRASSE"][2]), (26, 25), "\u00df is not ss")
        self.assertEqual([by_name[name][2] for name in ("count_under", "count_arabic", "count_neg", "count_inf", "count_nan", "sup", "circled")],
                         [1000, 34, -7, 0, 0, 0, 0])
        self.assertEqual(by_name["open quote,0,1"][2], 0, "a quote left open runs to the end")
        for name in ("general", "rating_like", "fine"):
            self.assertNotIn(name, by_name, "ratings, and a file with a field past the limit, are left out")
        # The file not .csv, the rows without a count of digits, an empty name: not offered.
        for name in ("never", "bad row", "empty count", "plus", "half", ""):
            self.assertNotIn(name, by_name)
        self.assertIn("lone\ncr inside", by_name, "a lone \\r in quotes becomes \\n")
        for name in ("lone_cr", "after_cr", "caf\ufffd", "\ufeffsecond_mark", "alone", "pair"):
            self.assertIn(name, by_name)

    def test_changed_files_are_read_again_and_a_tagger_can_go(self):
        self.tagger(self.taggers, "wd-vit")
        self.lists({"a.csv": b"blush,0,7\n"})
        self.same()
        time.sleep(0.05)
        self.lists({"a.csv": b"blush,0,70,blushing\n", "b.csv": b"smile,0,9\n"})
        made = [tag for tag in self.same()["tags"] if tag[0] in ("blush", "smile")]
        self.assertEqual(made, [["blush", 0, 70, "blushing"], ["smile", 0, 9, ""]])
        # Its model gone, it is no tagger: the lists alone.
        os.remove(os.path.join(self.taggers, "wd-vit", "model.onnx"))
        self.assertEqual(self.same()["sources"], ["a.csv", "b.csv"])

    def test_the_first_tagger_by_place_then_by_name(self):
        own = os.path.join(self.engine_folder, "taggers")
        self.tagger(own, "own", b"name,category,count\nown_tag,0,1\n")
        self.tagger(os.path.join(self.server_folder, "taggers"), "own", b"name,category,count\nown_tag,0,1\n")
        self.assertEqual(self.same()["tags"], [["own_tag", 0, 1, ""]])
        # Beside the model folders comes first; a folder without its model is passed over.
        self.tagger(self.taggers, "beta", b"name,category,count\nbeta_tag,0,2\n")
        self.tagger(self.taggers, "Alpha", b"name,category,count\nalpha_tag,0,3\n", onnx=False)
        self.assertEqual(self.same()["tags"], [["beta_tag", 0, 2, ""]])
        self.tagger(self.taggers, "ALPHA2", b"name,category,count\nalpha2_tag,0,3\n")
        self.assertEqual(self.same()["tags"], [["alpha2_tag", 0, 3, ""]])
        # Beside a model folder that is not there, by the part of it that is.
        self.tagger(os.path.join(self.root, "models", "missing", "Taggers"), "first", b"name,category,count\nmissing_tag,0,4\n")
        self.assertEqual(self.same()["tags"], [["alpha2_tag", 0, 3, ""]], "the checkpoints' place is looked at first")
        shutil.rmtree(self.taggers)
        self.assertEqual(self.same()["tags"], [["missing_tag", 0, 4, ""]])

    def test_beside_a_linked_model_folder_is_where_it_really_is(self):
        real = os.path.join(self.root, "elsewhere", "loras")
        os.makedirs(real)
        linked = os.path.join(self.root, "models", "linked")
        if os.name == "nt":
            import _winapi
            _winapi.CreateJunction(real, linked)
        else:
            os.symlink(real, linked)
        self.folders["checkpoints"] = [linked]
        self.tagger(os.path.join(self.root, "elsewhere", "Taggers"), "real", b"name,category,count\nreal_tag,0,1\n")
        self.tagger(self.taggers, "beside_link", b"name,category,count\nlink_tag,0,1\n")
        self.assertEqual(self.same()["tags"], [["real_tag", 0, 1, ""]])
        # A path with ".." in it, as written: by where it leads.
        self.folders["checkpoints"] = [os.path.join(self.root, "models", "loras", "..", "nowhere", "x")]
        time.sleep(2.2)   # the server keeps the engine's facts 2 seconds
        self.assertEqual(self.same()["tags"], [["link_tag", 0, 1, ""]])

    def test_a_tagger_list_that_cannot_be_read(self):
        self.tagger(self.taggers, "broken", b"name,category,count\n\xff\xfe,0,1\n")
        self.lists({"a.csv": b"cat_ears,0,12\n"})
        answer = self.same()
        self.assertEqual(answer["tags"], [["cat_ears", 0, 12, ""]])
        self.assertEqual(answer["sources"], ["selected_tags.csv", "a.csv"])
        self.tagger(self.taggers, "broken", "\ufeffname,category,count\nmarked,0,1\n".encode("utf-8"))
        self.assertEqual(self.same()["tags"], [["cat_ears", 0, 12, ""]], "a byte-order mark spoils the name column")
        self.tagger(self.taggers, "broken", b"\nname,category,count\nblank_first,0,1\n")
        self.assertEqual(self.same()["tags"], [["cat_ears", 0, 12, ""]])

    def test_nothing_at_all(self):
        answer = self.same()
        self.assertEqual((answer["tags"], answer["sources"]), ([], []))

    def test_without_an_engine_there_is_no_list(self):
        self.engine.down = True
        port = free_port()
        alone = subprocess.Popen([BINARY, "--port", str(port), "--worker", str(free_port()), "--data", self.server_folder, "--code", REPO],
                                 env=dict(os.environ, NYXD_WORKER_KEY=KEY), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            end = time.time() + 20
            while time.time() < end:
                try:
                    with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/tags/list" % port, timeout=5):
                        self.fail("answered without an engine")
                except urllib.error.HTTPError as error:
                    self.assertIn(error.code, (502, 503))
                    break
                except (urllib.error.URLError, OSError):
                    time.sleep(0.05)
        finally:
            alone.kill()
            alone.wait()

    def test_the_engine_no_longer_answers_it(self):
        asked = set((method, path) for method, path, _kind, _handler in web.routes(self.works, None))
        self.assertNotIn(("GET", "/tags/list"), asked)
        self.assertIn(("POST", "/tags"), asked)


if __name__ == "__main__":
    unittest.main()
