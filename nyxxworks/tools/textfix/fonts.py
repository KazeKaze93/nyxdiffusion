"""Fonts to write with: the extension's fonts/ folder, the bundled fonts, then a few
system fonts."""
import os
from typing import Dict

from PIL import ImageFont

FONTS_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "fonts")
BUNDLED_DIR = os.path.join(FONTS_DIR, "bundled")
EXTENSIONS = (".ttf", ".otf", ".ttc")

# Display name -> file name in a system font folder. Plain, heavy faces: what is printed
# on clothes, signs and equipment.
SYSTEM_FONTS = [
    ("Arial Bold", "arialbd.ttf"),
    ("Impact", "impact.ttf"),
    ("Arial Black", "ariblk.ttf"),
    ("Bahnschrift", "bahnschrift.ttf"),
    ("Segoe UI Bold", "segoeuib.ttf"),
    ("Verdana Bold", "verdanab.ttf"),
    ("Consolas Bold", "consolab.ttf"),
    ("Courier New Bold", "courbd.ttf"),
    ("Times New Roman Bold", "timesbd.ttf"),
    ("Stencil", "STENCIL.TTF"),
    ("Comic Sans MS Bold", "comicbd.ttf"),
    ("Ink Free", "Inkfree.ttf"),
    ("Segoe Print Bold", "segoeprb.ttf"),
    ("Segoe Script Bold", "segoescb.ttf"),
    ("DejaVu Sans Bold", "DejaVuSans-Bold.ttf"),
    ("Liberation Sans Bold", "LiberationSans-Bold.ttf"),
    ("Helvetica", "Helvetica.ttc"),
]


def _system_dirs():
    dirs = []
    windir = os.environ.get("WINDIR")
    if windir:
        dirs.append(os.path.join(windir, "Fonts"))
    dirs.extend(["/usr/share/fonts", "/usr/local/share/fonts", "/Library/Fonts", "/System/Library/Fonts",
                 os.path.expanduser("~/.fonts"), os.path.expanduser("~/Library/Fonts")])
    return [d for d in dirs if os.path.isdir(d)]


def _display_name(path):
    try:
        family, style = ImageFont.truetype(path, 12).getname()
    except (OSError, IOError):
        return None
    if not family:
        return os.path.splitext(os.path.basename(path))[0]
    return family if not style or style.lower() == "regular" else "%s %s" % (family, style)


def list_fonts():
    # type: () -> Dict[str, str]
    """Display name -> path."""
    fonts = {}
    for directory in (FONTS_DIR, BUNDLED_DIR):  # the user's own fonts come first
        if not os.path.isdir(directory):
            continue
        for name in sorted(os.listdir(directory)):
            if name.lower().endswith(EXTENSIONS):
                path = os.path.join(directory, name)
                display = _display_name(path)
                if display and display not in fonts:
                    fonts[display] = path
    wanted = dict((filename.lower(), display) for display, filename in SYSTEM_FONTS)
    found = {}
    for directory in _system_dirs():
        for root, _dirs, files in os.walk(directory):
            for name in files:
                display = wanted.get(name.lower())
                if display and display not in found:
                    found[display] = os.path.join(root, name)
    for display, _filename in SYSTEM_FONTS:  # keep the order of the list above
        if display in found and display not in fonts:
            fonts[display] = found[display]
    return fonts
