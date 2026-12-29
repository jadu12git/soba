"""Checks of what people write: links, scams, spam. Plain rules, no AI.

Three outcomes:

* **refused** with an explanation: broken or dangerous links, requests for passwords, too many
  links or mentions. The writer can correct it.
* **held** (``pending``): text that looks like an offer or a guaranteed-profit claim is not shown to
  others until a moderator has read it. A rule can be wrong ("nobody can guarantee profits" is
  fine), so nothing is ever removed by a program.
* **noted**: an amount of money in a text gets the remark that it was written by the author and not
  checked by SOBA.
"""

from __future__ import annotations

import hashlib
import ipaddress
import re
import unicodedata
from dataclasses import dataclass
from urllib.parse import urlsplit

from soba.community.catalog import LIMITS
from soba.community.errors import invalid

URL = re.compile(r"\b(?:https?://|www\.)[^\s<>\"'\])]+", re.I)
OTHER_SCHEME = re.compile(r"\b(?:javascript|data|vbscript|file|ftp|blob):[^\s]", re.I)
MENTION = re.compile(r"(?<![\w@/.])@([A-Za-z][A-Za-z0-9_]{2,19})\b")
MONEY = re.compile(
    r"(?:[$€£]\s?\d[\d,.]*\s?[kKmM]?\b)|(?:\b\d[\d,.]*\s?(?:dollars|euros?|usd|eur)\b)", re.I
)
SHORTENERS = frozenset(
    ("bit.ly", "tinyurl.com", "t.co", "goo.gl", "is.gd", "ow.ly", "buff.ly", "cutt.ly", "rb.gy",
     "shorturl.at", "t.me", "wa.me", "chat.whatsapp.com", "discord.gg")
)  # fmt: skip
NEGATED = re.compile(
    r"\b(?:no|not|never|nobody|no one|none|can'?t|cannot|don'?t|doesn'?t|isn'?t|aren'?t|won'?t|"
    r"without|avoid|beware|warning|scams?|fraud(?:ulent)?|fake|myth|report(?:ed)?|careful|"
    r"suspicious|if (?:someone|somebody|anyone)|promises? of|claims? (?:of|that|to))\b", re.I
)  # fmt: skip


@dataclass(frozen=True)
class Rule:
    id: str
    category: str
    pattern: re.Pattern[str]


def _r(id_: str, category: str, pattern: str) -> Rule:
    return Rule(id_, category, re.compile(pattern, re.I))


HOLD = (
    _r("guaranteed", "misleading",
       r"\bguarante(?:e|ed|es)\b.{0,30}\b(?:profits?|returns?|income|wins?|gains?|money)\b|"
       r"\b(?:profits?|returns?|income|gains?|wins?)\b.{0,15}\b(?:is|are)?\s?guaranteed\b|"
       r"\b(?:risk[- ]?free|100\s?%|sure[- ]?fire|can'?t lose)(?!\w).{0,25}"
       r"\b(?:profits?|returns?|wins?|trades?|strateg(?:y|ies)|system|accuracy|win ?rate|money)\b"),
    _r("signals", "scam",
       r"\b(?:paid|premium|vip|free)\s+(?:trading\s+|forex\s+|crypto\s+)?signals?\b|"
       r"\bsignals?\s+(?:group|channel|service|subscription)\b|"
       r"\b(?:join|subscribe to|sign up for)\s+(?:my|our)\s+.{0,30}\b(?:signals?|vip|telegram|"
       r"whatsapp|discord|course|mentorship)\b"),
    _r("management", "scam",
       r"\b(?:i|we)(?:'ll| will| can)?\s+(?:manage|trade)\s+your\s+(?:account|money|funds?|capital)"
       r"\b|\baccount management\b.{0,40}\b(?:dm|message|contact|service|fee)\b|"
       r"\b(?:double|triple|multiply|10x)\s+your\s+(?:money|account|deposit|investment|capital)\b"),
    _r("deposit", "scam",
       r"\b(?:send|transfer|deposit|invest)\b.{0,40}\b(?:to my|to our|with me|with us|"
       r"my wallet|btc address|wallet address|usdt)\b|"
       r"\bminimum (?:deposit|investment)\b.{0,40}\b(?:profit|return|weekly|daily)\b"),
    _r("contact", "scam",
       r"\b(?:dm|message|contact|text|whatsapp|telegram)\s+me\b.{0,60}"
       r"\b(?:profits?|earn|invest|signals?|recover|mentorship|funds?)\b"),
    _r("real_money", "misleading",
       r"\b(?:real|actual|live)\s+(?:money\s+)?(?:profits?|earnings|broker(?:age)? account)\b"
       r".{0,40}\bsoba\b|\bsoba\b.{0,40}\b(?:real|actual)\s+(?:money|profits?|earnings)\b"),
    _r("credential_claim", "misleading",
       r"\bi(?:'m| am) an?\s+(?:certified|licensed|registered)\s+(?:financial|investment)\s+"
       r"(?:advis[oe]r|manager)\b"),
    _r("manipulation", "scam",
       r"\b(?:pump and dump|let'?s (?:all )?pump|everyone (?:buy|sell) (?:at|now|together))\b"),
)  # fmt: skip
SECRETS = re.compile(
    r"\b(?:send|give|tell|share|dm|post|enter|need|confirm)\b.{0,40}\b(?:your|ur)\b.{0,25}"
    r"\b(?:password|passcode|seed phrase|private key|api key|login|token|pin code|credit card|"
    r"card number|recovery phrase)\b", re.I
)  # fmt: skip
TOKEN = re.compile(r"\bsoba_[A-Za-z0-9_-]{20,}\b")


