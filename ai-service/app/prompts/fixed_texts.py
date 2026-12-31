"""The fixed texts Captain sends without asking the LLM, in English, Urdu and Roman Urdu.
English stays in prompts/captain.py (tests and other code use those names); this file has the other two and picks by language.
Words are chosen so they fit any customer (no "he / she" forms)."""
from app.graph.language import EN, ROMAN_UR, UR

ROMAN = {
    "order_request_both": "Ji zaroor, hum aap ka order check kar dete hain. Barah-e-meharbani apna order number aur wo email address ek hi message mein bhej dein jo order karte waqt istemal kiya tha.",
    "order_request_number": "Shukriya! Barah-e-meharbani apna order number bhi bhej dein (ye aap ko order confirmation email mein mil jaye ga).",
    "order_request_email": "Shukriya! Barah-e-meharbani wo email address bhi bhej dein jo order karte waqt istemal kiya tha.",
    "order_request_choose_email_start": "Aap ne order kis email se kiya tha?",
    "order_request_choose_email": "Aap ne order kis email se kiya tha? Mere paas aap ke ye emails hain:\n{emails}\nBarah-e-meharbani number bhej dein.",
    "default_email_question_start": "Order ke liye aam tor par kaunsi email use karun?",
    "default_email_question": "Waise, mere paas aap ke ye emails saved hain:\n{emails}\nOrder ke liye aam tor par kaunsi email use karun? Barah-e-meharbani number bhej dein.",
    "default_email_done": "Theek hai! Aaindah order dhoondne ke liye {email} istemal ki jaye gi.",
    "default_email_unknown": "Maaf kijiye, samajh nahi aaya ke aap ka matlab kaunsi email se hai. Barah-e-meharbani list mein se number bhej dein.",
    "order_not_found": "Maaf kijiye, humein in details se koi order nahi mila. Agar aap ne abhi order kiya hai to barah-e-meharbani 5 minute baad dobara try karein. Warna apna order number aur email address check kar ke dobara bhej dein.",
    "order_not_found_emails": "Mere paas aap ki ye emails bhi saved hain:\n{emails}\nAgar order inme se kisi email se kiya tha to barah-e-meharbani number bhej dein.",
    "handoff": "Aap ko hamari team ke kisi member se connect kiya ja raha hai jo aage madad karein ge.",
    "resolution": "Khushi hui ke hum madad kar sake! Ye conversation ab band kar di gayi hai. Kabhi bhi dobara message kar sakte hain.",
}

URDU = {
    "order_request_both": "جی ضرور، ہم آپ کا آرڈر چیک کر دیتے ہیں۔ براہِ مہربانی اپنا آرڈر نمبر اور وہ ای میل ایڈریس ایک ہی پیغام میں بھیج دیں جو آرڈر کرتے وقت استعمال کیا تھا۔",
    "order_request_number": "شکریہ! براہِ مہربانی اپنا آرڈر نمبر بھی بھیج دیں (یہ آپ کو آرڈر کنفرمیشن ای میل میں مل جائے گا)۔",
    "order_request_email": "شکریہ! براہِ مہربانی وہ ای میل ایڈریس بھی بھیج دیں جو آرڈر کرتے وقت استعمال کیا تھا۔",
    "order_request_choose_email_start": "آپ نے آرڈر کس ای میل سے کیا تھا؟",
    "order_request_choose_email": "آپ نے آرڈر کس ای میل سے کیا تھا؟ میرے پاس آپ کی یہ ای میلز ہیں:\n{emails}\nبراہِ مہربانی نمبر بھیج دیں۔",
    "default_email_question_start": "آرڈر کے لیے عام طور پر کون سی ای میل استعمال کروں؟",
    "default_email_question": "ویسے، میرے پاس آپ کی یہ ای میلز محفوظ ہیں:\n{emails}\nآرڈر کے لیے عام طور پر کون سی ای میل استعمال کروں؟ براہِ مہربانی نمبر بھیج دیں۔",
    "default_email_done": "ٹھیک ہے! آئندہ آرڈر تلاش کرنے کے لیے {email} استعمال کی جائے گی۔",
    "default_email_unknown": "معذرت، سمجھ نہیں آیا کہ آپ کا مطلب کون سی ای میل سے ہے۔ براہِ مہربانی فہرست میں سے نمبر بھیج دیں۔",
    "order_not_found": "معذرت، ہمیں ان تفصیلات سے کوئی آرڈر نہیں ملا۔ اگر آپ نے ابھی آرڈر کیا ہے تو براہِ مہربانی 5 منٹ بعد دوبارہ کوشش کریں۔ ورنہ اپنا آرڈر نمبر اور ای میل ایڈریس چیک کر کے دوبارہ بھیج دیں۔",
    "order_not_found_emails": "میرے پاس آپ کی یہ ای میلز بھی محفوظ ہیں:\n{emails}\nاگر آرڈر ان میں سے کسی ای میل سے کیا تھا تو براہِ مہربانی نمبر بھیج دیں۔",
    "handoff": "آپ کو ہماری ٹیم کے ایک رکن سے ملایا جا رہا ہے جو آگے آپ کی مدد کریں گے۔",
    "resolution": "خوشی ہوئی کہ ہم مدد کر سکے! یہ گفتگو اب بند کر دی گئی ہے۔ جب چاہیں دوبارہ پیغام کر سکتے ہیں۔",
}

_BY_LANGUAGE = {ROMAN_UR: ROMAN, UR: URDU}


def other_language_texts(key: str) -> tuple[str, ...]:
    """The Roman Urdu and Urdu version of one text, so we can still recognise our own question later in the chat"""
    return (ROMAN[key], URDU[key])


def localized(language: str, key: str, english: str) -> str:
    """The text in the customer's language. English (and any language we have no text for) gets the English text given."""
    if language == EN:
        return english
    return _BY_LANGUAGE.get(language, {}).get(key, english)
