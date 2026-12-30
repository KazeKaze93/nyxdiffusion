"""How data.zip here was made: by the program 0.1.1 itself, its server and its engine with the drawing test host.

    git worktree add --detach D:/v011 v0.1.1        # and `cargo build --bin nyxd-serve` in its app/server
    python tests/from_0_1_1/make.py D:/v011 SERVER

SERVER: that nyxd-serve. data.zip holds the data folder as 0.1.1 left it, and answers.json, what 0.1.1 itself said of it:
tests/test_from_0_1_1.py holds the program of today to that. Not made anew without a reason: 0.1.1 is what it is."""
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

ASKED = ["/library", "/library/search", "/videos", "/sounds", "/recipes", "/page-settings", "/cards/presets", "/letter/page/saved", "/setup", "/setups", "/stats"]


def main(repo, server):
    from PIL import Image

    root = tempfile.mkdtemp(prefix="nyxdiffusion-011-")
    data, styles, models = (os.path.join(root, name) for name in ("data", "styles", "models"))
    for folder in (data, styles, models):
        os.makedirs(folder)
    with io.open(os.path.join(styles, "styles_places.csv"), "w", encoding="utf-8-sig", newline="") as handle:
        handle.write('"name","prompt","negative_prompt","description","category"\r\n"PLACE_Cave","cave, stalactites","outdoors","","PLACE"\r\n"PLACE_Meadow","meadow, flowers","","","PLACE"\r\n')
    ports = []
    for _ in range(2):
        with socket.create_server(("127.0.0.1", 0)) as held:
            ports.append(held.getsockname()[1])
    port, worker = ports
    env = dict(os.environ, NYXD_BIN=os.path.join(root, "bin"), NYXD_WORKER_KEY="k" * 64, NYXD_SERVER="http://127.0.0.1:%d" % port)
    # The server first: when it is not there, no engine is left running.
    programs = [subprocess.Popen([server, "--port", str(port), "--worker", str(worker), "--data", data, "--code", repo, "--styles", styles], env=env),
                subprocess.Popen([sys.executable, "-B", "-m", "nyxdiffusion", str(worker), data, styles, models], cwd=repo, env=env)]

    def ask(path, body=None, raw=None):
        given = raw if raw is not None else None if body is None else json.dumps(body).encode()
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (port, path), data=given)
        request.add_header("Content-Type", "application/octet-stream" if raw is not None else "application/json")
        request.add_header("Origin", "http://127.0.0.1:%d" % port)
        try:
            with urllib.request.urlopen(request, timeout=60) as answer:
                return json.loads(answer.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            raise SystemExit("%s: %d %s" % (path, error.code, error.read().decode("utf-8", "replace")))

    def settled():
        while any(job["state"] in ("waiting", "running") for job in ask("/jobs")["jobs"]):
            time.sleep(0.1)

    try:
        for _ in range(600):
            try:
                options = ask("/options")
                break
            except OSError:
                time.sleep(0.1)

        def batch(prompt, count=1, **more):
            ask("/sheet", {"request": dict(options["settings"], prompt=prompt, count=count, width=256, height=256, cards=[], refs=[], controls=[], regions=None, **more)})
            settled()
            return [one["id"] for one in ask("/library")["sheets"][0]["pictures"]]

        def picture(colour):
            held = io.BytesIO()
            Image.new("RGB", (96, 80), colour).save(held, "PNG")
            return held.getvalue()

        first = batch("a tower by the sea", 3, negative="fog", seed=2 ** 64 - 1, steps=17, cfg=6.5)
        second = batch("a mill, \u0442\u0438\u0445\u0430\u044f \u0440\u0435\u043a\u0430, \u98ce\u8f66", 2, seed=71)
        ask("/mark", {"id": first[1], "picked": True})
        ask("/mark", {"id": first[2], "rejected": True})
        ask("/mark", {"id": second[0], "picked": True})
        ask("/finish", {"ids": [first[1]], "how": {"scale": 1.5, "enlarge_only": True, "detail": False}})
        settled()
        ask("/video", {"prompt": "waves on stones", "model": "fake-video.safetensors", "count": 1, "seed": 5, "seconds": 1, "width": 256, "height": 256})
        ask("/audio", {"prompt": "rain on a roof", "model": "fake-sounds.safetensors", "count": 1, "seed": 6, "seconds": 1})
        settled()
        ask("/import?name=" + urllib.parse.quote("from outside.png"), raw=picture("teal"))
        ask("/recipes/from", {"id": first[1], "note": "how the tower was made"})
        ask("/recipes/save", {"name": "\u041c\u0435\u043b\u044c\u043d\u0438\u0446\u0430", "note": "a way of working", "request": dict(options["settings"], prompt="a mill", negative="blurry, text", steps=21, cfg=4.5, seed=71, count=2)})
        ask("/cards/presets/save", {"name": "Places", "note": "both", "replace": True, "cards": [{"source": "styles_places.csv", "name": "PLACE_Cave", "weight": 1.2}, {"source": "styles_places.csv", "name": "PLACE_Meadow", "weight": 1}]})
        ask("/cards/favourite", {"source": "styles_places.csv", "name": "PLACE_Meadow", "favourite": True})
        ask("/finish/settings", {"how": dict(options["finish"], scale=1.75)})
        ask("/page-settings", {"rev": 1, "changes": {"nyxdiffusion.theme": "dark", "nyxdiffusion.draft": json.dumps({"prompt": "not made yet"})}})
        # A comic of two pages, a panel of each a picture of its own.
        for colour in ("red", "blue"):
            art = ask("/letter/session?name=art", raw=picture(colour))["session"]
            doc = {"size": [300, 400], "layout": {"panel": "1"}, "panels": {"1": {"session": art}}}
            made = ask("/letter/page/compose", {"page": doc})["session"]
            ask("/letter/page/export", {"session": made, "number": 1, "fresh": True, "project": "\u041a\u043d\u0438\u0433\u0430", "doc": doc, "lettering": {"pins": {}, "regions": []}})
        # More batches than are kept: the drafts of the oldest nobody picked are thrown away.
        for number in range(12):
            batch("a stone %d" % number, seed=100 + number)
        answers = dict((path, ask(path, {"limit": 200} if path == "/library/search" else None)) for path in ASKED)
        answers["/letter/page/load"] = [ask("/letter/page/load", {"project": "\u041a\u043d\u0438\u0433\u0430", "number": number}) for number in (1, 2)]
    finally:
        for program in programs:
            program.kill()
            program.wait()
    place = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data.zip")
    with zipfile.ZipFile(place, "w", zipfile.ZIP_DEFLATED) as kept:
        kept.writestr("answers.json", json.dumps(answers, ensure_ascii=False, indent=1).replace(json.dumps(root)[1:-1], "ROOT"))
        for folder, _folders, names in os.walk(root):
            for name in names:
                full = os.path.join(folder, name)
                inside = os.path.relpath(full, root).replace(os.sep, "/")
                if inside.startswith(("data/", "styles/")) and not inside.startswith(("data/tmp/", "data/backups/")) and not name.endswith((".lock", ".db-shm")):
                    kept.write(full, inside)
    shutil.rmtree(root, ignore_errors=True)
    print(place, os.path.getsize(place))


if __name__ == "__main__":
    main(*sys.argv[1:])