@dataclass(frozen=True)
class Verdict:
    hold: Rule | None = None
    money: bool = False


def _near_negation(text: str, m: re.Match[str]) -> bool:
    """A denial or a warning in the same sentence, before or inside the match."""
    start = max(text.rfind(c, 0, m.start()) for c in ".!?\n") + 1
    return NEGATED.search(text[start : m.end()].replace("can't lose", "")) is not None


def fold(text: str) -> str:
    """Look-alike letters and invisible characters don't get around a rule."""
    t = unicodedata.normalize("NFKC", text)
    t = "".join(c for c in t if unicodedata.category(c) != "Cf")
    return t.replace("\u2019", "'")


def domain(url: str) -> str:
    return (urlsplit(url if "://" in url else f"https://{url}").hostname or "").lower()


def check_links(text: str, allowed: int) -> None:
    if OTHER_SCHEME.search(text):
        raise invalid("bad_link", "Only ordinary https links are allowed")
    links = URL.findall(text)
    if len(links) > allowed:
        raise invalid(
            "too_many_links",
            "Links are not allowed here"
            if not allowed
            else f"At most {allowed} link{'s' if allowed > 1 else ''} are allowed here",
        )
    for x in links:
        if not x.lower().startswith("https://"):
            raise invalid("bad_link", "Write links with https:// in front")
        try:
            parts = urlsplit(x)
            host, port = (parts.hostname or "").lower(), parts.port
        except ValueError:
            raise invalid("bad_link", "This link is not valid") from None
        try:
            ipaddress.ip_address(host)
            numeric = True
        except ValueError:
            numeric = bool(re.fullmatch(r"[\d.]+|0x[0-9a-f]+", host))
        if (
            parts.username is not None or port not in (None, 443) or numeric or "." not in host
            or not host.isascii() or any(p.startswith("xn--") for p in host.split("."))
            or host.endswith((".local", ".internal", ".localhost"))
        ):  # fmt: skip
            raise invalid("bad_link", "This link hides where it goes or is not a public website")
        if host.removeprefix("www.") in SHORTENERS:
            raise invalid("short_link", "Use the full address instead of a short or invite link")


def check(text: str, links: int = LIMITS["links"]) -> Verdict:
    t = fold(text)
    if TOKEN.search(t):
        raise invalid("secret", "This contains a SOBA access token. Never share it with anybody.")
    check_links(t, links)
    m = SECRETS.search(t)
    if m is not None and not _near_negation(t, m):
        raise invalid("asks_secrets", "Never ask people for passwords, keys or logins")
    hold = next(
        (r for r in HOLD if any(not _near_negation(t, x) for x in r.pattern.finditer(t))), None
    )
    return Verdict(hold, MONEY.search(t) is not None)


def mentions(text: str) -> list[str]:
    names = list(dict.fromkeys(MENTION.findall(text)))
    if len({n.lower() for n in names}) > LIMITS["mentions"]:
        raise invalid("too_many_mentions", f"Mention at most {LIMITS['mentions']} people")
    return names


def text_hash(*parts: str) -> str:
    """The same text with other spaces, case or punctuation counts as the same."""
    raw = " ".join(re.sub(r"[\W_]+", " ", fold(p).lower()).strip() for p in parts).strip()
    return hashlib.sha256(raw.encode()).hexdigest()[:32] if len(raw) >= 12 else ""
