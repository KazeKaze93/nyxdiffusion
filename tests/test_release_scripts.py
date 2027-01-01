"""The scripts a release is made with (app/scripts: versions, latest, verify, released,
packages, smoke, appimage-tools): each passes what is right and stops at what is wrong, in a copy of the files they
read, with no key of the project and nothing from the network."""
import base64
import functools
import glob
import hashlib
import http.server
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
import threading
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODE = shutil.which("node")


def a_bash():
    """On Windows the one of Git: the first on PATH may be WSL's, which has no node."""
    if os.name != "nt":
        return shutil.which("bash")
    git = shutil.which("git") or ""
    places = [os.path.join(os.path.dirname(os.path.dirname(git)), "bin", "bash.exe"), os.path.expandvars("%ProgramFiles%/Git/bin/bash.exe")]
    return next((one for one in places if os.path.isfile(one)), None)


BASH = a_bash()
# The one Tauri keeps, where an installer was made here.
MAKENSIS = shutil.which("makensis") or next(iter(glob.glob(os.path.expandvars("%LOCALAPPDATA%/tauri/NSIS*/Bin/makensis.exe"))), None)
COPIED = ["pyproject.toml", "app/package.json", "app/package-lock.json", "app/appimage-tools.json", "app/src-tauri/tauri.conf.json", "app/src-tauri/Cargo.toml",
          "app/src-tauri/Cargo.lock", "app/server/Cargo.toml", "app/server/Cargo.lock", "app/python/python.lock", "app/python/python-linux.lock"]
PLATFORMS = "windows-x86_64,linux-x86_64,linux-x86_64-deb"
PACKAGES = ["nsis/NyxDiffusion_%s_x64-setup.exe", "appimage/NyxDiffusion_%s_amd64.AppImage", "deb/NyxDiffusion_%s_amd64.deb"]
# minisign's own form, as `tauri signer` writes it: `keys FILE` or `sign KEYS FILE VERSION`.
SIGNER = r"""
const c = require('crypto'), fs = require('fs')
const [, how, keys, file, version] = process.argv
const b64 = (...parts) => Buffer.concat(parts.map((one) => Buffer.from(one))).toString('base64')
if (how === 'keys') {
  const { publicKey, privateKey } = c.generateKeyPairSync('ed25519'), id = c.randomBytes(8)
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(12)
  fs.writeFileSync(keys, JSON.stringify({ id: id.toString('hex'), key: privateKey.export({ format: 'pem', type: 'pkcs8' }) }))
  fs.writeFileSync(keys + '.pub', b64('untrusted comment: minisign public key\n' + b64('Ed', id, raw) + '\n'))
} else {
  const { id, key } = JSON.parse(fs.readFileSync(keys, 'utf8'))
  const signature = c.sign(null, c.createHash('blake2b512').update(fs.readFileSync(file)).digest(), key)
  const comment = 'timestamp:1\tfile:x' + (version ? '\tversion:' + version : '')
  fs.writeFileSync(file + '.sig', b64(`untrusted comment: signature\n${b64('ED', Buffer.from(id, 'hex'), signature)}\ntrusted comment: ${comment}\n${c.sign(null, Buffer.concat([signature, Buffer.from(comment)]), key).toString('base64')}\n`))
}
"""


# What a program that came up answers on its first start: no models yet.
OPTIONS = {"host": "comfy", "samplers": ["euler"], "schedulers": ["normal"], "sampling": [{"name": "cfg_rescale"}], "models": [], "loras": [], "vaes": ["Automatic"],
           "video": {"models": []}, "audio": {"models": []}, "mesh": {"models": []}, "batch": {"can": True}}


# The browsers app/scripts/drawn.mjs looks for.
BROWSER = any(shutil.which(name) for name in ("google-chrome", "chromium", "chromium-browser", "microsoft-edge")) or any(
    os.path.exists(os.path.join(os.environ.get(place, "?"), name)) for place in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA")
    for name in ("Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"))


def served(**how):
    """What a stand-in for the program answers: {page, script, options: (status, kind, text)}."""
    return dict({"page": (200, "text/html", '<script type="module" src="/nyxdiffusion/static/assets/index.js?v=1"></script>'),
                 "script": (200, "text/javascript", "document.documentElement.dataset.drawn = 'yes'; export {}"), "options": (200, "application/json", json.dumps(OPTIONS))}, **how)


