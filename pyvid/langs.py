from __future__ import annotations

LANGS: dict[str, tuple[str, str]] = {
    "en": ("English", "eng"),
    "es": ("Spanish", "spa"),
    "fr": ("French", "fre"),
    "de": ("German", "ger"),
    "it": ("Italian", "ita"),
    "pt": ("Portuguese", "por"),
    "nl": ("Dutch", "dut"),
    "sv": ("Swedish", "swe"),
    "no": ("Norwegian", "nor"),
    "da": ("Danish", "dan"),
    "fi": ("Finnish", "fin"),
    "is": ("Icelandic", "ice"),
    "pl": ("Polish", "pol"),
    "cs": ("Czech", "cze"),
    "sk": ("Slovak", "slo"),
    "hu": ("Hungarian", "hun"),
    "ro": ("Romanian", "rum"),
    "bg": ("Bulgarian", "bul"),
    "sr": ("Serbian", "srp"),
    "hr": ("Croatian", "hrv"),
    "sl": ("Slovenian", "slv"),
    "bs": ("Bosnian", "bos"),
    "mk": ("Macedonian", "mac"),
    "sq": ("Albanian", "alb"),
    "el": ("Greek", "gre"),
    "ru": ("Russian", "rus"),
    "uk": ("Ukrainian", "ukr"),
    "be": ("Belarusian", "bel"),
    "lt": ("Lithuanian", "lit"),
    "lv": ("Latvian", "lav"),
    "et": ("Estonian", "est"),
    "tr": ("Turkish", "tur"),
    "ar": ("Arabic", "ara"),
    "he": ("Hebrew", "heb"),
    "fa": ("Persian", "per"),
    "ur": ("Urdu", "urd"),
    "hi": ("Hindi", "hin"),
    "bn": ("Bengali", "ben"),
    "ta": ("Tamil", "tam"),
    "te": ("Telugu", "tel"),
    "ml": ("Malayalam", "mal"),
    "mr": ("Marathi", "mar"),
    "zh": ("Chinese", "zho"),
    "ja": ("Japanese", "jpn"),
    "ko": ("Korean", "kor"),
    "th": ("Thai", "tha"),
    "vi": ("Vietnamese", "vie"),
    "id": ("Indonesian", "ind"),
    "ms": ("Malay", "may"),
    "tl": ("Filipino", "tgl"),
    "sw": ("Swahili", "swa"),
    "am": ("Amharic", "amh"),
    "ha": ("Hausa", "hau"),
    "yo": ("Yoruba", "yor"),
    "ig": ("Igbo", "ibo"),
    "ne": ("Nepali", "nep"),
    "si": ("Sinhala", "sin"),
    "my": ("Burmese", "bur"),
    "km": ("Khmer", "khm"),
    "lo": ("Lao", "lao"),
    "ka": ("Georgian", "geo"),
    "hy": ("Armenian", "arm"),
    "az": ("Azerbaijani", "aze"),
    "kk": ("Kazakh", "kaz"),
    "uz": ("Uzbek", "uzb"),
}

ALIASES = {
    "chs": "Chinese (Simplified)",
    "zh-hans": "Chinese (Simplified)",
    "cht": "Chinese (Traditional)",
    "zh-hant": "Chinese (Traditional)",
    "pt-br": "Portuguese (Brazil)",
    "br": "Portuguese (Brazil)",
    "es-419": "Spanish (Latin America)",
    "es-la": "Spanish (Latin America)",
    "lat": "Spanish (Latin America)",
    "fre": "French",
    "ger": "German",
    "dut": "Dutch",
    "rum": "Romanian",
    "gre": "Greek",
    "per": "Persian",
    "mac": "Macedonian",
    "may": "Malay",
    "bur": "Burmese",
    "geo": "Georgian",
    "arm": "Armenian",
    "zho": "Chinese",
    "chi": "Chinese",
    "tgl": "Filipino",
    "fil": "Filipino",
}

LOOKUP: dict[str, str] = {}
for _code, (_name, _three) in LANGS.items():
    LOOKUP[_code] = _name
    LOOKUP[_three] = _name
    LOOKUP[_name.lower()] = _name
LOOKUP.update({k.lower(): v for k, v in ALIASES.items()})

FLAG_CODES = {"en": "gb", "zh": "cn", "ja": "jp", "ko": "kr", "ar": "sa", "hi": "in", "bn": "bd", "ta": "in", "te": "in", "ml": "in", "mr": "in", "ur": "pk", "fa": "ir", "he": "il", "sw": "ke", "tl": "ph", "es-419": "mx", "pt-br": "br", "zh-hans": "cn", "zh-hant": "tw", "chs": "cn", "cht": "tw"}


def lang_name(token: str | None) -> str | None:
    if not token:
        return None
    return LOOKUP.get(token.strip().lower())


def lang_code(token: str | None) -> str | None:
    if not token:
        return None
    key = token.strip().lower()
    if key in LANGS:
        return key
    for code, (_name, three) in LANGS.items():
        if three == key:
            return code
    for code, (_name, _three) in LANGS.items():
        if _name.lower() == key:
            return code
    return key if len(key) in (2, 3) and key.isalpha() else None


def flag_emoji(token: str | None) -> str | None:
    code = lang_code(token)
    if not code:
        return None
    regional = FLAG_CODES.get(code, code if len(code) == 2 else None)
    if not regional:
        return None
    return "".join(chr(0x1F1E6 + ord(ch) - ord("a")) for ch in regional.lower())
