"""What the page asks of the desktop window, against what the window lets it (app/src-tauri/engine-page.json).
The page is a remote origin to Tauri: what is not allowed there does nothing, and says nothing."""
import json
import os
import re
import unittest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def page_sources():
    for folder, _, names in os.walk(os.path.join(HERE, "ui", "src")):
        for name in names:
            if name.endswith((".ts", ".tsx")):
                with open(os.path.join(folder, name), encoding="utf-8") as source:
                    yield name, source.read()


class PagePermissions(unittest.TestCase):
    def setUp(self):
        with open(os.path.join(HERE, "app", "src-tauri", "engine-page.json"), encoding="utf-8") as source:
            given = json.load(source)["permissions"]
        self.names = {one if isinstance(one, str) else one["identifier"] for one in given}
        self.scopes = {one["identifier"]: one for one in given if isinstance(one, dict)}

    def test_only_the_port_of_the_page(self):
        """[SAFE-038] The rights are said for the page's own port as the app starts, none for every port are built in."""
        shell = os.path.join(HERE, "app", "src-tauri")
        with open(os.path.join(shell, "engine-page.json"), encoding="utf-8") as source:
            self.assertEqual(json.load(source)["remote"], {"urls": ["http://127.0.0.1:PORT"]})
        for name in os.listdir(os.path.join(shell, "capabilities")):
            with open(os.path.join(shell, "capabilities", name), encoding="utf-8") as source:
                self.assertNotIn("remote", json.load(source), name)

    def test_links_to_the_web_open(self):
        """[SHELL-001] The opener plugin takes every click on a link with target=_blank; without this
        permission each of them did nothing."""
        links = [name for name, text in page_sources() if 'target="_blank"' in text]
        self.assertGreater(len(links), 5)
        self.assertIn("opener:allow-open-url", self.names)
        allowed = [one["url"] for one in self.scopes["opener:allow-open-url"]["allow"]]
        self.assertEqual(sorted(allowed), ["http://*", "https://*"], "the web only: no file, no program")

    def test_every_command_of_the_page_is_allowed(self):
        """[SHELL-001] A command of the app that the page names is one its window may call."""
        with open(os.path.join(HERE, "app", "src-tauri", "build.rs"), encoding="utf-8") as source:
            commands = set(re.findall(r'"([a-z]+(?:_[a-z]+)+)"', source.read()))
        asked = set()
        for _, text in page_sources():
            asked |= {one for one in re.findall(r"'([a-z]+(?:_[a-z]+)+)'", text) if one in commands}
        self.assertGreater(len(asked), 10)
        self.assertEqual([one for one in sorted(asked) if "allow-" + one.replace("_", "-") not in self.names], [])


if __name__ == "__main__":
    unittest.main()
