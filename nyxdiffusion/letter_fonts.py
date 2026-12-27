"""Letters a font of the Letter station has none for, each drawn in a font of this computer that
has it, and those no font has left out and told: never an empty box.

The copy of sd-comic-lettering is not edited (SOURCES.md). Its own way stays where it is
enough: a font without Cyrillic gives way to the default one for the whole text. The default one
has Latin and Cyrillic alone, so for the rest its fonts are opened as `Mended` here, which draws
letter by letter: the words stay in the font that was chosen, only what it lacks is lent."""

import os
import threading
import unicodedata
from functools import lru_cache
from typing import Dict, List, Optional, Tuple

from PIL import Image, ImageChops, ImageFont

from .tools.lettering import core, fonts, page, render

# Fonts of the system with many scripts, bold before regular as comics are lettered: Windows by
# file name in its folder, Linux below /usr/share/fonts, macOS by the whole path. The app's
# server lists the same (app/server/src/fonts.rs).
MANY_LETTERS = [
    ("Microsoft YaHei Bold", "msyhbd.ttc"),
    ("Microsoft YaHei", "msyh.ttc"),
    ("Yu Gothic Bold", "YuGothB.ttc"),
    ("Malgun Gothic Bold", "malgunbd.ttf"),
    ("Segoe UI Symbol", "seguisym.ttf"),
    ("Noto Sans CJK Bold", "opentype/noto/NotoSansCJK-Bold.ttc"),
    ("Noto Sans CJK Bold", "noto-cjk/NotoSansCJK-Bold.ttc"),
    ("Noto Sans CJK Bold", "google-noto-sans-cjk-fonts/NotoSansCJK-Bold.ttc"),
    ("WenQuanYi Zen Hei", "truetype/wqy/wqy-zenhei.ttc"),
    ("PingFang", "/System/Library/Fonts/PingFang.ttc"),
    ("Hiragino Sans GB", "/System/Library/Fonts/Hiragino Sans GB.ttc"),
    ("Arial Unicode MS", "Arial Unicode.ttf"),
]
LENT = "The font \"%s\" has no letters for %s: they are drawn in \"%s\"."
LEFT_OUT = "No font on this computer has letters for %s: they are left out of the picture."

_lacks = fonts.missing_glyphs
_opened = fonts.load_font
_told = threading.local()


@lru_cache(maxsize=4096)
def _stand_in(char, names):
    # type: (str, Tuple[str, ...]) -> Optional[str]
    """The font a letter is lent from: the default one, those with many scripts, then any."""
    first = [fonts.DEFAULT_FONT] + [name for name, _ in MANY_LETTERS]
    order = [name for name in dict.fromkeys(first) if name in names] + [name for name in names if name not in first]
    return next((name for name in order if not _lacks(name, char)), None)


def stand_in(char):
    # type: (str) -> Optional[str]
    return _stand_in(char, tuple(fonts.list_fonts()))


def nowhere(text):
    # type: (str) -> str
    """The letters of a text that no font of this computer has, each once."""
    return "".join(c for c in dict.fromkeys(text) if c not in render.SYMBOLS
                   and unicodedata.category(c) not in fonts.INVISIBLE + ("Mn", "Me") and stand_in(c) is None)


def left_out(lettering):
    # type: (dict) -> str
    """The letters of a page's lettering, as it is saved, that no font here has: its picture is without them."""
    hidden = [key for key, flags in (lettering.get("flags") or {}).items() if isinstance(flags, dict) and flags.get("hidden")]
    texts = [str(text or "") for text in (lettering.get("texts") or {}).values()]
    texts += [str(one.get("text") or "") for one in lettering.get("regions") or [] if isinstance(one, dict) and one.get("id") not in hidden]
    return nowhere("".join(texts))


class Mended(ImageFont.FreeTypeFont):
    """A font that borrows the letters it lacks. To the tool it is a font like any other: its
    sizes are the font's own, and a text is as long as its pieces together."""

    def __init__(self, path, size, name):
        # type: (str, int, str) -> None
        super().__init__(path, size)
        self.name = name
        self.whole = size

    def pieces(self, text):
        # type: (str) -> List[Tuple[Optional[str], str]]
        """The text cut where the font changes: (the font lent from, or None for its own; letters)."""
        lacking = _lacks(self.name, text)
        if not lacking:
            return [(None, text)]
        made = []  # type: List[Tuple[Optional[str], str]]
        for char in text:
            lent = stand_in(char) if char in lacking else None
            if char in lacking and lent is None:
                continue
            if made and made[-1][0] == lent:
                made[-1] = (lent, made[-1][1] + char)
            else:
                made.append((lent, char))
        return made or [(None, "")]

    def getlength(self, text, *args, **kwargs):
        return sum(super(Mended, self).getlength(piece, *args, **kwargs) if lent is None
                   else _opened(lent, self.whole).getlength(piece, *args, **kwargs) for lent, piece in self.pieces(text))

    def getmask2(self, text, mode="", direction=None, features=None, language=None, stroke_width=0, anchor=None, ink=0, start=None, *args, **kwargs):
        pieces = self.pieces(text) if isinstance(text, str) else [(None, text)]
        if len(pieces) == 1 and pieces[0][0] is None:
            return super().getmask2(pieces[0][1], mode, direction, features, language, stroke_width, anchor, ink, start, *args, **kwargs)
        along, down = start or (0.0, 0.0)
        drawn, at = [], along
        for lent, piece in pieces:
            # Each on the same line, whatever the heights of its font.
            given = (piece, "L", direction, features, language, stroke_width, "ls", ink, (at % 1, down)) + args
            font = None if lent is None else _opened(lent, self.whole)
            mask, (x, y) = super().getmask2(*given, **kwargs) if font is None else font.getmask2(*given, **kwargs)
            if mask.size[0] and mask.size[1]:
                drawn.append((Image.Image()._new(mask), int(at) + x, y))
            at += super().getlength(piece) if font is None else font.getlength(piece)
        if not drawn:
            return super().getmask2("", mode, direction, features, language, stroke_width, anchor, ink, start, *args, **kwargs)
        left, top = min(x for _, x, _ in drawn), min(y for _, _, y in drawn)
        whole = Image.new("L", (max(x + one.width for one, x, _ in drawn) - left, max(y + one.height for one, _, y in drawn) - top))
        for one, x, y in drawn:
            place = (x - left, y - top, x - left + one.width, y - top + one.height)
            whole.paste(ImageChops.lighter(whole.crop(place), one), place)
        across, line = (anchor or "la")[:2]
        shift = {"m": (at - along) / 2.0, "r": at - along}.get(across, 0.0)
        ascent, descent = self.getmetrics()
        rise = {"s": 0, "b": -descent, "d": -descent, "m": (ascent - descent) / 2.0}.get(line, ascent)
        return whole.im, (int(round(left - shift)), int(round(top + rise)))


