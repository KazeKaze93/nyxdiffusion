"""What language a text is in, for the speech engines that want it named: by its letters, and where
several languages share them, by its commonest short words and the letters only some of them have.
Nothing is loaded for it. A guess: the page lets one name the language instead."""

import re
from typing import Iterable, Optional

# The languages told by their letters alone.
_LETTERS = [("ja", "぀-ヿ"), ("ko", "가-힯ᄀ-ᇿ"), ("zh", "一-鿿"), ("hi", "ऀ-ॿ"), ("ar", "؀-ۿ"),
            ("el", "Ͱ-Ͽ"), ("he", "֐-׿"), ("th", "฀-๿"), ("ru", "Ѐ-ӿ")]
_OWN = {"uk": "іїєґ", "de": "ß", "pl": "łąęśźżćń", "cs": "řěůť", "tr": "ığş", "vi": "ăơưđạảấầẩậắằặẹẻếềểệịọỏốồổộớờởợụủứừửữựỳỵỷỹ", "es": "ñ¿¡", "pt": "ãõ",
        "hu": "őű", "ro": "țșă", "fr": "œêùûëïç", "da": "æø", "no": "æø", "sv": "åäö", "fi": "äö", "it": "ìò"}
_WORDS = {
    "en": "the and is are was were of to in that it you for with this not have i we he she they my your on at by from what who will do",
    "de": "der die das und ist sind war nicht ich du wir sie er ein eine zu mit auf für den dem von heute guten",
    "fr": "le la les et est sont un une des du de je tu nous vous il elle pas que qui dans pour avec sur ce",
    "es": "el la los las y es son un una de que no en por con para yo tú ella nosotros está muy del al",
    "it": "il lo la gli e è sono un una di che non in per con io tu noi lei della del questo molto al alla nel gli dei",
    "pt": "o a os as e é são um uma de que não em por com para eu você nós ela do da muito está",
    "nl": "de het een en is zijn van ik je wij hij zij niet met op voor dat dit te aan naar gaan maar bij",
    "pl": "i w nie to jest się na że z do jak ale my ty on ona są dla po",
    "sv": "och är att det en ett jag du vi han hon inte med på för som den av till",
    "da": "og er at det en et jeg du vi han hun ikke med på for som den af til",
    "no": "og er at det en et jeg du vi han hun ikke med på for som den av til",
    "fi": "ja on ei se hän minä sinä me että kun mutta tämä oli ovat mikä niin kanssa myös vain nyt",
    "tr": "ve bir bu ben sen biz o için ile değil çok var ne da de mi",
    "cs": "a je to se na že v s ne já ty my ale jsem jsou pro jak",
    "hu": "a az és egy van nem én te mi hogy ez de is volt meg",
    "ro": "și este un o de la nu eu tu noi că în cu pe pentru sunt",
    "id": "dan yang di ini itu tidak saya kamu kami dengan untuk ada dari ke akan",
    "ms": "dan yang di ini itu tidak saya awak kami dengan untuk ada dari ke akan",
    "vi": "và là của không tôi bạn chúng có một này cho với được trong",
    "sw": "na ni ya wa kwa mimi wewe sisi hii si katika la za",
    "tl": "ang ng sa at ay ako ikaw kami hindi na mga ito",
}


def written(text):
    # type: (str) -> Optional[str]
    """The language told by the letters alone, or None for one in Latin letters or in none."""
    kana = re.search("[%s]" % _LETTERS[0][1], text)
    counted = {code: len(re.findall("[%s]" % letters, text)) for code, letters in _LETTERS}
    if kana:  # Japanese is written with Chinese signs as well
        counted["ja"] += counted["zh"]
    code = max(counted, key=lambda one: counted[one])
    latin = len(re.findall(r"[A-Za-zÀ-ɏḀ-ỿ]", text))
    # A name in Latin letters among others does not make the text English.
    if not counted[code] or counted[code] * 3 < latin:
        return None
    if code == "ru" and re.search("[%s]" % _OWN["uk"], text.lower()):
        return "uk"
    return code


def language_of(text, among):
    # type: (str, Iterable[str]) -> str
    """The language of `text` among those an engine speaks (their codes, the usual one first):
    the likeliest one, or the usual one when nothing tells."""
    among = list(among)
    code = written(text)
    if code:
        return code if code in among or not among else among[0]
    low = text.lower()
    said = re.findall(r"[^\W\d_]+", low)
    best, most = among[0] if among else "en", 0.0
    for one in among:
        words = _WORDS.get(one, "").split()
        worth = sum(word in words for word in said) + 1.5 * len(re.findall("[%s]" % _OWN[one], low) if one in _OWN else [])
        if worth > most:
            best, most = one, worth
    return best
