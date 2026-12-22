"""Turkish wishes the app understands by rule: when to meet, fairness, low carbon, crowds, step-free access.

"Cumartesi öğleden sonra buluşalım, herkes eşit yol gitsin, çevreci olsun" sets a time window and two
priorities without asking the language model, so the answer is the same every time and also works
while the model is busy. Only explicit wishes are read, "olmasın" and "önemli değil" are respected, and
the result is a proposal the user reviews. What is left of the text still goes to the model.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

from ..schemas import MobilityPreferences, TimeWindow
from .conditions import folded

IMPORTANT, VERY_IMPORTANT = 30, 50
STRONG = r"cok onemli|en onemli|kesinlikle|mutlaka|\bsart\b|her seyden once|oncelikle"
UNIMPORTANT = (r"(?:onemli|sart|zorunlu|zorunda|gerekli|lazim|mecburi?|sorun|problem|dert|umurumda|umrumda|umurumuzda) degil\w*|onemsiz|fark ?etmez|fark etmiyor|"
               r"gerek (?:yok|kalmadi)|gerekmez|gerekmiyor|(?:sorun|problem) (?:yok|olmaz)|\w*s[ae]k? d[ae] olur|\bd[ae] olur|olmayabilir|bos ?ver|aldirm\w*|umursam\w*|onemsemi\w*|\bbakma\b")
FAIR = (r"(?:esit|ayni) (?:yol|sure|mesafe|uzaklik)\w*|kimsenin yolu (?:\w+ )?uzun\w*|\bortada bir? yer|esit derecede (?:yakin|uzak)|\badil\b|\badalet(?!siz)\w*|\badaletsizlik\w*|\badaletsiz (?=olma)|hakkaniyet\w*|"
        r"kimse(?:nin)? (?:\w+ )?(?:cok |fazla |uzun |uzak )+(?:yol|sure|yere|gitme|yorulma)\w*|kimse (?:\w+ )?uza[gk]\w* (?:gitme|gelme)\w*|kimse (?:(?!\d|saat|dakika|yarim|bucuk)\w+ ){0,3}yol (?:gelme|gitme|cekme)\w*|esitlik\w*|\besit olma\w*|herkese (?:esit|ayni) (?:uzaklik|yakinlik|mesafe)\w*|"
        r"yol\w* (?:esit|adil)\w*")
GREEN = r"cevreci\w*|cevre dostu|cevreye (?:duyarli|zarar)\w*|karbon(?!ara|at)\w*|emisyon\w*|dogaya zarar\w*|surdurulebilir\w*|yesil ulasim"
CROWD = (r"trafik saat\w*|kalabalik saat\w*(?: (?:olmasin|istemiyor\w*|kac\w*|uzak\w*))?|yogun saat\w*(?: (?:olmasin|istemiyor\w*|kac\w*|uzak\w*))?|"
         r"(?:otobus|metro|tramvay|toplu tasima|yol)\w* (?:cok )?(?:kalabalik|yogun|tiklim tiklim)\w*(?: (?:olmasin|istemiyor\w*))?|"
         r"is cikisina denk gelme\w*|(?:is cikisi )?(?:trafig|kalabalig|yogunlug)\w* (?:kalma|takilma|girme|denk gelme)\w*|sakin saat\w*|tenha saat\w*")
# Usually about the venue, which no data source can confirm: explain instead of guessing.
CROWDED_PLACE = r"(?:cok )?kalabalik\w* (?:olmasin|istemiyor\w*|istemeyiz|sevmiyor\w*|sevmeyiz)|tenha\w* (?:olsun|bir yer)"
STEP_FREE = (r"tekerlekli sandalye\w*|basamaksiz\w*|merdivensiz\w*|merdiven\w* (?:cik\w*|in\w*|olmasin|yok|kullanam\w*)|bebek araba\w*|"
             r"\bpuset\w*|yurutec\w*|koltuk degne\w*|engelli (?:arkadas|birey|yakin|kisi|erisim|rampa)\w*|\brampa\w*|yurumekte zorlan(?!mi)\w*|\bbasamak\w* (?:olmasin|cik\w*am\w*|cikma\w*)|\bduz ?ayak\w*|\basansorlu\w*|\bengelliyi[mz]")

DAYS = ("pazartesi", "sali", "carsamba", "persembe", "cuma", "cumartesi", "pazar")
# How friends type the days; "pzt", "cumartsi".
_DAY_FORMS = (r"pazar?te?si|pazertesi|pzt|pts", r"sali", r"car[sc]an?[mn]?ba|crs", r"per[sc]e?[mn]be|prs", r"cuma", r"cum?a?rte?si|cmt|cts", r"pazar|pzr")
_ANY_DAY = "|".join(_DAY_FORMS[index] for index in (0, 5, 1, 2, 3, 4, 6))
MONTHS = ("ocak", "subat", "mart", "nisan", "mayis", "haziran", "temmuz", "agustos", "eylul", "ekim", "kasim", "aralik")
# Part of the day -> (start, end). Longer names first, so "ogleden sonra" is not read as "ogle".
PARTS = ((r"oglen?den sonra\w*", "13:00", "18:00"), (r"oglen?den once\w*", "09:00", "12:00"), (r"ogle aras\w*", "12:00", "14:00"),
         (r"aksam ?(?:ustu|uzeri)\w*", "16:00", "19:00"), (r"is cikis\w*(?! (?:trafig|kalabalig|yogunlug))", "18:00", "21:00"), (r"isten sonra", "17:00", "22:00"), (r"ikindi\w*", "15:00", "17:00"),
         (r"(?:gun boyu|butun gun|tum gun)", "10:00", "21:00"), (r"sabah\w*(?: erken(?:den)?)?", "09:00", "12:00"), (r"ogle\w*", "12:00", "14:00"),
         (r"aksam\w*", "18:00", "22:00"), (r"kahvalti\w*", "09:00", "12:00"), (r"gece(?:si\w*|ye|yi|de|den|nin|ler\w*|leyin)?", "20:00", "23:30"))
ALL_DAY = ("10:00", "21:00")
FILLER = set("""bulusalim bulusma bulusmak bulusmamiz bulussak bulusuruz bulusacagiz olsun olmali olmasi olmasin olur gidelim lutfen istiyorum istiyoruz isteriz
isterim gitsin gitmesin bir de da ki ve icin bizim bizde biz ben var arkadasim arkadasimiz arkadas saat saatlerinde saatleri gun gunu en cok onemli oncelik oncelikli
mutlaka kesinlikle ama ile herkes herkese hepimiz icinde arasi arasinda sonra once kadar gibi civari civarinda daha ulasim yer mekan bana uygun uyar musait musaitiz
benim bize sana hem olmasina olmasini olmak olmamiz olmayi kullaniyor gelecegiz geliyoruz geliyor getiriyoruz yemegi yemek yiyelim gelirim geliriz gelebilirim gelebiliriz
olabilir oluruz olurum olsa alalim cekelim yapalim gorusalim gorusuruz toplanalim ne dersiniz diyorum bence hani artik aramizda grubumuzda olacak uygundur giris girisi girilebilen girebilen girilebilir girebilecegi girebilecegimiz sandalyeyle kahvalti kahvaltida brunch bitsin kalkalim veya gitmek gitmesi gitmesek herkesin ayni surede dusuk seviyede denk gelmeyelim gelmesin zorlaniyor
kullanmiyor kullanmiyoruz trafik bulusacagiz bulusuyoruz bulusuyoz ayak izi izimiz izimizi umursamiyoruz sekilde icelim kisiyiz arabasi arabamiz sandalye sandalyesi yuruyus yurumekte kalmasin
ortak hepimize bizden kadariyla kisaca buyuk kucuk tercihen mumkunse musaitim musaitse olabiliriz tamam merhaba selam arkadaslar erisim erisimi gitmemiz gitmeyelim salinim salinimi fazla vermeyelim vermesin kacmak kacinmak kacinalim biri birisi kullanan yok hafta sonu haftaya gelecek bu olan secilsin sec secelim sart yol yolu sure grupta annem babam""".split())


@dataclass
class Wishes:
    fairness: float | None = None
    carbon: float | None = None
    avoid_crowds: bool | None = None
    step_free: bool | None = None
    time_window: TimeWindow | None = None
    any_time: bool = False  # the time was said not to matter
    notes: list[str] = field(default_factory=list)  # shown as warnings; they never block applying the rest
    rest: str = ""  # the part of the text no rule explains
    unread_time: str = ""  # clauses that name a day or an hour but were left out or only partly read

    def __bool__(self) -> bool:
        return self.any_time or bool(self.notes) or any(value is not None for value in (self.fairness, self.carbon, self.avoid_crowds, self.step_free, self.time_window))

    def step_free_in(self, conditions) -> None:
        """What was said about a step-free way also decides the required feature "accessible"."""
        if self.step_free is not None:
            others = [item for item in conditions.required_features if item != "accessible"]
            conditions.required_features = others + (["accessible"] if self.step_free else [])

    def mobility(self, current: MobilityPreferences) -> MobilityPreferences:
        fairness = current.fairness if self.fairness is None else self.fairness
        carbon = current.carbon if self.carbon is None else self.carbon
        if fairness + carbon > 80:  # the wish just made wins over the older setting
            if self.fairness is None:
                fairness = 80 - carbon
            else:
                carbon = 80 - fairness
        return MobilityPreferences(fairness=fairness, carbon=carbon,
                                   avoid_crowds=current.avoid_crowds if self.avoid_crowds is None else self.avoid_crowds)


# A clause ends at punctuation or at "but"; "15.30" and "26.12" stay whole.
_BREAK = r"[,;!?\n]+|\.(?!\d)|\b(?:ama|fakat|ancak|lakin)\b"
_NEXT_SUBJECT = (r"\b(?:olsun\w*|olmali\w*|olmasini iste\w*|istiyor\w*|isteriz|isterim|gitsin\w*|puan\w*|fiyat\w*|ucret\w*|butce\w*|kalite\w*|yildiz\w*|"
                 r"manzara\w*|saat\w*|gun\w*|zaman\w*|hava\w*|mekan\w*)\b")
_VENUE = r"\b(?:puan|fiyat|ucret|butce|kalite|yildiz|manzara|hava|mekan)\w*"
_ALREADY_NEGATIVE = r"karbon|emisyon|kimse|cevreye zarar|dogaya|adaletsiz"  # "karbon salınımı olmasın" is a wish, not a refusal
_LIST = r"\s*(?:ve|ile|veya|hem|hem de)?\s*"


def _clauses(source: str) -> list[tuple[int, int]]:
    spans, start = [], 0
    for mark in re.finditer(_BREAK, source):
        spans.append((start, mark.start()))
        start = mark.end()
    return [(low, high) for low, high in [*spans, (start, len(source))] if source[low:high].strip()]


def _importance(clause: str, found: list[tuple[int, int, str]], index: int) -> int:
    """How much the wish ``found[index]`` matters: "önemli değil" counts only when it is said about this wish."""
    end = found[index][1]
    limit = len(clause)
    for begin, stop, _ in found[index + 1:]:
        if begin >= end and not re.fullmatch(_LIST, clause[end:begin]):
            limit = begin
            break
        end = max(end, stop)  # "adil ve çevreci": what follows is about both
    said = clause[end:limit]
    if cut := re.search(_NEXT_SUBJECT, said):
        said = said[:cut.start()]
    word = clause[found[index][0]:found[index][1]]
    if found[index][2] == "crowds":
        if re.match(r"\s*olsun\b", clause[end:limit]):  # "yoğun saat olsun, fark etmez"
            return 0
    elif re.match(r"\s*(?:(?:olmasini|olmayi|ulasim\w*|olsun|gitmek|gitmeyi) )?(?:istemi\w*|tercih etmi\w*)", clause[end:limit]) and not re.match(rf"{_ALREADY_NEGATIVE}|merdiven(?!siz)", word):
        return 0
    if re.search(UNIMPORTANT, said) or (not re.match(_ALREADY_NEGATIVE, word)
                                        and re.match(r"\s*(?:bir yer )?(?:olmasin|olmasa\w*|olmasini istemi\w*|olabilir|olsa (?:da|de) olur|degil(?!se)\w*|bulusabilir\w*)\b", said)):
        return 0
    before = max((stop for _, stop, _ in found[:index]), default=0)
    if re.fullmatch(_LIST, clause[before:found[index][0]]):
        before = 0
    lead = clause[before:found[index][0]]
    return VERY_IMPORTANT if re.search(STRONG, said) or re.search(STRONG, lead) and not re.search(_VENUE, lead) else IMPORTANT


# People and things that need a step-free way; "yok", "gelmeyecek", "kullanmıyor" right after them mean there is no such need.
_NEEDS_IT = r"tekerlekli|bebek|puset|yurutec|koltuk|engelli (?:arkadas|birey|yakin|kisi)"
_NOBODY = r"\w*(?:\s+(?!var\b)\w+){0,2}?\s+(?:yok\w*|olmayacak\w*|kalmadi|\w+(?<![ae])m[iu]yor\w*|\w+(?<![ae])m[ae]yecek\w*)\b"


def _step_free(clause: str, begin: int, end: int, level: int) -> bool:
    word = clause[begin:end]
    if re.match(r"merdiven\w* cik(?:abil\w*|ar(?:iz|im|lar|iyoruz)?)$", word):  # "merdiven çıkarız"
        return False
    return level > 0 and not (re.match(_NEEDS_IT, word) and re.match(_NOBODY, clause[end:]))


def _is_name(text: str, begin: int, end: int) -> bool:
    """"Adil de gelecek" speaks of a friend."""
    inside = text[:begin].rstrip()
    if text[begin:begin + 1].isupper() and not re.match(r"\W*$|\W+(?:ol|bir?\b|yol|yer|mesafe|sekilde|degil|ve (?:cevre|karbon|esit|ucuz|hizli|yakin|sakin))", folded(text)[end:]):
        return True
    return bool(re.match(r"['’]|\s+(?:(?:de|da)\s+)?gel|\s+(?:bey|abi|hoca|ile)\b", folded(text)[end:])
                or text[begin:begin + 1].isupper() and inside and inside[-1] not in ".!?\n")


def read_wishes(text: str, now: datetime, current: TimeWindow | None = None) -> Wishes:
    wishes, used, source = Wishes(), [], folded(text)
    previous: list[str] = []  # the priorities of the clause before
    for start, stop in _clauses(source):
        clause = source[start:stop]
        found = sorted((match.start(), match.end(), name) for name, pattern in
                       (("fairness", FAIR), ("carbon", GREEN), ("crowds", CROWD), ("step_free", STEP_FREE)) for match in re.finditer(pattern, clause)
                       if not (match[0] == "adil" and (_is_name(text, start + match.start(), start + match.end()) or re.match(r"\s+degil\b(?! \w+ ol)", clause[match.end():]))))
        for index, (begin, end, name) in enumerate(found):
            level = _importance(clause, found, index)
            used.append((start + begin, start + end))
            if name == "crowds":
                wishes.avoid_crowds = level > 0
            elif name == "step_free":
                wishes.step_free = _step_free(clause, begin, end, level)
                if match := re.match(_NOBODY, clause[end:]) if not wishes.step_free else None:
                    used.append((start + end, start + end + match.end()))
            else:
                setattr(wishes, name, level)
        names = {name for _, _, name in found}
        if not names and re.fullmatch(rf"\s*(?:(?:bu|ve|de|da|bizim icin|benim icin|gercekten)\s+)*(?:{STRONG})\s*(?:bu|olsun)?\s*", clause):
            for name in previous:  # "herkes eşit yol gitsin, bu çok önemli"
                if getattr(wishes, name):
                    setattr(wishes, name, VERY_IMPORTANT)
        previous = [name for _, _, name in found if name in ("fairness", "carbon")]
        if "crowds" not in names and (match := re.search(CROWDED_PLACE, clause)):
            wishes.notes.append("Mekânın kalabalık olup olmadığı doğrulanamaz. Toplu taşımada yoğun saatlerden kaçınmak için 'Kalabalık saatlerden kaçın' seçeneğini açabilirsiniz.")
            used.append((start + match.start(), start + match.end()))
        for match in [*re.finditer(UNIMPORTANT, clause), *re.finditer(STRONG, clause)]:  # both cover "çok önemli değil"
            used.append((start + match.start(), start + match.end()))
    _read_time(text, now, current, wishes, used)
    wishes.rest = _unexplained(text, used) if wishes else text
    return wishes


def _unexplained(text: str, used: list[tuple[int, int]]) -> str:
    """Drop the clauses that hold nothing but understood wishes and filler words."""
    masked = list(folded(text))
    for start, end in used:
        masked[start:end] = " " * (end - start)
    masked, kept = "".join(masked), []
    for start, end in _clauses(folded(text)):
        words = re.findall(r"[a-z0-9]+", masked[start:end])
        if any((len(word) > 2 or word.isdigit()) and word not in FILLER for word in words):
            kept.append(text[start:end].strip())
    return ", ".join(kept)


# ----------------------------------------------------------------- when to meet
#
# Every clause is read by itself: which days, parts of the day and hours it names, and whether they are wanted or
# refused ("olmasın", "işim var", "yerine"). A time is only proposed when nothing in its clause was left unread that
# could change it; otherwise the user is asked to choose it in the form.

_CLOCK = r"(?<![\d.,:/])([01]?\d|2[0-4])(?!\d)(?:[:.]([0-5]\d)(?!\d))?"
_UNITS = (r"(?:kisi|cift|kiz|erkek|kadin|ogrenci|arkadas|dakika|dk|puan|yildiz|tl|lira|yas|km|metre|kat|tane|adet|aktarma|durak|mekan|yer|secenek|oneri|cocuk|bebek|gun|hafta|ay|ocak|subat|mart|nisan|"
          r"mayis|haziran|temmuz|agustos|eylul|ekim|kasim|aralik|saat(?!ler))")
_NOT_TIME = rf"(?!\s*{_UNITS})"
_SUFFIX = r"(?:\s*['’]?\s*(?:den|dan|ten|tan|de|da|te|ta|e|a|ye|ya|i|u|yi|yu|si))?"
_FROM, _TO, _OF = r"\s*['’]?\s*(?:den|dan|ten|tan)", r"\s*['’]?\s*(?:ye|ya|e|a)", r"\s*['’]?\s*(?:yi|yu|i|u)"
_BUSY = (r"(?:(?:(?:is|ders|sinav|final|vize|mac|mesai|toplanti|nobet|kurs|spor|dugun|misafir|randevu|dogum gunu)\w*|"
         r"(?!vakt|zaman|arkadas|kardes|araba|fikr|oner|yer)\w+(?:[iuea]m|[iu]m[iu]z)) var\b(?! m[iu])|"
         r"isim cikti|(?!evde|bura|ora)\w+[dt][ae]y[iu][mz]|\w+[dt][ae] olacagi[mz]|mesgul\w*|dolu|calisiyor\w*|calisacag\w*)")
_PAST = r"\bdun\b|\b(?:bulus|gorus|konus|git|gel|otur)(?:m[iu]s)?[dt][iu][km]\b"
# After these a new statement starts even without a comma: "cuma 6'da çıkıyorum 7'de buluşalım".
_EVENT = r"\b(?:var|acik|bit(?:iyor\w*|er)|cik(?:iyor\w*|ar[iu][mz])|(?:basli|kapani|acili|ini|kalki|calisi|geli)yor\w*|konus(?:tum|tuk)|(?:gel|git|bulus|gorus)(?:m[iu]s)?[dt][iu][mk]|yerine|yuzden)\b"
# "Cuma olmasın", "akşama kalmasın", "cuma günü müsait değilim", "cumartesi yerine": the time named before this is refused.
_REFUSED = (r"['’]?\s*(?:(?:gunu|gunleri|saatinde|saatleri|saatlerinde|icin|hic|kesinlikle|pek|bana|bize|bizim|benim|ben|biz|de|da|isten|evden|okuldan|oraya)\s+){0,3}"
            rf"(?:olmadi|olmasin\w*|olmaz(?!sa)\w*|olamaz(?!sa)\w*|olamam|olamayiz|olmayalim|olmayacak|degil(?!se)\w*|haric|disinda|yerine|istem(?:iyor\w*|eyiz|em)|uymaz|uymuyor|"
            rf"(?:uygun|musait) degil(?!se)\w*|kalmasin\w*|kalmayalim|kalama\w*|birakmayalim|bulus(?:mayalim|amam|amayiz)|gelem\w*|gidem\w*|cikam\w*|yetisem\w*|{_BUSY}|yogunu[mz]|doluyu[mz])\b")
_OTHERWISE = r"['’]?\s*(?:(?:gunu|icin|bana|bize|uygun|musait)\s+){0,2}(?:olmaz|olamaz|olmaya?|degil|uymaz)s[ae]\w*"
_TAKEN_TO = r"\s*(?:al|cek|kaydir|tasi|ertele|gecir)\w*"
_JOINED = r"(?:\s|['’]|\b(?:ve|veya|ya da|ile|gunu|gunleri|de|da|hem|ne)\b)*"
_AGREES = r"\b(?:bulus\w*|olsun|olur|olabilir\w*|uygun\w*|musait\w*|uyar|gelir\w*|geliyor(?:um|uz)|gelecegi[mz]|gelebilir\w*|bos(?:um|uz)|rahat\w*|gorus(?!mem)\w*|toplan(?!ti)\w*|(?!final|hal)\w+[ae]lim)\b"
# Words that may change the meaning of a time next to them. Left unread, they make it unsure.
_UNSURE = (rf"\b(?:ceyrek|bucuk\w*|erken\w*|gec|geri|ileri|once|oncesi\w*|oncesinde|sonrasi\w*|sonraki|itibaren|kadar|yerine|iptal\w*|trenim\w*|ucagim\w*|dersten|sinavdan|toplantidan|"
           rf"hafta ici|(?!ondan|bundan)\w+[dt][ae]n sonra|kalkiyor\w*|kalkacak\w*|basliyor\w*|bitiyor\w*|bitecek\w*|donme\w*|{_BUSY})\b|\d")
_DENIES = r"\b(?:\w+m[iu]yor\w*|\w+m[ae]z\w*|(?!tamam|hamam)\w+m[ae]m|\w+m[ae]y(?:iz|acag\w*|eceg\w*|acak\w*|ecek\w*)|degil\w*|yok\w*|imkans\w*|olacagi[mz]\w*)\b"
_ONES = {"dokuz": 9, "sekiz": 8, "yedi": 7, "alti": 6, "bes": 5, "dort": 4, "uc": 3, "iki": 2, "bir": 1}
_NUMBERS = {**{f"yirmi {word}": 20 + value for word, value in _ONES.items() if value <= 3}, "yirmi": 20,
            **{f"on{gap}{word}": 10 + value for gap in (" ", "") for word, value in _ONES.items()}, "on": 10, **_ONES}
_CASE = r"(?:d[ae]n?|t[ae]n?|y[ae]|[ae])"

# A bare number or number word ("cumartesi 7", "akşam yedi") is an hour only when nothing countable follows ("akşam bir kahve", "akşam 2 film").
_HOUR_ENDS = (r"(?=\s*(?:$|[,.;!?\n)/](?!\d)|(?:gibi|civar\w*|sular\w*|falan|olsun|olur\w*|olabilir|uygun|uyar|iyi|diyelim|diyorum|yapalim|yapsak|nasil|kahvalti\w*|brunch|m[iu]|"
              r"bulus\w*|gorus\w*|toplan\w*|ne ders\w*|aras\w*|saat\w*|al|als[ae]k|cek|cekse?k|\w+[ae]lim)\b))")

# A change of the meeting that is told to be chosen in the form.
_MOVES = (r"\b(?:\d+|bir|iki|uc|yarim|bucuk) (?:saat|gun|hafta|ay) (?:sonra\w*|once\w*|one|ileri\w*|geri\w*|gec|erken\w*|ertele\w*)\b|\bertesi gun\w*|\bertele\w*|"
          r"\d\s*['’]?\s*(?:ye|ya|e|a) (?:al|cek|kaydir)\w*")

NO_DAY = "Gün belirtilmediği için buluşma saati ayarlanmadı; günü yazın veya formdan seçin."
WHICH_DAY = "Buluşma günü anlaşılamadı; günü yazın veya formdan seçin."
WHICH_TIME = "Buluşma saati anlaşılamadı; başlangıç ve bitiş olarak yazın, örneğin 14:00-18:00."
UNSURE = "Buluşma zamanı tam anlaşılamadı; günü ve saati formdan seçin."
AFTER_MIDNIGHT = "Gece yarısı ve sonrası için günü ve saati formdan seçin."

Span = tuple[int, int]


@dataclass
class _Clause:
    span: Span
    days: list[tuple[date, bool]] = field(default_factory=list)  # wanted; True: a weekday name, which may mean next week
    half_days: list[date] = field(default_factory=list)  # only a part of that day was refused
    parts: list[tuple[str, str]] = field(default_factory=list)
    not_parts: list[tuple[str, str]] = field(default_factory=list)
    refuses_day: bool = False
    bare: bool = False  # nothing but a day: "cuma, cumartesi olmasın"
    unsure: bool = False  # something unread could change the time
    vague: bool = False  # unread words and no "olsun", "buluşalım"
    start: str | None = None
    end: str | None = None
    late: bool = False
    used: list[Span] = field(default_factory=list)
    anchors: set[int] = field(default_factory=set)  # where the names of parts of the day end
    day_ends: set[int] = field(default_factory=set)
    agrees: bool = False  # "olsun", "buluşalım"
    busy_days: list[tuple[date, bool]] = field(default_factory=list)  # "yarın iş var, akşam olur"
    busy: bool = False  # the time was refused because of something else


def _with_digits(source: str) -> str:
    """"akşam yedide" -> "akşam 7  'de", keeping the length so that positions still fit the text."""
    names = "|".join(_NUMBERS)

    def digits(word: str, case: str) -> str:
        number = str(_NUMBERS[word])
        gap = len(word) - len(number)
        return number + (" " * (gap - 1) + "'" if gap and case else " " * gap) + case

    def single(match: re.Match) -> str:
        lead, word, case, half = match[1] or "", match[2], match[3] or "", match[4]
        if not lead and not half and (word in {"on", "bir", "yirmi"} or not case):  # "ondan sonra", "bir de": not an hour
            return match[0]
        if lead and not lead.startswith("saat") and not half and not case and (word == "bir" or not re.match(_HOUR_ENDS, match.string[match.end():])):
            return match[0]  # "akşam bir kahve içelim"
        return lead + digits(word, case) + (half or "")

    source = re.sub(rf"(\b(?:{_ANY_DAY}|yarin|bugun)\w* (?:gunu )?)(bir|on)(d[ae])\b{_HOUR_ENDS}", lambda m: m[1] + digits(m[2], m[3]), source)  # "yarın birde"
    between = re.compile(rf"\b({names})({_CASE})?( (?:ile|ila|ve) )({names})({_CASE})?(?= aras)")
    source = between.sub(lambda m: digits(m[1], m[2] or "") + m[3] + digits(m[4], m[5] or ""), source)
    pair = re.compile(rf"\b({names}) ({names})(?= (?:gibi|civar|sular|aras))")  # "beş altı gibi"
    source = pair.sub(lambda m: m[0] if f"{m[1]} {m[2]}" in _NUMBERS else digits(m[1], "") + " " + digits(m[2], ""), source)
    source = re.sub(rf"\b({names})(?= (?:gibi|civar|sular))", lambda m: digits(m[1], ""), source)
    return re.sub(rf"((?:\bsaat\w* |\b(?:aksam|sabah|ogle|gece)\w* ))?\b({names})({_CASE})?\b(?:( bucuk(?:t[ae]|ta\w*)?\b)(?!\s*{_UNITS})|(?!\s*(?:{_UNITS}|bin|yuz|bucuk)))",
                  single, source)


def _statements(source: str, today: date) -> list[Span]:
    """Clauses, also cut where friends leave out the comma: "cuma annemler geliyor cumartesi buluşalım"."""
    spans = []
    for low, high in _clauses(source):
        text, cuts = source[low:high], {0, high - low}
        names = sorted(span for _, _, span in _named_days(text, today))
        for (_, stop), (begin, _) in zip(names, names[1:]):
            between = re.sub("|".join(name for name, _, _ in PARTS), " ", text[stop:begin])
            if re.search(r"\b(?!veya|yada|hem|gunu|gunleri|icin|ile)[a-z]{3,}", between) and not re.search(rf"^\s*(?:sonraki|onceki)|\b(?:veya|ya ?da|ve|ile)\s*$|{_OTHERWISE}", between):
                cuts.add(begin)
        for match in re.finditer(rf"{_EVENT}|\b{_BUSY}\b", text):
            hour = re.search(r"\d", text[:match.start()]) and re.search(r"\d", text[match.end():])
            if hour or names and names[0][0] >= match.end() and re.search(r"[a-z]{3,}|\d", text[names[-1][1]:]):
                cuts.add(match.end())
        if names and (match := re.search(r"\b\w+(?:m[iu]yor\w*|m[ae]zs[ae])\b", text[:names[0][0]])):  # "yağmur yağmazsa pazar 2'de"
            cuts.add(match.end())
        ordered = sorted(cuts)
        spans += [(low + begin, low + end) for begin, end in zip(ordered, ordered[1:]) if text[begin:end].strip()]
    return spans


def _blank(source: str, spans) -> str:
    for low, high in spans:
        source = source[:low] + " " * (high - low) + source[high:]
    return source


def _read_time(text: str, now: datetime, current: TimeWindow | None, wishes: Wishes, used: list) -> None:
    source = folded(text)
    # "Kişi 2", "puanı 4-5 arası" and "yaşları 20-24" are no hours.
    source = _with_digits(re.sub(rf"\b((?:\d+|{'|'.join(_NUMBERS)}) kisi\b)|\bkisi \d+|\b(?:puan|yildiz|yas|fiyat|butce|ucret|kisi basi|mesafe)\w*(?: (?!saat)[a-z]+)? \d[\d.,]*(?:\s*(?:-|–|ile|ila|ve)\s*\d[\d.,]*)?",
                                 lambda match: match[0] if match[1] else " " * len(match[0]), source))
    source = re.sub(r"(?<=\bsaat):|(?<=\bsaati):", " ", source)  # "Saat:19.00"
    source = re.sub(r"(?<=\d),(?=[0-5]\d\b)", ".", source)  # "7,30'da"
    dropped = [match.span() for match in re.finditer(rf"(?<![\d.:,])(?:saat )?(?:[01]?\d|2[0-3])(?:[:.][0-5]\d)?{_SUFFIX}\s+(?:(?:bana|bize|cok|biraz)\s+)*(?:degil|olmaz|erken|gec)\s+(?=(?:saat )?\d)", source)]
    source = _blank(source, dropped)
    dropped += [match.span() for match in re.finditer(r"(?<![\d.:,])(?:saat )?(?:[01]?\d|2[0-3])(?:[:.][0-5]\d)?\s+yerine\b(?=\s+(?:saat )?\d)", source)]  # the old hour in "8 yerine 7"
    source = re.sub(r"\b[mtf]\d{1,2}[ab]?\b(?! ?saat)|\b\d{2,3}[bcfghkt]\b|\b7/24\b|\b24 saat\b|\b\d{1,2}\.? ?(?=(?:levent|kopru|kat|cadde|sokak)(?!il)[a-z]*\b)",
                    lambda match: " " * len(match[0]), source)
    free = re.search(r"(?<!gecen )\b(saat|zaman|gun)\w* (?:hic )?(?:fark ?etmez|onemli degil)|ne zaman olursa olsun|saat kac olursa olsun", source)
    if free:
        source = _blank(source, [free.span()])
    clauses = [_read_names(source, span, now.date()) for span in _statements(source, now.date())]
    for clause, following in zip(clauses, clauses[1:]):
        if clause.bare and following.refuses_day and not following.days:
            clause.days, clause.refuses_day = [], True
    if re.search(r"\bhafta ?sonu", source) and (named := [day for clause in clauses for day, weekday in clause.days if weekday]):  # "hafta sonu, pazar daha iyi"
        for clause in clauses:
            clause.days = [(day, weekday) for day, weekday in clause.days if weekday or not any(day <= other <= day + timedelta(days=1) for other in named)]
    wanted_parts = [part for clause in clauses for part in clause.parts]
    for clause in clauses:
        _read_hours(source, clause, clause.parts or wanted_parts, bool(re.search(r"\bkahvalti", source)))
        _judge(source, clause, [*used, *([free.span()] if free else [])])
    if free and not any(clause.days or clause.half_days for clause in clauses) or free and free[1] == "gun":
        wishes.any_time = True
        used.append(free.span())
        return

    timed = [clause for clause in clauses if clause.start or clause.end or clause.late]
    if not wanted_parts and not timed and not any(c.days or c.half_days or c.refuses_day or c.not_parts for c in clauses):
        if re.search(_MOVES, source):  # "1 saat geç olsun": not read, so say it
            wishes.notes.append(UNSURE)
        return
    sure = [clause for clause in clauses if not clause.unsure]
    # The day: wanted ones first, those next to unread words last. "Cuma 8'e kadar mesai var, cumartesi 5'te buluşalım": Saturday.
    meeting = any(clause.agrees and clause.days for clause in sure)
    taken = [meeting and not clause.agrees and bool(re.search(rf"{_EVENT}|\b{_BUSY}\b", source[slice(*clause.span)])) for clause in sure]
    ranked = sorted((clause.vague, clause.vague and not clause.start, taken[index], index, position, day) for index, clause in enumerate(sure) for position, day in enumerate(clause.days))
    chosen = [day for vague, *_, day in ranked if vague == ranked[0][0]] if ranked else []
    ours = [clause for clause in sure if clause.agrees or clause.parts or clause.start or clause.end]
    chosen = chosen or [(day, False) for clause in sure for day in clause.half_days if ours or not clause.busy]
    if not chosen and any((clause.parts or clause.start) and clause.agrees and not clause.vague for clause in sure):
        chosen = [day for clause in clauses for day in clause.busy_days]
    if not chosen and any(not clause.vague and (clause.start or clause.end) for clause in sure):  # "cuma 5'te toplantım var, 8'de buluşalım"
        chosen = [day for clause in clauses if clause.unsure for day in clause.days]
    if not chosen and any(clause.unsure and (clause.days or clause.half_days) for clause in clauses):
        wishes.notes.append(UNSURE)
        return
    if not chosen and (any(clause.refuses_day for clause in clauses) or re.search(r"\b(?:haftaya|gelecek|onumuzdeki|obur|ertesi|hafta ici|ayin|sonraya)\b", source)):
        wishes.notes.append(WHICH_DAY)
        return
    if not chosen and not any(clause.parts or clause.not_parts or clause in timed for clause in sure):
        wishes.notes.append(UNSURE if current else NO_DAY)
        return
    if any(clause.late for clause in sure):
        wishes.notes.append(AFTER_MIDNIGHT)
        return
    wishes.unread_time = ", ".join(text[slice(*clause.span)].strip() for clause in clauses if clause.unsure or clause.vague and (clause.days or clause in timed))
    if not chosen and current is None:
        wishes.notes.append(NO_DAY)
        return
    if chosen and any(clause.unsure and clause.agrees and clause.days and (clause.start or re.search(r"\d", source[slice(*clause.span)])) for clause in clauses) \
            and all(clause.vague for clause in sure if clause.days):
        wishes.notes.append(UNSURE)
        return
    hours = [clause for clause in sure if clause.start]
    if hours and all(clause.vague for clause in hours) and any(clause.unsure and clause.agrees and clause.start for clause in clauses):
        wishes.notes.append(UNSURE)  # the hour that was read belongs to something else
        return
    day, weekday = chosen[0] if chosen else (date.fromisoformat(current.date), False)
    others = sorted({other for other, _ in chosen} - {day})
    window = _window(day, sure, current if not free else None)
    if window is None:
        wishes.notes.append(WHICH_TIME)
        return
    used.extend(dropped)
    for clause in sure:
        used.extend(clause.used)
    if free:
        used.append(free.span())
    if weekday and day == now.date() and TimeWindow.minutes(window[1]) <= now.hour * 60 + now.minute:
        day += timedelta(days=7)  # "salı sabah 10'da", said on a Tuesday afternoon
    if others:
        wishes.notes.append(f"Birden fazla gün yazdınız; {day.day} {_MONTH_NAMES[day.month - 1]} {_DAY_NAMES[day.weekday()]} alındı. Diğer gün için ayrıca arayın.")
    start, end = window
    step = 30 if TimeWindow.minutes(end) - TimeWindow.minutes(start) <= 8 * 60 else 60
    wishes.time_window = TimeWindow(date=day.isoformat(), start=start, end=end, step_minutes=step)


_DAY_NAMES = ("Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi", "Pazar")
_MONTH_NAMES = ("Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık")


def _window(day: date, clauses: list[_Clause], current: TimeWindow | None) -> tuple[str, str] | None:
    """The hours all clauses agree on; None when they do not fit together."""
    minutes = TimeWindow.minutes
    own = [clause for clause in clauses if day in [item for item, _ in clause.days] + clause.half_days]
    if own and not own[0].bare:  # "cuma akşam annemler geliyor, cumartesi buluşalım": Friday evening says nothing about Saturday
        clauses = [clause for clause in clauses if clause in own or not (clause.days or clause.half_days)]
    # "film 9'da, 7'de buluşalım": our own hour first; "6'dan sonra müsaitim, 7'de buluşalım": one time before an open end.
    spoken = sorted(clauses, key=lambda clause: (clause.vague, not clause.agrees, not (clause.start and clause.end)))
    first = next((clause for clause in spoken if clause.start), None)
    start = first and first.start
    end = first and first.end or next((clause.end for clause in spoken if clause.end and not clause.start), None)
    parts = [part for clause in clauses for part in clause.parts]
    # "cuma akşamı olmasın, cumartesi olsun" says nothing about Saturday evening.
    refused = [part for clause in clauses for part in clause.not_parts
               if part not in parts and (not clause.half_days or day in clause.half_days)]
    part = None
    if parts:  # "akşam iş çıkışı": what the names have in common, else the first one
        low, high = max(low for low, _ in parts), min(high for _, high in parts)
        part = (low, high) if minutes(low) < minutes(high) else parts[0]
    if start is None and end is None:
        if part:
            return part
        base = (current.start, current.end) if current else ALL_DAY
        if refused:
            evening, morning = [low for low, _ in refused if low >= "16:00"], [high for low, high in refused if low == "09:00"]
            if len(evening) + len(morning) < len(refused):  # "öğlen olmasın": before or after?
                return None
            base = ALL_DAY
            base = (max([base[0], *morning]), min([base[1], *evening]))
        return base if base[0] < base[1] else None
    if start is None:  # only a latest time
        start = part[0] if part and minutes(part[0]) < minutes(end) else f"{max(8, int(end[:2]) - 5):02d}:00"
    if end is None:  # only an earliest time
        end = part[1] if part and minutes(part[1]) - minutes(start) >= 120 else "23:59" if start >= "23:00" else f"{min(23, int(start[:2]) + 5):02d}:{'30' if start >= '18' else '00'}"
    return (start, end) if minutes(end) > minutes(start) else None


def _read_names(source: str, span: Span, today: date) -> _Clause:
    """The days and parts of the day a clause names, wanted or refused."""
    clause, text = _Clause(span), source[span[0]:span[1]]
    names = [(low, high, "day", (day, weekday)) for day, weekday, (low, high) in _named_days(text, today)]
    without_days = _blank(text, [(low, high) for low, high, _, _ in names])
    pattern = re.compile("|".join(rf"(\b(?:{name})\b)" for name, _, _ in PARTS))
    for match in pattern.finditer(without_days):
        if match[0] == "gece" and re.search(r"(?:\d|ceyrek|bes|on|yirmi)\s+$", text[:match.start()]):
            continue  # "5'i çeyrek geçe"
        names.append((match.start(), match.end(), "part", PARTS[match.lastindex - 1][1:]))
    names.sort()
    shift = lambda low, high: (span[0] + low, span[0] + high)
    index = 0
    while index < len(names):
        group = [names[index]]
        while index + 1 < len(names) and re.fullmatch(_JOINED, text[group[-1][1]:names[index + 1][0]]):
            index += 1
            group.append(names[index])
        index += 1
        tail = text[group[-1][1]:]
        # "cumartesiden pazara alalım", "akşamı öğlene çekelim"
        if len(group) == 2 and group[0][2] == group[1][2] and re.search(r"(?:[dt][ae]n|y?[iu])$", text[group[0][0]:group[0][1]]) and (moved := re.match(_TAKEN_TO, tail)):
            clause.used += [shift(*group[0][:2]), shift(group[1][1], group[1][1] + moved.end())]
            clause.refuses_day |= group[0][2] == "day"
            group = group[1:]
            tail = ""
        refused = re.match(_REFUSED, tail)
        days, parts = ([value for _, _, kind, value in group if kind == wanted] for wanted in ("day", "part"))
        clause.used += [shift(low, high) for low, high, _, _ in group]
        clause.anchors |= {span[0] + high for _, high, kind, _ in group if kind == "part"}
        clause.day_ends |= {span[0] + high for _, high, kind, _ in group if kind == "day"}
        if group[-1][2] == "day" and re.search(r"[dt][ae]n$", text[slice(*group[-1][:2])]) and re.match(r"\s*sonra", tail):
            clause.unsure = True  # "cumadan sonra": some later day
        if refused:
            clause.used.append(shift(group[-1][1], group[-1][1] + refused.end()))
            clause.not_parts += parts
            clause.busy |= bool(re.search(_BUSY, refused[0]))
            if parts:
                clause.half_days += [day for day, _ in days]
            elif days:
                clause.refuses_day = True
                clause.busy_days += days if re.search(_BUSY, refused[0]) else []
            continue
        clause.days += days
        clause.parts += parts
        if otherwise := re.match(_OTHERWISE, tail):  # "cumartesi olmazsa pazar": the first choice counts
            clause.used.append(shift(group[-1][1], group[-1][1] + otherwise.end()))
            for low, high, kind, value in names[index:]:
                if kind == "day" and value not in clause.days:
                    clause.days.append(value)  # told as the other day
                clause.used.append(shift(low, high))
            break
    clause.bare = bool(clause.days) and not clause.parts and not _blank(source, clause.used)[span[0]:span[1]].strip()
    return clause


def _named_days(source: str, today: date):
    """``(day, is a weekday name, span)``; no two overlap."""
    taken: list[Span] = []
    for day, weekday, span in _all_days(source, today):
        if all(span[1] <= low or high <= span[0] for low, high in taken):
            taken.append(span)
            yield day, weekday, span


def _all_days(source: str, today: date):
    after = lambda days: today + timedelta(days=days)
    for match in re.finditer(r"\b(?:haftaya|gelecek hafta) (bu ?gun|yarin)\w*", source):
        yield after(7 if match[1] != "yarin" else 8), False, match.span()
    for match in re.finditer(r"\b(?:obur gun|yarindan sonra(?:ki gun)?)\b", source):
        yield after(2), False, match.span()
    for match in re.finditer(r"\b(?:bugun|bgn)\b|\bbu(?= (?:aksam|gece|ogle|sabah))", source):  # "bu akşam" also names the evening
        yield today, False, match.span()
    for match in re.finditer(r"\b(?:yarin\w*|yarn|yrn)\b", source):
        yield after(1), False, match.span()
    for match in re.finditer(r"\byilbasi\w*", source):
        yield date(today.year, 12, 31), False, match.span()
    for match in re.finditer(rf"\b(\d{{1,2}}) ({'|'.join(MONTHS)})\w*(?: (20\d\d))?", source):
        if day := _calendar_day(today, match[1], MONTHS.index(match[2]) + 1, match[3]):
            yield day, False, match.span()
    for match in re.finditer(r"(?<![\d.:/-])(\d{1,2})([./-])(\d{1,2})(?:\2((?:20)?\d\d))?(?![\d:/-])", source):
        if match[2] == "-" and not match[4]:  # "14-17": hours
            continue
        clocklike = match[2] == "." and not match[4] and int(match[1]) < 24 and (match[3] in {"05", "10"} or len(match[3]) < 2)
        said_as_hour = re.search(r"\bsaat\w* $", source[:match.start()])
        if not clocklike and not said_as_hour and (day := _calendar_day(today, match[1], int(match[3]), match[4])):
            yield day, False, match.span()
    for match in re.finditer(r"(?:\bayin |(?<![\d.:/])(?=\d{1,2}\s*['’]?\s*s?[iu]nd[ae]\b))(\d{1,2})\s*['’]?\s*(?:s?[iu](?:n[a-z]*)?|[a-z]{1,4})?\b", source):
        for months in range(3):
            month = (today.month - 1 + months) % 12 + 1
            day = _calendar_day(today, match[1], month, str(today.year + (today.month - 1 + months) // 12))
            if day and day >= today:
                yield day, False, match.span()
                break
    for match in re.finditer(rf"\b(\d|bir|iki|uc|dort) hafta sonra(?:ki)? ({'|'.join(sorted(DAYS, key=len, reverse=True))})\w*", source):
        weeks = int(match[1]) if match[1].isdigit() else _ONES[match[1]]
        yield after(7 * weeks - today.weekday() + DAYS.index(match[2])), False, match.span()
    next_week = r"(?:(haftaya|gelecek hafta|onumuzdeki hafta|obur hafta) )?"
    ending = r"(?:['’]?(?:ye|ya|yi|e|a|i|den|dan|nden|de|da|leri|lari|si|sine|sinde|sinden|nin))?"
    for match in re.finditer(rf"\b{next_week}(?:(bu|onumuzdeki|gelecek|obur) )?({_ANY_DAY}){ending}\b", source):
        weekday = next(index for index, forms in enumerate(_DAY_FORMS) if re.fullmatch(forms, match[3]))
        days = 7 - today.weekday() + weekday if match[1] else (weekday - today.weekday()) % 7  # "haftaya cuma": in the next calendar week
        days += 7 if match[2] == "obur" and not match[1] else 0  # the one after next
        yield after(days or (7 if match[2] in {"onumuzdeki", "gelecek"} else 0)), not match[1] and match[2] != "bu", match.span()
    for match in re.finditer(rf"\b{next_week}(?:(bu|onumuzdeki|gelecek|obur) )?hafta ?sonu\w*", source):
        later = match[1] or match[2] in {"gelecek", "obur"}
        yield after(12 - today.weekday() if later else max(0, 5 - today.weekday())), False, match.span()


def _calendar_day(today: date, day: str, month: int, year: str | None) -> date | None:
    try:
        found = date(int(year) % 100 + 2000 if year else today.year, month, int(day))
        return found if year or found >= today else date(today.year + 1, month, int(day))
    except ValueError:
        return None


def _read_hours(source: str, clause: _Clause, parts: list[tuple[str, str]], breakfast: bool) -> None:
    """Fills start and end; ``late`` when the meeting would be after midnight."""
    low, high = clause.span
    text = " " * low + _blank(source[:high], clause.used)[low:high]
    morning = breakfast or any(end == "12:00" for _, end in parts)
    evening = not morning and any(start >= "13:00" for start, _ in parts)
    dark = not morning and any(end >= "21:00" and start >= "17:00" for start, end in parts)
    night = any(start == "20:00" for start, _ in parts)

    def clock(hour: str, minute: str | None = None, after: int = 0, literal: bool = False) -> str:
        value = int(hour)
        if value == 24 or value == 0 and after >= 12 or dark and value == 12 or dark and value <= 5 and after:  # midnight ends the day
            clause.late |= after < 12
            return "23:59"
        if night and value <= 5:
            clause.late = True
        # Friends meet at "5'te" or "8'de" in the afternoon or evening, unless the morning was named or the hour is written in full.
        if literal:
            pass
        elif len(hour) < 2 and (not morning or value < 5) or dark and 5 <= value < 12 or evening and value < 8 or value < 12 and after > value and value + 12 > after:
            value += 12
        return f"{value:02d}:{minute or '00'}"

    half = lambda match, name: "30" if match.groupdict().get(name) else None
    part_of = lambda match, name: (match[name], match[f"{name}m"] or half(match, f"{name}h"))
    number = lambda name: _CLOCK.replace("([01]", f"(?P<{name}>[01]", 1).replace("([0-5]", f"(?P<{name}m>[0-5]", 1) + rf"(?:\s*(?P<{name}h>bucu[kg])\w*?)?"
    a, b, sep = number("a"), number("b"), r"\s*(?:-|–|ile|ila|ve|)\s*"

    def search(*patterns: str) -> re.Match | None:
        return next((match for pattern in patterns if (match := re.search(pattern, text))), None)

    if match := search(rf"(?:saat )?{a}(?:{_FROM}|{_OF})\s+{b}{_TO}{_TAKEN_TO}"):  # "14:00'ten 16:00'ya alalım"
        clause.start = clock(*part_of(match, "b"))
        clause.end = _later(clause.start, 15)
        clause.used.append(match.span())
        return
    match = search(rf"(?:saat(?:ler)?\w* )?{a}{_SUFFIX}{sep}{b}{_NOT_TIME}{_SUFFIX}\s+(?:saat\w* )?aras\w*",
                   rf"(?:saat )?{a}{_FROM}\s+{b}{_TO}\b(?:\s+kadar)?",
                   rf"(?:saat\w* )?{a}\s*(?:-|–)\s*{b}{_NOT_TIME}(?:{_SUFFIX}\b)(?:\s+(?:gibi|civar\w*|sular\w*))?",
                   rf"(?:saat )?{a}\s+{b}{_NOT_TIME}\s+(?:gibi|civar\w*|sular\w*)")
    if match and not re.match(_REFUSED, text[match.end():]):
        first, second = part_of(match, "a"), part_of(match, "b")
        clause.start = clock(*first)
        clause.end = clock(*second, int(clause.start[:2]))
        if clause.end <= clause.start:  # "9-12 arası"
            clause.start = clock(*first, literal=True)
        clause.used.append(match.span())
        return
    # "6'dan önce olmasın" and "5'e kadar dersim var" set the earliest time, "10'dan sonra olmasın" the latest.
    for pattern, latest in ((rf"(?:saat )?{a}{_FROM}\s+(?:sonra\w*|itibaren)|(?:saat )?{a.replace('<a', '<c')}\s*sonrasi\w*|en erken\s+(?:saat )?{b}{_NOT_TIME}{_SUFFIX}\b", False),
                            (rf"en gec\s+(?:saat )?{a}{_NOT_TIME}{_SUFFIX}\b|(?:saat )?{b}(?:{_FROM}\s+once\w*|{_TO}\s+kadar)|(?:saat )?{a.replace('<a', '<c')}{_OF}\s+gecmesin", True)):
        if not (match := search(pattern)):
            continue
        name = next(name for name in "abc" if match.groupdict().get(name))
        refused = re.match(_REFUSED, text[match.end():])
        clause.used.append((match.start(), match.end() + (refused.end() if refused else 0)))
        if latest == bool(refused):
            clause.start = clause.start or clock(*part_of(match, name))
        else:
            clause.end = clause.end or clock(*part_of(match, name), int(clause.start[:2]) if clause.start else 12 if dark or refused else 0)
    if clause.start or clause.end:
        return
    for match in re.finditer(rf"(?:saat )?{a}(?:{_TO}\s+(?P<to>ceyrek|\d\d?)\s+(?:kala|var)|{_OF}\s+(?P<past>ceyrek|\d\d?)\s+gec(?:e|iyor|erken))\b", text):
        step = match["to"] or match["past"]
        minutes = (15 if step == "ceyrek" else int(step)) * (-1 if match["to"] else 1)
        clause.start = _later(clock(match["a"]), minutes)
        clause.end = _later(clause.start, 15)
        clause.used.append(match.span())
        return
    approx = r"(?:\s*(?P<near>gibi|civar\w*|sular\w*))?"
    for pattern in (rf"\bsaat {a}{_NOT_TIME}{_SUFFIX}\b{approx}",
                    rf"(?<![\d.:/])(?P<a>[01]?\d|2[0-4])[:.](?P<am>[0-5]\d)(?P<ah>)(?![\d.])(?:\s*['’]?\s*(?:de|da|te|ta|e|a|ye|ya|i|u|yi|yu)\b)?{approx}",
                    rf"{a}{_NOT_TIME}{_SUFFIX}\b{approx}",
                    rf"(?<![\d.,:/])(?P<a>[01]?\d|2[0-4])(?P<am>)\s*(?P<ah>bucuk)\w*{approx}",
                    rf"(?<![\d.,:/])(?P<a>[01]?\d|2[0-4])(?P<am>)(?P<ah>)(?:\s*['’]\s*(?:de|da|te|ta)|\s?(?:de|da|te|ta)|\s+(?=gibi|civar)){approx}\b"):
        for match in re.finditer(pattern, text):
            if pattern.startswith("(?<![\\d.,:/])([01]") or pattern.startswith(a):  # a bare number is an hour only right after "akşam"
                follows = lambda ends: any(not source[end:match.start()].strip() for end in ends if end <= match.start())
                ends = re.match(_HOUR_ENDS, text[match.end():])
                if follows(clause.anchors):
                    at = clock(*part_of(match, "a"))
                    if not ends and parts and not _later(parts[0][0], -120) <= at <= _later(parts[0][1], 90):  # "akşam 2 film izleyelim"
                        continue
                elif not ends or not (follows(clause.day_ends) or not source[low:match.start()].strip() and (text[match.end():].strip(" ,.") or re.search(r"\byerine\s*$", source[:low]))):  # "cumartesi 7", "7 olsun", "8 yerine 7"
                    continue
            if refused := re.match(_REFUSED, text[match.end():]):
                clause.used.append((match.start(), match.end() + refused.end()))
                clause.unsure |= bool(re.search(_BUSY, refused[0]))  # "20:00'de maç var": before or after it?
                continue
            at = clock(*part_of(match, "a"))
            clause.used.append(match.span())
            if done := re.match(r"\s*(?:bit(?:sin|meli|iri|er)\w*|kalk\w*|dagil\w*|ayril\w*)", text[match.end():]):  # "9'da bitsin"
                clause.used.append((match.end(), match.end() + done.end()))
                clause.end = clock(*part_of(match, "a"), 0 if morning else 12)
                return
            clause.start, clause.end = (_later(at, -30), _later(at, 30)) if match["near"] else (at, _later(at, 15))  # one time: only that slot
            return


def _later(time: str, minutes: int) -> str:
    total = max(0, min(23 * 60 + 59, TimeWindow.minutes(time) + minutes))
    return f"{total // 60:02d}:{total % 60:02d}"


def _judge(source: str, clause: _Clause, used: list[Span]) -> None:
    """Is anything left in the clause that could change what was read?"""
    low, high = clause.span
    if late := re.search(r"(?:\bgece )?(?:\bcok )?\b(gec|erken)(?: saat\w*)? (?:olmasin|kalmasin|kalmayalim|bitmesin)", source[low:high]):
        clause.used.append((low + late.start(), low + late.end()))  # the usual hours are neither
        if late[0].startswith("gece "):
            clause.parts = [part for part in clause.parts if part[0] != "20:00"]
    left = _blank(source, [*clause.used, *used])[low:high]
    left = re.sub(rf"(?:\d[\d.,-]*|\b(?:{'|'.join(_NUMBERS)}))\s*{_UNITS}\w*(?: olaca\w*)?", " ", left)
    named = clause.days or clause.half_days or clause.parts or clause.not_parts or clause.start or clause.end
    if not named:
        return
    if clause.start and clause.end:  # "erken buluşalım 6 gibi": the hour is said
        left = re.sub(r"\berken (?=olsun|bulus|gorus|toplan)", " ", left)
    until = re.search(_AGREES, left)
    clause.agrees = bool(until)
    clause.unsure |= bool(re.search(_PAST, left))
    if (clause.start or clause.end) and not until and re.search(r"\b\w+(?:yor[iu]m|yoruz|[dt][ae]y[iu][mz]|[ae]c[ae]g[iu][mz])\b", left):
        clause.unsure = True  # "cumartesi 4'e kadar uyuyorum": is that our time?
    clause.unsure |= bool(re.search(_UNSURE, left) or re.search(_DENIES, left[:until.start()] if until else left))
    words = [word for word in re.findall(r"[a-z]{3,}", left) if word not in FILLER]
    clause.vague = bool(words) and not until