@unittest.skipUnless(NODE, "node is not here")
class ReleaseScriptsTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-release-")
        self.addCleanup(shutil.rmtree, self.folder, True)
        for name in COPIED:
            os.makedirs(os.path.dirname(self.at(name)), exist_ok=True)
            shutil.copy(os.path.join(ROOT, name), self.at(name))
        shutil.copytree(os.path.join(ROOT, "app", "scripts"), self.at("app/scripts"))
        with open(self.at("app/src-tauri/tauri.conf.json"), encoding="utf-8") as handle:
            self.version = json.load(handle)["version"]
        self.bundle = self.at("bundle")

    def at(self, name):
        return os.path.join(self.folder, *name.split("/"))

    def write(self, name, text):
        os.makedirs(os.path.dirname(self.at(name)), exist_ok=True)
        with open(self.at(name), "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)

    def change(self, name, before, after):
        with open(self.at(name), encoding="utf-8") as handle:
            text = handle.read()
        self.assertIn(before, text)
        self.write(name, text.replace(before, after, 1))

    def served(self):
        """The address the folder served/ is given out at."""
        class Quiet(http.server.SimpleHTTPRequestHandler):
            def log_message(self, *_):
                pass

        os.makedirs(self.at("served"), exist_ok=True)
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=self.at("served")))
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return "http://127.0.0.1:%d/" % server.server_port

    def program(self, answers):
        """The address of a stand-in for a program, answering what served() says."""
        class Page(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                state, kind, body = answers["options" if "options" in self.path else "script" if "index.js" in self.path else "page"]
                self.send_response(state)
                self.send_header("Content-Type", kind)
                self.end_headers()
                self.wfile.write(body.encode())

            def log_message(self, *_):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return "http://127.0.0.1:%d/" % server.server_port

    def run_node(self, *args):
        done = subprocess.run([NODE, *args], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
        return done.returncode, done.stdout + done.stderr

    def script(self, name, *args):
        return self.run_node(self.at("app/scripts/%s.mjs" % name), *args)

    def passes(self, name, *args):
        code, said = self.script(name, *args)
        self.assertEqual(code, 0, said)
        return said

    def stops(self, why, name, *args):
        code, said = self.script(name, *args)
        self.assertEqual(code, 1, said)
        self.assertIn(why, said)

    def signed(self, *without, keys="keys", version=None):
        """The three packages under bundle/, signed by the key in `keys`."""
        if not os.path.exists(self.at(keys)):
            self.assertEqual(self.run_node("-e", SIGNER, "keys", self.at(keys))[0], 0)
        for one in PACKAGES:
            name = "bundle/" + one % self.version
            self.write(name, "the package " + name)
            if one.split("/")[0] not in without:
                code, said = self.run_node("-e", SIGNER, "sign", self.at(keys), self.at(name), self.version if version is None else version)
                self.assertEqual(code, 0, said)

    # versions.mjs

    def test_the_version_is_one_everywhere(self):
        self.assertEqual(self.passes("versions").strip(), self.version)
        self.assertEqual(self.passes("versions", "v" + self.version).strip(), self.version)

    def test_a_tag_of_another_version_is_refused(self):
        for tag in ("v99.0.0", self.version, "v%s-beta" % self.version):
            self.stops("The tag is " + tag, "versions", tag)

    def test_each_place_left_behind_is_named(self):
        line = 'version = "%s"' % self.version
        for name, before, after in [
            ("app/package.json", '"version": "%s"' % self.version, '"version": "99.0.0"'),
            ("app/package-lock.json", '"version": "%s"' % self.version, '"version": "99.0.0"'),
            ("pyproject.toml", line, 'version = "99.0.0"'),
            ("app/server/Cargo.toml", line, 'version = "99.0.0"'),
            ("app/src-tauri/Cargo.toml", line, 'version = "99.0.0"'),
        ]:
            with self.subTest(name):
                self.change(name, before, after)
                self.stops(name + " says 99.0.0", "versions")
                self.change(name, after, before)
        for name in ("app/server/Cargo.lock", "app/src-tauri/Cargo.lock"):
            with self.subTest(name):
                crate = 'name = "nyxd-server"\n'
                self.change(name, crate + line, crate + 'version = "99.0.0"')
                self.stops(name + ", nyxd-server says 99.0.0", "versions")
                self.change(name, crate + 'version = "99.0.0"', crate + line)

    # latest.mjs

    def latest(self, *more):
        return ("latest", "--bundle", self.bundle, "--out", self.at("latest.json"), *more)

    def test_rel_001_a_platform_that_is_missing_stops_the_release(self):
        """[REL-001] Without the signature of one package latest.json was written without it."""
        for kind, platform in (("nsis", "windows-x86_64"), ("appimage", "linux-x86_64"), ("deb", "linux-x86_64-deb")):
            with self.subTest(kind):
                shutil.rmtree(self.bundle, True)
                self.signed(kind)
                self.stops("for %s:" % platform, *self.latest("--require", PLATFORMS))
                self.assertFalse(os.path.exists(self.at("latest.json")))

    def test_latest_names_every_package_and_the_locks_as_they_are(self):
        self.signed()
        self.write("notes.md", "What is new\n")
        self.passes(*self.latest("--require", PLATFORMS, "--notes", self.at("notes.md")))
        with open(self.at("latest.json"), encoding="utf-8") as handle:
            latest = json.load(handle)
        self.assertEqual((latest["version"], latest["notes"], ",".join(latest["platforms"])), (self.version, "What is new", PLATFORMS))
        self.assertTrue(latest["platforms"]["linux-x86_64-deb"]["url"].endswith("/v%s/NyxDiffusion_%s_amd64.deb" % (self.version, self.version)))
        with open(self.at("app/python/python.lock"), "rb") as handle:
            self.assertEqual(latest["python"]["python.lock"], hashlib.sha256(handle.read()).hexdigest())

    def test_rel_007_the_notes_go_out_in_english_and_the_other_languages_beside_them(self):
        """[REL-007] What is new was English whatever the language. `notes` stays plain English for the programs before."""
        self.signed()
        self.write("notes.md", "# What is new\n\n- Faster\n\n<!-- ru -->\n\n- Быстрее\n\n<!-- zh-CN -->\n\n- 更快\n")
        self.passes("notes", self.at("notes.md"))
        self.passes(*self.latest("--notes", self.at("notes.md")))
        with open(self.at("latest.json"), encoding="utf-8") as handle:
            latest = json.load(handle)
        self.assertEqual(latest["notes"], "# What is new\n\n- Faster")
        self.assertEqual(latest["notes_in"], {"ru": "- Быстрее", "zh-CN": "- 更快"})
        # One language alone, and none at all.
        self.write("notes.md", "Faster\n<!-- ru -->\n\n<!-- zh-CN -->\n更快\n")
        self.passes(*self.latest("--notes", self.at("notes.md")))
        with open(self.at("latest.json"), encoding="utf-8") as handle:
            self.assertEqual(json.load(handle)["notes_in"], {"zh-CN": "更快"})
        self.write("notes.md", "Faster\n")
        self.passes(*self.latest("--notes", self.at("notes.md")))
        with open(self.at("latest.json"), encoding="utf-8") as handle:
            self.assertNotIn("notes_in", json.load(handle))
        for text, why in (("<!-- ru -->\nБыстрее\n", "the English text"), ("Faster\n<!-- russian -->\nБыстрее\n", "names no language"), ("F" * 30001, "more than 30000")):
            self.write("notes.md", text)
            self.stops(why, "notes", self.at("notes.md"))

    def test_rel_002_the_locks_are_the_same_bytes_on_every_system(self):
        """[REL-002] A lock with CRLF from Windows and LF from Linux are two lists to the app."""
        done = subprocess.run(["git", "check-attr", "eol", "--", "app/python/python.lock", "app/python/python-cpu-linux.lock"], cwd=ROOT, capture_output=True, text=True)
        if done.returncode:
            self.skipTest("not a git checkout")
        self.assertEqual([line.split(": ")[-1] for line in done.stdout.splitlines()], ["lf", "lf"])

    # verify.mjs

    def verify(self, *more, keys="keys"):
        return ("verify", self.bundle, "--pubkey", self.at(keys + ".pub"), *more)

    def test_signatures_that_fit(self):
        self.signed()
        self.assertEqual(self.passes(*self.verify()).count("fits, " + self.version), 3)
        self.passes(*self.latest())
        self.assertEqual(self.passes(*self.verify("--latest", self.at("latest.json"), "--version", self.version)).count("fits"), 3)

    def test_rel_003_what_the_installed_app_would_refuse_is_refused(self):
        """[REL-003] `tauri signer sign` signs with any key and says nothing."""
        self.signed()
        self.stops("signed with another key", "verify", self.bundle)  # the project's own key is asked for
        self.assertEqual(self.run_node("-e", SIGNER, "keys", self.at("other"))[0], 0)
        self.stops("signed with another key", *self.verify(keys="other"))
        self.stops("signed for version %s, not 99.0.0" % self.version, *self.verify("--version", "99.0.0"))
        self.signed(version="")
        self.stops("signed for version (none)", *self.verify())
        self.signed()
        package = "bundle/" + PACKAGES[2] % self.version
        self.write(package, "another file")
        self.stops("the signature is not of this file", *self.verify())
        self.write(package + ".sig", "bm90aGluZw==")
        self.stops("its signature cannot be read", *self.verify())
        os.remove(self.at(package + ".sig"))
        self.stops("it has no signature", *self.verify())

    def test_a_changed_comment_or_key_under_the_same_id_is_refused(self):
        self.signed()
        self.passes(*self.verify())
        with open(self.at("bundle/" + PACKAGES[0] % self.version) + ".sig", encoding="utf-8") as handle:
            text = base64.b64decode(handle.read()).decode()
        self.write("bundle/" + PACKAGES[0] % self.version + ".sig", base64.b64encode(text.replace("version:" + self.version, "version:99.0.0").encode()).decode())
        self.stops("the signature's comment was changed", *self.verify("--version", "99.0.0"))

    def test_a_folder_without_packages_is_no_pass(self):
        os.makedirs(self.bundle)
        self.assertEqual(self.run_node("-e", SIGNER, "keys", self.at("keys"))[0], 0)
        self.stops("No package in", *self.verify())

    def test_latest_that_names_a_file_that_is_not_there(self):
        self.signed()
        self.passes(*self.latest())
        os.remove(self.at("bundle/" + PACKAGES[1] % self.version))
        self.stops("the file is not there", *self.verify("--latest", self.at("latest.json")))
        self.stops("latest.json is of " + self.version, *self.verify("--latest", self.at("latest.json"), "--version", "99.0.0"))

    # released.mjs

    def test_a_published_release_is_taken_as_the_app_takes_it(self):
        self.signed()
        address = self.served()
        self.passes("latest", "--bundle", self.bundle, "--out", self.at("served/latest.json"), "--url", address)
        names = [one.split("/")[1] % self.version for one in PACKAGES]
        sums = []
        for one, name in zip(PACKAGES, names):
            shutil.copy(self.at("bundle/" + one % self.version), self.at("served/" + name))
            with open(self.at("served/" + name), "rb") as handle:
                sums.append("%s  %s\n" % (hashlib.sha256(handle.read()).hexdigest(), name))
        got = ("released", address + "latest.json", self.at("got"))
        self.stops("SHA256SUMS answered 404", *got)
        self.write("served/SHA256SUMS", "".join(sums))
        self.assertEqual(self.passes(*got).count("as in SHA256SUMS"), 3)
        self.passes("verify", self.at("got"), "--latest", self.at("got/latest.json"), "--pubkey", self.at("keys.pub"))
        self.write("served/" + names[0], "another file")
        self.stops(names[0] + ": not what SHA256SUMS says", *got)
        self.stops("the signature is not of this file", "verify", self.at("got"), "--latest", self.at("got/latest.json"), "--pubkey", self.at("keys.pub"))
        os.remove(self.at("served/" + names[2]))
        self.stops(names[2] + " answered 404", *got)

    # gather.sh

    @unittest.skipUnless(BASH, "bash is not here")
    def test_a_release_has_the_packages_and_the_two_archives_of_the_server(self):
        self.signed()
        archives = ["NyxDiffusion_%s_server_%s" % (self.version, one) for one in ("windows-x64.zip", "linux-x64.tar.gz")]
        self.write("notes.md", "What is new")

        def gather():
            done = subprocess.run([BASH, "scripts/gather.sh", "../bundle", "../release", PLATFORMS, "../notes.md"], cwd=self.at("app"),
                                  capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
            return done.returncode, done.stdout + done.stderr

        self.write("bundle/server/" + archives[0], "for Windows")
        code, said = gather()
        self.assertNotEqual(code, 0, said)
        self.assertIn("linux-x64.tar.gz", said)
        self.write("bundle/server/" + archives[1], "for Linux")
        code, said = gather()
        self.assertEqual(code, 0, said)
        with open(self.at("release/SHA256SUMS"), encoding="utf-8") as handle:
            sums = {line.split()[1].lstrip("*"): line.split()[0] for line in handle}
        self.assertEqual(sorted(sums), sorted([one.split("/")[1] % self.version for one in PACKAGES] + archives + ["latest.json"]))
        self.assertEqual(sums[archives[1]], hashlib.sha256(b"for Linux").hexdigest())

    # smoke-server.mjs

    @unittest.skipUnless(BROWSER, "no browser is here")
    def test_the_server_that_comes_up_and_one_that_does_not(self):
        launcher = '''
            import http.server, sys
            port = int(sys.argv[sys.argv.index("--port") + 1])
            class Page(http.server.BaseHTTPRequestHandler):
                def do_GET(self):
                    what = "options" if "options" in self.path else "script" if "index.js" in self.path else "page"
                    state, kind, body = SERVED[what]
                    self.send_response(state)
                    self.send_header("Content-Type", kind)
                    self.end_headers()
                    self.wfile.write(body.encode())
                def log_message(self, *_): pass
            server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Page)
            print("NyxDiffusion is ready: http://127.0.0.1:%%d/" %% port, flush=True)
            server.serve_forever()
        '''
        self.addCleanup(os.environ.pop, "SMOKE_DRAWN", None)
        start = ("smoke-server", "archive.zip", sys.executable, self.at("launcher.py"))
        self.write("launcher.py", "SERVED = %r\n" % served() + textwrap.dedent(launcher.replace("%%", "%")))
        self.assertIn("the page came up and all of it ended", self.passes(*start))
        for said, how in (("no page at", {"script": (404, "text/plain", "")}), ("options is no record", {"options": (200, "application/json", "null")}),
                          # [REL-006] Whole files, and a page that stays empty, or falls after its first look.
                          ("the page has not drawn itself\nError: no such station", {"script": (200, "text/javascript", "throw new Error('no such station')")}),
                          ("went blank", {"script": (200, "text/javascript", "const own = document.documentElement.dataset; own.drawn = 'yes'; setTimeout(() => delete own.drawn, 1500)")})):
            self.write("launcher.py", "SERVED = %r\n" % served(**how) + textwrap.dedent(launcher.replace("%%", "%")))
            # Only the page that never draws is waited for to the end: the others have the script's own minute.
            os.environ.pop("SMOKE_DRAWN", None)
            if "not drawn" in said:
                os.environ["SMOKE_DRAWN"] = "15"
            self.stops(said, *start)
        os.environ["BROWSER"] = self.at("no-such-browser")
        self.addCleanup(os.environ.pop, "BROWSER")
        self.stops("the browser could not be started", *start)
        self.write("launcher.py", "import sys; sys.exit('no torch')")
        self.stops("launch.py ended by itself (1)", *start)

    # packages.mjs

    def deb(self, megabytes=61, version=None, without=""):
        name = self.at("bundle/" + PACKAGES[2] % (version or self.version))
        os.makedirs(os.path.dirname(name), exist_ok=True)
        with open(name, "wb") as handle:
            handle.truncate(megabytes * 1024 * 1024)
        inside = ["usr/bin/nyxdiffusion"] + ["usr/lib/NyxDiffusion/code/" + one for one in (
            "nyxdiffusion/engine.py", "ui/dist/index.html", "ui/dist/assets/index.js", "ui/dist/assets/index.css", "core/nodes.py", "LICENSE", "SOURCES.md", "uv/uv", "ffmpeg/bin/ffmpeg", "python-linux.lock", "python-cpu-linux.lock")]
        self.write("listing.txt", "".join("-rw-r--r-- 0/0 12 2026-12-28 01:00 %s%s\n" % ("./" if number % 2 else "", one) for number, one in enumerate(inside) if not without or not one.endswith(without)))
        return ("packages", "deb", "--bundle", self.bundle, "--listing", self.at("listing.txt"))

    def test_a_whole_package_passes(self):
        self.assertIn("whole", self.passes(*self.deb()))

    def test_a_package_that_lacks_something_is_refused(self):
        for lost in ("core/nodes.py", "uv/uv", "assets/index.js", "python-cpu-linux.lock"):
            with self.subTest(lost):
                self.stops(lost, *self.deb(without=lost))

    def test_rel_004_a_package_carries_what_the_tag_says_is_new(self):
        """[REL-004] The app shows what is new without a net: the program in each package holds the tag's text."""
        text = "# What is new in %s\n\n- **Hires fix**, \u00d72" % self.version
        more = ("--notes", self.at("notes.md"), "--carried", self.at("program"))
        self.write("notes.md", text + "\n")
        self.write("program", "\x7fELF\0" + text + "\0more")
        self.passes(*self.deb(), *more)
        for inside in ("\x7fELF\0more", text.replace("2", "3"), text[:-1]):
            self.write("program", inside)
            self.stops("does not hold the text of notes.md", *self.deb(), *more)
        self.passes(*self.deb())  # a build from the repository has none
        self.write("notes.md", "\n")
        self.stops("does not hold the text of notes.md", *self.deb(), *more)

    @unittest.skipUnless(MAKENSIS and shutil.which("7z"), "needs NSIS and 7z")
    def test_rel_012_the_program_of_an_installer_is_found_wherever_the_listing_puts_it(self):
        """[REL-012] 7z reads an installer's script without its branches: after a SetOutPath of a way out it puts every
        file under $TEMP, and a whole installer was refused."""
        self.write("notes.md", "# What is new\n")
        self.write("in/nyxdiffusion.exe", "MZ\0# What is new\0")
        files = ["nyxdiffusion/engine.py", "ui/dist/index.html", "ui/dist/assets/index.js", "ui/dist/assets/index.css", "core/nodes.py", "LICENSE",
                 "SOURCES.md", "uv/uv.exe", "ffmpeg/bin/ffmpeg.exe", "python.lock", "python-cpu.lock"]
        for one in files:
            self.write("in/" + one, "x")
        with open(self.at("in/LICENSE"), "wb") as handle:
            handle.truncate(61 * 1024 * 1024)
        name = self.at("bundle/" + PACKAGES[0] % self.version)
        os.makedirs(os.path.dirname(name), exist_ok=True)
        for way_out in ("", 'StrCmp $0 "full" 0 room\n  SetOutPath "$TEMP"\n  Quit\n  room:\n'):
            self.write("made.nsi", "Unicode true\nSetCompress off\nName x\nOutFile \"%s\"\nSection\n  SetOutPath $INSTDIR\n  %s\n%sSectionEnd\n" % (
                name, way_out, "".join('  File "/oname=%s" "%s"\n' % (one.replace("/", "\\"), self.at("in/" + one)) for one in ["nyxdiffusion.exe"] + files)))
            subprocess.run([MAKENSIS, "-V1", self.at("made.nsi")], check=True, timeout=120)
            with self.subTest(way_out=bool(way_out)):
                self.assertIn("whole", self.passes("packages", "nsis", "--bundle", self.bundle, "--notes", self.at("notes.md")))

    def test_a_package_missing_doubled_or_of_another_version_or_size(self):
        self.stops("found nothing", "packages", "deb", "--bundle", self.bundle)
        self.stops("0.0 MB", *self.deb(megabytes=0))
        self.stops("301.0 MB", *self.deb(megabytes=301))
        self.deb()
        self.stops("is wanted, found", *self.deb(version="99.0.0"))
        self.stops("not a kind", "packages", "rpm")
        self.stops("Which packages?", "packages")

    # appimage-tools.mjs

    def test_the_appimage_tools_are_checked(self):
        self.write("served/tool", "a tool")
        address = self.served()
        with open(self.at("app/appimage-tools.json"), encoding="utf-8") as handle:
            pins = json.load(handle)
        right = hashlib.sha256(b"a tool").hexdigest()
        pins["files"] = {"some/Tool.AppImage": {"url": address + "tool", "sha256": right}}
        self.write("app/appimage-tools.json", json.dumps(pins))
        self.passes("appimage-tools", self.at("cache"))
        self.write("cache/some/Tool.AppImage", "a tool of somebody else")  # one in the cache is checked too
        self.passes("appimage-tools", self.at("cache"))
        with open(self.at("cache/some/Tool.AppImage"), "rb") as handle:
            self.assertEqual(handle.read(), b"a tool")
        self.write("served/tool", "a newer tool")
        self.passes("appimage-tools", self.at("cache"))
        self.stops("app/appimage-tools.json says " + right, "appimage-tools", self.at("empty"))
        self.assertFalse(os.path.exists(self.at("empty/some/Tool.AppImage")))
        self.change("app/appimage-tools.json", '"tauri": "', '"tauri": "0.')
        self.stops("are those of Tauri 0.", "appimage-tools", self.at("cache"))

    # smoke.mjs

    def app(self, body, **how):
        """A stand-in for the app: `body` runs with `log(text)`, `serve()`, `root` and `settings`; it serves what served(`how`) says."""
        self.write("app.py", "SERVED = %r\n" % served(**how) + textwrap.dedent("""
            import http.server, os, subprocess, sys, threading, time, tomllib
            root = os.environ["NYXDIFFUSION_ROOT"]
            with open(os.path.join(root, "settings.toml"), "rb") as handle:
                settings = tomllib.load(handle)
            os.makedirs(os.path.join(root, "Logs"))
            def log(text):
                with open(os.path.join(root, "Logs", "shell.log"), "a") as handle:
                    handle.write("12:00:00 " + text + "\\n")
            def serve():
                class Page(http.server.BaseHTTPRequestHandler):
                    def do_GET(self):
                        state, kind, body = SERVED["options" if "options" in self.path else "script" if "index.js" in self.path else "page"]
                        self.send_response(state)
                        self.send_header("Content-Type", kind)
                        self.end_headers()
                        self.wfile.write(body.encode())
                    def log_message(self, *_): pass
                server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
                threading.Thread(target=server.serve_forever, daemon=True).start()
                return server.server_port
        """) + textwrap.dedent(body))
        return sys.executable, self.at("app.py")

    def test_an_app_that_comes_up(self):
        said = self.passes("smoke", *self.app("""
            assert os.path.isdir(settings["models"]["root"]) and settings["models"]["layout"] == "comfyui" and settings["engine"]["port"] != 8190
            port = serve()
            log("engine ready on port %d, the page at http://127.0.0.1:%d/" % (port, port))
            time.sleep(1)
            log("page: drawn")
            time.sleep(60)
        """))
        self.assertIn("the app came up and ended whole", said)

    def test_rel_006_an_app_whose_page_stays_empty_does_not_pass(self):
        """[REL-006] The files were whole and the engine answered, and nobody looked whether the window shows anything."""
        def shows(after):
            return self.app("""
                port = serve()
                log("engine ready on port %d, the page at http://127.0.0.1:%d/" % (port, port))
            """ + after + """
                time.sleep(60)
            """)

        self.stops("the page has not drawn itself in the window", "smoke", "--drawn", "2", *shows(""))
        self.stops("the page has not drawn itself in the window", "smoke", "--drawn", "3", *shows("""
                log("page: drawn")
                log("page: blank")
        """))
        self.stops("the app ended by itself (4)", "smoke", *shows("""
                time.sleep(1); os._exit(4)
        """))
        look = '"%s" -c "import time; time.sleep(3)"' % sys.executable
        self.stops("drew itself and went blank", "smoke", "--look", look, *shows("""
                log("page: drawn")
                time.sleep(8)
                log("page: blank")
        """))

    def test_rel_008_nothing_is_signed_without_the_tests_on_linux_and_the_update(self):
        """[REL-008] A release went out while nobody had to look at the tests on Linux, nor at an update over the version before."""
        def text(name):
            with open(os.path.join(ROOT, ".github", "workflows", name), encoding="utf-8") as file:
                return file.read()

        jobs = dict(re.findall(r"^  ([\w-]+):\n((?:    .*\n|\n)+)", text("release.yml").split("\njobs:\n")[1], re.M))
        self.assertIn("uses: ./.github/workflows/linux-check.yml", jobs["linux-check"])
        self.assertIn("app/scripts/over.mjs", jobs["smoke-update"])
        needs = dict((name, set(re.findall(r"[\w-]+", (re.findall(r"^    needs: (.+)$", body, re.M) or [""])[0]))) for name, body in jobs.items())
        # All but what only a rehearsal does, and what comes after.
        self.assertEqual(needs["sign"], set(jobs) - {"sign", "draft", "sign-test"})
        self.assertIn("sign", needs["draft"])
        for name in needs["sign"] | {"sign"}:
            self.assertNotIn("continue-on-error", jobs[name])
            self.assertNotIn("always()", jobs[name])
            self.assertEqual(bool(re.search(r"(?m)^    if: ", jobs[name])), name == "sign", name)
        # Each of its tests, whatever the branch is called.
        linux = text("linux-check.yml")
        self.assertIn("  workflow_call:\n", linux)
        checks = dict(re.findall(r"^  ([\w-]+):\n((?:    .*\n|\n)+)", linux.split("\njobs:\n")[1] + "\n", re.M))
        self.assertEqual(set(checks), {"rust", "python", "page"})
        for name, body in checks.items():
            self.assertNotRegex(body, r"(?m)^    if: ", name)
            self.assertNotIn("continue-on-error", body)

    def test_an_app_that_does_not(self):
        self.stops("the app ended by itself (3)", "smoke", *self.app("log('oh no'); sys.exit(3)"))
        self.stops("no engine after", "smoke", "--minutes", "0.03", *self.app("time.sleep(60)"))
        self.stops("could not be started", "smoke", self.at("nothing-here"))

    def test_rel_005_an_app_whose_page_cannot_start_does_not_pass(self):
        """[REL-005] null, an empty record and an error page in the script's place passed for a whole program."""
        def options(value):
            return {"options": (200, "application/json", value if isinstance(value, str) else json.dumps(value))}

        def script(kind, text):
            return {"script": (200, kind, text)}

        cases = []
        for said, how in (
                ("no page at", {"script": (404, "text/plain", "")}), ("no page at", {"page": (500, "text/html", "")}),
                ("served as text/html", script("text/html", "<html>")), ("is no script", script("text/javascript", "<html>not found</html>")),
                ("is no script", script("text/javascript", "")), ("is no script", script("text/javascript", "import {a} from './a.js'; const b = ")),
                ("options answered 500", {"options": (500, "application/json", "{}")}), ("is no record", options(None)), ("is no record", options([])),
                ("is no record", options("not JSON")), ("wrong in: host, samplers", options({})),
                ("wrong in: samplers", options(dict(OPTIONS, samplers=[]))), ("wrong in: models", options(dict(OPTIONS, models=None))),
                ("wrong in: video", options(dict(OPTIONS, video=None)))):
            cases.append((said, self.program(served(**how))))
        self.write("ask.mjs", "import { notServed } from './app/scripts/served.mjs'\nconst [folder, ...pages] = process.argv.slice(2)\n"
                              "for (const page of pages) console.log(JSON.stringify(await notServed(page, folder)))\n")
        code, printed = self.run_node(self.at("ask.mjs"), self.folder, self.program(served()), *[page for _, page in cases])
        self.assertEqual(code, 0, printed)
        whole, *found = [json.loads(line) for line in printed.splitlines()]
        self.assertEqual((whole, len(found)), ("", len(cases)))
        for (said, _), one in zip(cases, found):
            self.assertIn(said, one)
        # And smoke.mjs stops at it.
        self.stops("is no record", "smoke", *self.app("""
            port = serve()
            log("engine ready on port %d, the page at http://127.0.0.1:%d/" % (port, port))
            time.sleep(60)
        """, **options(None)))

    def test_an_engine_left_behind_is_found(self):
        self.stops("the engine was still there", "smoke", *self.app("""
            engine = "import socket, time; s = socket.create_server(('127.0.0.1', 0)); print(s.getsockname()[1], flush=True); time.sleep(40)"
            how = {"start_new_session": True} if os.name != "nt" else {}
            left = subprocess.Popen([sys.executable, "-c", engine], stdout=subprocess.PIPE, text=True, **how)
            log("engine ready on port %d, the page at http://127.0.0.1:%d/" % (int(left.stdout.readline()), serve()))
            log("page: drawn")
            time.sleep(60)
        """))


if __name__ == "__main__":
    unittest.main()
