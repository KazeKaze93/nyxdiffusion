"""Numbers of a Russian text in words, for the engines that were not taught to read them there: the
hours, dates and years, percents, roubles, fractions. The words are those of the package num2words."""

import re

MONTHS = "января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря"


def _many(number, one, two, five):
    """The form of a thing counted: 1 рубль, 2 рубля, 5 рублей."""
    tens, ones = number % 100, number % 10
    return five if 10 < tens < 20 or ones == 0 or ones > 4 else one if ones == 1 else two


def spoken(text):
    from num2words import num2words

    def words(number, **more):
        return num2words(number, lang="ru", **more)

    def ordinal(number, case, gender):
        return words(int(number), to="ordinal", case=case, gender=gender)

    def hours(found):
        hour, minute = int(found.group(1)), int(found.group(2))
        if hour > 24 or minute > 59:
            return found.group()
        return "%s %s" % (words(hour), "ноль ноль" if minute == 0 else ("ноль " if minute < 10 else "") + words(minute))

    def counted(found, *forms):
        number = found.group(1).replace(" ", "").replace(",", ".")
        if "." in number:
            return "%s %s" % (words(float(number)), forms[1])
        return "%s %s" % (words(int(number)), _many(int(number), *forms))

    text = re.sub(r"[\u00a0\u202f]", " ", text)
    text = re.sub(r"(?<=\d) (?=\d{3}(?!\d))", "", text)  # 1 500
    text = re.sub(r"№\s*(?=\d)", "номер ", text)
    text = re.sub(r"\b(\d{1,2}):(\d{2})\b", hours, text)
    text = re.sub(r"\b(\d{1,2})(?= (?:%s)\b)" % MONTHS, lambda found: ordinal(found.group(1), "g", "n"), text)
    text = re.sub(r"\b(\d{4})(?= (?:года|г\.))", lambda found: ordinal(found.group(1), "g", "m"), text)
    text = re.sub(r"\b(\d{4})(?= году\b)", lambda found: ordinal(found.group(1), "p", "m"), text)
    text = re.sub(r"\b(\d{4})(?= год\b)", lambda found: ordinal(found.group(1), "n", "m"), text)
    text = re.sub(r"(\d+(?:[.,]\d+)?)\s*%", lambda found: counted(found, "процент", "процента", "процентов"), text)
    text = re.sub(r"(\d+(?:[.,]\d+)?)\s*(?:₽|руб\.)", lambda found: counted(found, "рубль", "рубля", "рублей"), text)
    text = re.sub(r"(?<![\w.,])\d+[.,]\d+(?![\w]|[.,]\d)", lambda found: words(float(found.group().replace(",", "."))), text)
    return re.sub(r"\d+", lambda found: words(int(found.group())) if len(found.group()) < 10 else " ".join(map(words, map(int, found.group()))), text)