@lru_cache(maxsize=256)
def load_font(name, size):
    """The tool's font of that name and size, that borrows what it lacks."""
    size = max(4, int(size))
    path = name if os.path.isfile(name) else fonts.list_fonts().get(name)
    try:
        return Mended(path, size, name) if path else _opened(name, size)
    except (OSError, IOError):
        return _opened(name, size)


def _missing(name, text):
    # type: (str, str) -> str
    """What the tool is told a font lacks: only what its default font has instead. The rest is
    drawn letter by letter, and noted for the one that asked (`_noting`)."""
    lacking = _lacks(name, text)
    if not lacking:
        return ""
    alien = _lacks(fonts.DEFAULT_FONT, lacking) if fonts.DEFAULT_FONT in fonts.list_fonts() else lacking
    notes = getattr(_told, "notes", None)
    if notes is not None:
        for char in alien:
            notes.setdefault(char, name)
    return "".join(char for char in lacking if char not in alien)


# Chinese and Japanese are written without spaces: a line may break after any letter, but never
# begins with one of these, nor ends with one of those.
NOT_FIRST = "!%),.:;?]}、。，．：；？！）》」』】〕〉…—～ー々ぁぃぅぇぉっゃゅょァィゥェォッャュョ”’・"
NOT_LAST = "([{（《「『【〔〈“‘"


def _unspaced(char):
    # type: (str) -> bool
    return "\u3040" <= char <= "\u30ff" or "\u3400" <= char <= "\u9fff" or "\uf900" <= char <= "\ufaff" or "\U00020000" <= char <= "\U0003ffff"


def _broken(word):
    # type: (str) -> List[str]
    """A word cut where a line may break in it: around each Chinese or Japanese letter."""
    parts = [word[:1]]
    for before, char in zip(word, word[1:]):
        if (_unspaced(before) or _unspaced(char) or before in NOT_FIRST and _unspaced(parts[-1][:1])) and char not in NOT_FIRST and before not in NOT_LAST:
            parts.append(char)
        else:
            parts[-1] += char
    return parts


_parsed = render.parse_text


def parse_text(text, uppercase):
    """The tool's words, those of Chinese and Japanese cut further: glued, as after a hyphen."""
    return [[(part, emphasized, glued or at > 0) for word, emphasized, glued in words for at, part in enumerate(_broken(word))]
            for words in _parsed(text, uppercase)]


def shown(letters):
    # type: (List[str]) -> str
    return " ".join(letters[:core.SHOWN_LETTERS]) + (" …" if len(letters) > core.SHOWN_LETTERS else "")


def _noting(does):
    """One of the tool's looks through the fonts, its warnings (its last argument) joined by what
    is lent and what is left out. That the default font lends is no news: nobody chose it."""
    def noted(*given):
        _told.notes = {}
        try:
            answer = does(*given)
            notes = _told.notes  # type: Dict[str, str]
        finally:
            _told.notes = None
        lent, gone = {}, []  # type: Dict[Tuple[str, str], List[str]], List[str]
        for char, name in notes.items():
            instead = stand_in(char)
            if instead is None:
                gone.append(char)
            elif name != fonts.DEFAULT_FONT:
                lent.setdefault((name, instead), []).append(char)
        warnings = given[-1]
        warnings.extend(LENT % (name, shown(letters), instead) for (name, instead), letters in lent.items())
        if gone and not any(LEFT_OUT % shown(gone) == warning for warning in warnings):
            warnings.append(LEFT_OUT % shown(gone))
        return answer
    noted.noting = True  # type: ignore[attr-defined]
    return noted


def attach():
    """Set the tool's fonts to borrow. Its modules take these functions by name, so they are set in
    each; the list of its fonts is one with those of many scripts. Once is enough."""
    if getattr(core._with_letters, "noting", False):
        return
    fonts.SYSTEM_FONTS.extend(MANY_LETTERS)
    forget = getattr(fonts._list_fonts_cached, "cache_clear", None)  # listed before, without them
    if forget:
        forget()
    render.load_font = page.load_font = load_font
    core.parse_text = page.parse_text = parse_text
    core.missing_glyphs = page.missing_glyphs = _missing
    core._with_letters, core._own_fonts = _noting(core._with_letters), _noting(core._own_fonts)
