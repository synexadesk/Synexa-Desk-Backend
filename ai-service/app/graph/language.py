"""Which language does the customer write in? English, Urdu (Urdu letters) or Roman Urdu (Urdu written with English letters).
Plain rules, no LLM: it must be free, quick and the same every time. The result decides the language of our fixed texts
and tells the AI which language to answer in."""
import re

from langchain_core.messages import BaseMessage, HumanMessage

EN = "en"
UR = "ur"  # Urdu in Urdu letters
ROMAN_UR = "roman_ur"  # Urdu in English letters ("mera order kahan hai")

LANGUAGE_NAMES = {EN: "English", UR: "Urdu", ROMAN_UR: "Roman Urdu"}

# Letters that Urdu uses and Arabic does not (ٹ ڈ ڑ ں ے ھ ہ گ چ پ ژ ک ی). Arabic or Persian only text is NOT called Urdu.
_URDU_LETTERS = set("ٹڈڑںےھہگچپژکی")
_ARABIC_SCRIPT_RE = re.compile(r"[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]")
_ARABIC_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")

# Words that are Roman Urdu and not English. Spelling varies a lot in chats (paisay / paise / paisey), so every common spelling is here.
# Words that are also English are left out on purpose (do, me, to, main, the, is, us, hi).
_STRONG = frozenset(
    """
    mera meri mere meray mujhe mujhay mujhy mjhe hamara hamari hamare humara tumhara aap ap aapka apka aapki apki aapko apko
    kahan kahaan kidhar kab kyun kyu kyon kya kaise kaisay kese kesay kitna kitne kitni kon kaun kis
    nahi nahin nhi hai hain hun hoon tha thi thay hua hui hue hoga hogi honge gaya gayi gaye gya
    kar karo kardo krdo karna karni karein karen kijiye kijiyega krna kro
    chahiye chahye chahiay chaiye chahta chahti chahtay
    paisay paise paisey pese paisa rupay rupaye wapis wapas waapis wapsi waapas wapes
    bhai bhaiya yaar yar sahab sahib baji apa ji jee janab salam assalamualaikum aoa
    abhi bohat bohot bahut boht tak kuch sab ek ye yeh woh wo yahan wahan idhar udhar
    zaroor zaroori jaldi fori foran meherbani mehrbani shukriya shukria theek thik sahi acha accha achha masla masle mushkil
    aya aaya aayi ayi aye aaye ayega aayega aaega ayegi pohancha pohanch pahunch pohnch pohonch pahuncha mila mili mile
    toota tota tuta tuti toot kharab kharaab ghalat galat phata phati
    bheja bheji bhej bhejo bhejna bhejiye diya diye dedo dedein dijiye dena deni lena liya
    batao bata bataein batayein bataiye btao dikhao dikha
    kaam kitni dair der pareshan naraz shikayat
    """.split()
)
# Small words that mean little alone, but several together show Roman Urdu (ka ki ke ko se mein pe aur ya toh bhi)
_WEAK = frozenset("ka ki ke ko se mein pe aur ya toh bhi lekin magar agar".split())

_WORD_RE = re.compile(r"[a-z]+")
_EMAIL_RE = re.compile(r"\S+@\S+")


def detect_language(text: str) -> str | None:
    """en | ur | roman_ur, or None when the text says nothing (only a number, an email ...)."""
    text = _EMAIL_RE.sub(" ", text or "")
    arabic = _ARABIC_SCRIPT_RE.findall(text)
    if len(arabic) >= 3 and any(ch in _URDU_LETTERS for ch in arabic):
        return UR

    words = _WORD_RE.findall(text.lower())
    if not words:
        return None if not arabic else EN
    strong = sum(1 for w in words if w in _STRONG)
    weak = sum(1 for w in words if w in _WEAK)
    score = strong * 2 + weak
    if score >= 3 or (strong >= 1 and len(words) <= 4):
        return ROMAN_UR
    return EN


def conversation_language(messages: list[BaseMessage]) -> str:
    """The language of the customer's newest message that says something. A lone "1042" or an email is an answer in the language of the one before."""
    for message in reversed(messages):
        if isinstance(message, HumanMessage):
            found = detect_language(str(message.content))
            if found:
                return found
    return EN


def language_hint(language: str) -> str:
    """A line for the AI's instructions. English needs none."""
    if language == ROMAN_UR:
        return (
            "The customer writes in Roman Urdu (Urdu in English letters). Answer in Roman Urdu the same way, in simple everyday words, "
            "with order numbers, names and prices unchanged. Do not answer in English unless the store instructions above say so."
        )
    if language == UR:
        return (
            "The customer writes in Urdu. Answer in Urdu (Urdu letters, simple everyday words), with order numbers, names and prices unchanged. "
            "Do not answer in English unless the store instructions above say so."
        )
    return ""


def normalize_digits(text: str) -> str:
    """Urdu / Arabic digits (۱۰۴۲) → 1042, so the order number and the numbers in answers can be compared"""
    return (text or "").translate(_ARABIC_DIGITS)
