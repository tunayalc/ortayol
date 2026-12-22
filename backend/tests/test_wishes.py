"""Turkish wishes read by fixed rules: priorities, access and the meeting time."""
import asyncio
from datetime import datetime

import pytest

from app.schemas import MobilityPreferences, PreferenceInterpretRequest, TimeWindow
from app.services import preference_interpreter, transit_service
from app.services.wishes import read_wishes

NOW = datetime(2026, 12, 22, 15, 0)  # a Tuesday


@pytest.mark.parametrize("text, expected", [
    ("herkes eşit yol gitsin", {"fairness": 30}),
    ("Kimse çok uzağa gitmesin", {"fairness": 30}),
    ("adil olması çok önemli", {"fairness": 50}),
    ("adalet önemli değil", {"fairness": 0}),
    ("Çevreci olsun", {"carbon": 30}),
    ("karbon çok önemli, adil olsun", {"carbon": 50, "fairness": 30}),
    ("kalabalık saatlerden kaçınalım", {"avoid_crowds": True}),
    ("metro çok kalabalık olmasın", {"avoid_crowds": True}),
    ("Kalabalık saatler fark etmez", {"avoid_crowds": False}),
    ("basamaksız olsun", {"step_free": True}),
    ("annem merdiven çıkamıyor", {"step_free": True}),
    ("tekerlekli sandalye kullanan yok", {"step_free": False}),
])
def test_priorities(text, expected):
    wishes = read_wishes(text, NOW)
    found = {name: getattr(wishes, name) for name in ("fairness", "carbon", "avoid_crowds", "step_free") if getattr(wishes, name) is not None}
    assert found == expected and wishes.rest == ""


@pytest.mark.parametrize("text, day, start, end", [
    ("Cumartesi öğleden sonra buluşalım", "2026-12-26", "13:00", "18:00"),
    ("yarın akşam 7'de", "2026-12-23", "19:00", "19:15"),
    ("cuma 18:30 gibi", "2026-12-25", "18:00", "19:00"),
    ("pazar 14-18 arası", "2026-12-27", "14:00", "18:00"),
    ("haftaya cumartesi 2'den sonra", "2027-01-02", "14:00", "19:00"),
    ("3 Ocak saat 5 buçukta", "2027-01-03", "17:30", "17:45"),
    ("cumartesi sabah 9 ile 11 arası", "2026-12-26", "09:00", "11:00"),
    ("Pazar günü en geç 17:00", "2026-12-27", "12:00", "17:00"),
    ("hafta sonu", "2026-12-26", "10:00", "21:00"),
])
def test_meeting_time(text, day, start, end):
    window = read_wishes(text, NOW).time_window
    assert (window.date, window.start, window.end) == (day, start, end)


@pytest.mark.parametrize("text", ["Cumartesi 8 yerine 7de bulusalim", "Cumartesi saat 8 yerine 7 olsun", "cumartesi 8 yerine 7'de buluşalım, herkes eşit yol gitsin"])
def test_the_replaced_hour_is_not_left_over(text):
    wishes = read_wishes(text, NOW)
    assert (wishes.time_window.date, wishes.time_window.start) == ("2026-12-26", "19:00") and wishes.rest == ""


@pytest.mark.parametrize("text", ["Kişi 2 iki kat önemli olsun", "en fazla 45 dakika sürsün", "2 saat oturacağız", "4-5 kişiyiz",
                                  "kalabalık bir grubuz", "puanı 4.5 altında olmasın", "Fiyatı ön plana al"])
def test_other_requests_are_left_to_the_model(text):
    wishes = read_wishes(text, NOW)
    assert not wishes and wishes.rest == text


def test_a_crowded_venue_is_explained_not_guessed():
    wishes = read_wishes("kalabalık olmasın", NOW)
    assert wishes.avoid_crowds is None and "doğrulanamaz" in wishes.notes[0] and wishes.rest == ""


def test_follow_up_changes_the_day_or_removes_the_window():
    current = TimeWindow(date="2026-12-26", start="14:00", end="18:00")
    assert read_wishes("pazar olsun", NOW, current).time_window == TimeWindow(date="2026-12-27", start="14:00", end="18:00")
    assert read_wishes("akşam 7'den sonra", NOW, current).time_window.date == "2026-12-26"
    assert read_wishes("saat fark etmez", NOW, current).any_time
    assert read_wishes("akşam 6'da", NOW).notes  # no day known: say so, do not guess


def test_priorities_never_exceed_their_shared_limit():
    wishes = read_wishes("karbon çok önemli", NOW)
    assert wishes.mobility(MobilityPreferences(fairness=50)) == MobilityPreferences(fairness=30, carbon=50)


def request(text, **extra):
    people = [{"id": f"user-{i}", "label": name, "delta_weight": weight} for i, (name, weight) in enumerate((("Ayşe", 2), ("Can", 1)), 1)]
    return PreferenceInterpretRequest(text=text, participants=people, **extra)


def test_a_request_without_the_search_fields_is_sent_to_the_form(monkeypatch):
    """Without the search fields the answer is a note, not a change, and it asks no questions."""
    monkeypatch.setattr(transit_service, "now_in_turkey", lambda: NOW)
    without, _ = preference_interpreter.rule_suggestion(request("Akşam buluşacağız, çevreci olsun, tenha bir yer olsun"))
    assert without.questions == [] and any("formdan seçin" in text for text in without.warnings) and without.explanation == "Ayarlarınız değişmedi."
    sent, _ = preference_interpreter.rule_suggestion(request("Akşam buluşacağız, çevreci olsun", time_window=None))
    assert sent.questions == [] and any("Gün belirtilmediği" in text for text in sent.warnings) and "Düşük karbon" in sent.explanation


def test_rules_answer_without_the_model(monkeypatch):
    monkeypatch.setattr(transit_service, "now_in_turkey", lambda: NOW)
    suggestion, complete = preference_interpreter.rule_suggestion(
        request("Cumartesi öğleden sonra buluşalım, herkes eşit yol gitsin, çevreci olsun, tekerlekli sandalye kullanan arkadaşımız var", time_window=None))
    assert complete and suggestion.source == "rules" and suggestion.warnings == [
        "Erişilebilirlik: yalnızca Google'da tekerlekli sandalye girişi doğrulanmış mekânlar gösterilir."]
    assert suggestion.mobility == MobilityPreferences(fairness=30, carbon=30) and suggestion.accessible
    assert suggestion.participant_proximity_weights == {"user-1": 1, "user-2": 1}
    assert suggestion.time_window.start == "13:00" and suggestion.conditions.required_features == ["accessible"]
    assert {"mobility", "accessible", "time_window"} <= set(suggestion.changed_fields) and "criterion_weights" in suggestion.preserved_fields
    assert "Cumartesi 26 Aralık, 13:00–18:00" in suggestion.explanation
    assert preference_interpreter.rule_suggestion(request("Fiyat daha önemli olsun")) is None
    partial, complete = preference_interpreter.rule_suggestion(request("çevreci olsun, fiyatı ön plana al", accessible=False))
    assert not complete and "fiyatı ön plana al" in partial.warnings[0] and partial.mobility.carbon == 30


def test_endpoint_keeps_the_understood_part_when_the_model_fails(monkeypatch):
    from fastapi.testclient import TestClient

    from app import main

    async def broken(payload):
        raise preference_interpreter.PreferenceServiceError("kapalı", 503)

    monkeypatch.setattr(main, "interpret_preferences", broken)
    with TestClient(main.create_app()) as client:
        ask = lambda text: client.post("/preferences/interpret", json=request(text).model_dump())
        assert ask("çevreci olsun").json()["mobility"]["carbon"] == 30
        assert ask("çevreci olsun, fiyatı ön plana al").json()["warnings"]
        assert ask("fiyatı ön plana al").status_code == 503


@pytest.mark.parametrize(("text", "expected"), [
    # refused days and parts of the day
    ("Cumartesi olsun ama akşam olmasın", "12-26 10:00-18:00"), ("Sabah olmasın, pazar olsun", "12-27 12:00-21:00"),
    ("Cuma olmasın, cumartesi olsun", "12-26 10:00-21:00"), ("Cuma değil cumartesi buluşalım", "12-26 10:00-21:00"),
    ("Cuma akşamı olmasın, cumartesi olsun", "12-26 10:00-21:00"), ("Cumartesi akşam olmasın, öğlen olsun", "12-26 12:00-14:00"),
    ("Cumartesi müsait değiliz, pazar öğleden sonra olsun", "12-27 13:00-18:00"),
    ("akşam 6'dan önce olmasın, cumartesi", "12-26 18:00-22:00"), ("cumartesi 10'dan sonra olmasın", "12-26 17:00-22:00"),
    # evening hours, words for numbers, midnight
    ("Cumartesi akşam 10'da buluşalım", "12-26 22:00-22:15"), ("cumartesi akşam 11 gibi", "12-26 22:30-23:30"),
    ("cumartesi akşam 10'dan sonra", "12-26 22:00-23:30"), ("cumartesi akşam yedide buluşalım", "12-26 19:00-19:15"),
    ("cumartesi yediden sonra", "12-26 19:00-23:30"), ("cumartesi 20:00-24:00 arası", "12-26 20:00-23:59"),
    # dates
    ("15.01'de buluşalım", "01-15 10:00-21:00"), ("26.12.2026 saat 15.00", "12-26 15:00-15:15"), ("26/12 akşam", "12-26 18:00-22:00"),
    ("pazar 14.10'da", "12-27 14:10-14:25"), ("haftaya bugün", "12-29 10:00-21:00"), ("ayın 26'sında akşam", "12-26 18:00-22:00"),
    ("Perşembeye akşam", "12-24 18:00-22:00"), ("Pazara öğlen buluşalım", "12-27 12:00-14:00"),
    ("Cumartesi olsun, saat fark etmez", "12-26 10:00-21:00"),
])
def test_refusals_dates_and_evening_hours(text, expected):
    for current in (None, TimeWindow(date="2026-12-30", start="14:00", end="18:00")):
        wishes = read_wishes(text, NOW, current)
        window = wishes.time_window
        if text.startswith("15.01") and current:
            expected = "01-15 14:00-18:00"  # only the day changes
        elif text == "haftaya bugün" and current:
            expected = "12-29 14:00-18:00"
        elif current and expected.endswith("10:00-21:00") and "saat" not in text:
            expected = expected.replace("10:00-21:00", "14:00-18:00")
        assert window and f"{window.date[5:]} {window.start}-{window.end}" == expected and wishes.rest == ""


@pytest.mark.parametrize("text", ["cuma gece 12'de", "cuma gece 1'de", "Cuma olmasın, akşam olsun", "haftaya akşam olsun", "hafta sonu olmasın, hafta içi olsun"])
def test_unclear_times_are_said_not_guessed(text):
    wishes = read_wishes(text, NOW, TimeWindow(date="2026-12-26", start="14:00", end="18:00"))
    assert wishes.time_window is None and wishes.notes


@pytest.mark.parametrize(("text", "values"), [
    ("Çevreci olmasın", (None, 0, None, None)), ("Eşit mesafe önemli değil ama çevreci olsun", (0, 30, None, None)),
    ("Basamaksız giriş şart değil", (None, None, None, False)), ("Engelli erişimi şart değil", (None, None, None, False)),
    ("Eşit yol gitmemiz şart değil", (0, None, None, None)), ("kalabalık saatlerden kaçmak şart değil", (None, None, False, None)),
    ("fiyat önemli değil basamaksız olsun", (None, None, None, True)), ("basamaksız olsun fiyat önemli değil", (None, None, None, True)),
    ("çevreci ve adil olması çok önemli", (50, 50, None, None)), ("adil olsun, karbon salınımı fazla olmasın", (30, 30, None, None)),
    ("bebek arabamız yok", (None, None, None, False)), ("en geç 45 dakika sürsün", (None, None, None, None)),
])
def test_importance_belongs_to_the_wish_it_is_said_about(text, values):
    wishes = read_wishes(text, NOW)
    assert (wishes.fairness, wishes.carbon, wishes.avoid_crowds, wishes.step_free) == values and wishes.time_window is None


def test_no_text_breaks_the_rules():
    import random

    rng = random.Random(5)
    words = """cumartesi cuma pazara akşam gece sabah 5 10'da 12 24:00 00:00 15.01 31.02 26/12 99.99 ayın 31 saat önce sonra kadar arası - ile değil olmasın
        olsun ama şart fark etmez yedide on ikide buçuk gibi eşit yol çevreci basamaksız haftaya bugün hafta sonu en geç 23.59 , . ' 2027""".split()
    for _ in range(4000):
        text = " ".join(rng.choices(words, k=rng.randint(1, 9)))
        try:
            wishes = read_wishes(text, NOW)
        except ValueError as error:  # more times than one search compares: the caller explains it
            assert "saat" in str(error)
            continue
        assert wishes.time_window is None or wishes.time_window.start < wishes.time_window.end


# ---- sentences an independent reviewer wrote, with what a person would understand; said on Tuesday 22 December 2026 at 15:00
TUESDAY = datetime(2026, 12, 22, 15, 0)
SATURDAY = TimeWindow(date="2026-12-26", start="14:00", end="18:00")


def meeting(text: str, current: TimeWindow | None = None) -> str | None:
    window = read_wishes(text, TUESDAY, current).time_window
    return window and f"{window.date[5:]} {window.start}-{window.end}"


@pytest.mark.parametrize("text, expected", [
    # this evening is not 8 in the morning
    ("bu akşam 8'de buluşalım", "12-22 20:00-20:15"), ("bu akşam 7'den sonra", "12-22 19:00-22:00"), ("bu gece 10'da", "12-22 22:00-22:15"),
    ("bu akşam 6-9 arası", "12-22 18:00-21:00"), ("bugün akşam 8'de", "12-22 20:00-20:15"),
    # refused and busy days
    ("cuma ve cumartesi olmasın, pazar olsun", "12-27 10:00-21:00"), ("cumartesi yerine pazar olsun", "12-27 10:00-21:00"),
    ("cumartesi işim var, pazar buluşalım", "12-27 10:00-21:00"), ("cumartesi çalışıyorum pazar olsun", "12-27 10:00-21:00"),
    ("cuma, cumartesi olmasın, pazar olsun", "12-27 10:00-21:00"), ("cumartesi bana uymuyor, pazar olsun", "12-27 10:00-21:00"),
    ("cumartesi de olmaz, pazar da olmaz, cuma akşam olur", "12-25 18:00-22:00"), ("cuma akşamı çalışıyorum, cumartesi olsun", "12-26 10:00-21:00"),
    ("cumartesi sabah işim var, akşam buluşalım", "12-26 18:00-22:00"), ("cuma akşam maç var, cumartesi buluşalım", "12-26 10:00-21:00"),
    ("pazar aileyle olacağım, cumartesi buluşalım", "12-26 10:00-21:00"), ("cumartesi akşama kalmasın", "12-26 10:00-18:00"),
    # busy hours
    ("cuma 6'dan önce çıkamıyorum", "12-25 18:00-23:30"), ("cuma 5'e kadar dersim var", "12-25 17:00-22:00"), ("cumartesi 9'dan sonra kalamam", "12-26 16:00-21:00"),
    ("cumartesi 5'i geçmesin", "12-26 12:00-17:00"), ("cumartesi öğleden sonra olsun ama 5'i geçmesin", "12-26 13:00-17:00"),
    # the first choice counts
    ("cumartesi olmazsa pazar buluşalım", "12-26 10:00-21:00"), ("cumartesi değilse pazar olsun", "12-26 10:00-21:00"),
    ("cuma akşam olmazsa cumartesi öğlen", "12-25 18:00-22:00"),
    # "geçen sefer" is no night
    ("geçen sefer çok uzaktı, cumartesi buluşalım", "12-26 10:00-21:00"), ("geçen haftaki gibi cumartesi olsun", "12-26 10:00-21:00"),
    # the next Tuesday, said on a Tuesday
    ("önümüzdeki salı akşam 7'de", "12-29 19:00-19:15"), ("salı sabah 10'da", "12-29 10:00-10:15"), ("salı akşamı buluşalım", "12-22 18:00-22:00"),
    ("öbür cumartesi", "01-02 10:00-21:00"), ("2 hafta sonra cumartesi", "01-09 10:00-21:00"), ("iki hafta sonra cumartesi buluşalım", "01-09 10:00-21:00"),
    # spoken hours and ranges
    ("cumartesi akşam yedi buçukta", "12-26 19:30-19:45"), ("cumartesi saat on dörtte", "12-26 14:00-14:15"), ("cumartesi akşam 7-9", "12-26 19:00-21:00"),
    ("cumartesi akşam 7 8 gibi", "12-26 19:00-20:00"), ("perşembe akşam beş altı gibi", "12-24 17:00-18:00"), ("perşembe beş gibi", "12-24 16:30-17:30"),
    ("perşembe altı ile sekiz arası", "12-24 18:00-20:00"), ("cumartesi en erken 3'te", "12-26 15:00-20:00"), ("perşembe 18:00 sonrası", "12-24 18:00-23:30"),
    ("cumartesi en geç akşam 8'de", "12-26 18:00-20:00"), ("cumartesi akşam 7'yi çeyrek geçe", "12-26 19:15-19:30"), ("cumartesi 6'ya çeyrek kala", "12-26 17:45-18:00"),
    # around noon and midnight
    ("cumartesi öğlenden sonra", "12-26 13:00-18:00"), ("cumartesi akşam üzeri olmaz", "12-26 10:00-16:00"), ("yarın gece 1'e kadar", "12-23 20:00-23:59"),
    # days written out in full
    ("Cumartesi 26 Aralık 14:00", "12-26 14:00-14:15"), ("3 Ocak pazar günü öğlen", "01-03 12:00-14:00"), ("24-12-2026 19:00", "12-24 19:00-19:15"),
    ("24.12.26 19:00", "12-24 19:00-19:15"), ("kişi başı 200-250 tl arası, cumartesi akşam", "12-26 18:00-22:00"),
])
def test_reads_the_meeting_a_person_would_understand(text, expected):
    assert meeting(text) == expected


@pytest.mark.parametrize("text, expected", [
    ("cumartesiden pazara alalım", "12-27 14:00-18:00"), ("cumartesi yerine pazara alalım", "12-27 14:00-18:00"), ("yarına alalım", "12-23 14:00-18:00"),
    ("14:00 yerine 16:00 olsun", "12-26 16:00-16:15"), ("saat 14:00'ten 16:00'ya alalım", "12-26 16:00-16:15"), ("akşamı öğlene çekelim", "12-26 12:00-14:00"),
])
def test_moves_the_chosen_meeting(text, expected):
    assert meeting(text, SATURDAY) == expected


@pytest.mark.parametrize("text", [
    "yolda geçen zaman önemli değil", "güzel vakit geçirelim", "en geç 1 saatte varalım", "2 saat oturup kalkarız", "puanı 4-5 arası olsun", "yaşları 20-24 arası gençleriz",
    "Kişi 1'de bebek arabası var", "Kişi 2'den sonra Kişi 1'e öncelik ver", "bir saat ileri alalım", "en fazla 2 aktarma olsun", "4.5 puan üstü olsun", "4 yıldız olsun",
])
def test_durations_scores_and_people_are_no_meeting_time(text):
    wishes = read_wishes(text, TUESDAY, SATURDAY)
    assert wishes.time_window is None and not wishes.any_time


@pytest.mark.parametrize("text", [
    "cumartesi akşam trenim 18:30'da kalkıyor", "cuma 20:00'de maç var", "cumartesi akşam 9'da eve dönmem lazım", "cumartesi gece 12'den sonra",
    "cumartesi öğleden sonra olmasın", "hafta sonu olmasın, hafta içi akşam olsun", "bir sonraki cumartesi",
])
def test_an_unsure_time_is_asked_for_instead_of_guessed(text):
    wishes = read_wishes(text, TUESDAY)
    assert wishes.time_window is None and wishes.notes and wishes.rest


def test_what_was_left_out_of_the_time_is_reported():
    wishes = read_wishes("cuma akşam 7'de trenim var, cumartesi buluşalım", TUESDAY)
    assert wishes.time_window.date == "2026-12-26" and "trenim" in wishes.unread_time and "trenim" in wishes.rest


@pytest.mark.parametrize("text, field, value", [
    ("tekerlekli sandalye kullanan kimse yok", "step_free", False), ("tekerlekli sandalye kullanan arkadaşımız gelmeyecek", "step_free", False),
    ("bebek arabası getirmiyoruz", "step_free", False), ("merdiven çıkmak problem değil", "step_free", False), ("merdiven çıkarız", "step_free", False),
    ("babam merdiven çıkamıyor", "step_free", True), ("annem merdiven çıkmakta zorlanıyor", "step_free", True), ("merdiven olmasın", "step_free", True),
    ("çevreci olmak zorunda değil", "carbon", 0), ("çevreci olmasını istemiyoruz", "carbon", 0), ("karbon ayak izimiz düşük olsun", "carbon", 30),
    ("kalabalık saatler sorun olmaz", "avoid_crowds", False), ("yoğun saat olsun fark etmez", "avoid_crowds", False),
    ("kalabalık saatlerde gitmek istemiyorum", "avoid_crowds", True), ("iş çıkışına denk gelmesin", "avoid_crowds", True),
    ("eşit yol gitmesek de olur", "fairness", 0), ("adil olmasını istemiyorum", "fairness", 0), ("herkes eşit yol gitsin, bu çok önemli", "fairness", 50),
    ("adil olsun fiyat çok önemli", "fairness", 30), ("puan çok önemli adil olsun", "fairness", 30), ("kimse çok yol gitmesin", "fairness", 30),
    ("karbonara yiyebileceğimiz bir yer olsun", "carbon", None), ("Adil de gelecek", "fairness", None),
])
def test_refused_and_stressed_priorities(text, field, value):
    assert getattr(read_wishes(text, TUESDAY), field) == value


@pytest.mark.parametrize("text", ["Cumartesi 26 Aralık 14:00", "3 Ocak pazar günü öğlen", "hem adil hem çevreci olsun", "yarın sabah 10'da kahvaltı", "bu akşam 8'de buluşalım", "tekerlekli sandalye ile girilebilen bir yer olsun"])
def test_a_sentence_read_completely_is_not_reported(text):
    assert read_wishes(text, TUESDAY).rest == ""


def test_nobody_in_a_wheelchair_does_not_require_a_step_free_venue():
    people = [{"id": f"user-{index}", "label": name, "delta_weight": 1} for index, name in enumerate(("Ayşe", "Can"), 1)]
    payload = PreferenceInterpretRequest(text="tekerlekli sandalye kullanan kimse yok", participants=people, accessible=True)
    suggestion, _ = preference_interpreter.rule_suggestion(payload)
    assert suggestion.accessible is False and not suggestion.conditions.required_features and not suggestion.warnings


def test_a_day_that_suits_me_is_no_question_about_people():
    people = [{"id": f"user-{index}", "label": name, "delta_weight": 1} for index, name in enumerate(("Ayşe", "Can"), 1)]
    ask = lambda text: preference_interpreter.rule_suggestion(PreferenceInterpretRequest(text=text, participants=people, mobility=MobilityPreferences()))[0]
    assert not ask("cumartesi bana uyar").questions
    assert ask("cumartesi olsun, bana yakın bir yer olsun").questions


def test_a_date_is_no_phone_number():
    assert not preference_interpreter.personal_details("24-12-2026 19:00 olsun")
    assert preference_interpreter.personal_details("0532 111 22 33") and preference_interpreter.personal_details("41.01512, 28.97953")


@pytest.mark.parametrize("text, expected", [
    ("cumartesi akşam bir kahve içelim", "12-26 18:00-22:00"),  # "bir" is no hour
    ("pazar sabah bir kahvaltı yapalım", "12-27 09:00-12:00"),
    ("cuma akşamı iki lafın belini kıralım", "12-25 18:00-22:00"),
    ("cuma akşam beş kız buluşuyoruz", "12-25 18:00-22:00"),
    ("cuma akşam 4 çift buluşuyoruz", "12-25 18:00-22:00"),
    ("yarın birde buluşalım", "12-23 13:00-13:15"),
    ("cumartesi 7", "12-26 19:00-19:15"),  # an hour right after the day
    ("cuma 9 da", "12-25 21:00-21:15"),
    ("cmt 7de buluşalım", "12-26 19:00-19:15"),
    ("çarşanba akşam", "12-23 18:00-22:00"),
])
def test_everyday_ways_to_name_an_hour(text, expected):
    assert meeting(text) == expected


@pytest.mark.parametrize("text, expected", [
    ("film 20:30da, yarın 19:00da buluşalım", "12-23 19:00-19:15"),
    ("dün 8de buluştuk, bugün 7de buluşalım", "12-22 19:00-19:15"),
    ("cuma 7de spor var, cumartesi buluşalım", "12-26 10:00-21:00"),
    ("cuma akşamı annemler geliyor, cumartesi buluşalım", "12-26 10:00-21:00"),
    ("cuma akşamı annemler geliyor cumartesi akşam 8de yapalım", "12-26 20:00-20:15"),
    ("cumartesi kursum var pazar 2de", "12-27 14:00-14:15"),
    ("bugün yorgunum yarın akşam buluşalım", "12-23 18:00-22:00"),
    ("cuma 5te toplantım var, 8de buluşalım", "12-25 20:00-20:15"),
    ("hafta sonu buluşalım, pazar daha iyi", "12-27 10:00-21:00"),
    ("cuma 6ya kadar toplantıdayım", "12-25 18:00-23:30"),
    ("cuma 6dan sonra spordayım", "12-25 13:00-18:00"),
    ("cuma 6'dan sonra müsaitim, 7'de buluşalım", "12-25 19:00-19:15"),  # one time before an open end
    ("yarın 5'ten sonra gelebilirim, 6'da buluşalım", "12-23 18:00-18:15"),
    ("cumartesi 2'den sonra müsaitim, 4 gibi buluşalım", "12-26 15:30-16:30"),
    ("cuma 8 yerine 7", "12-25 19:00-19:15"),
    ("cumartesi akşam 8 yerine 7", "12-26 19:00-19:15"),
    ("cuma 8'e kadar mesai var, cumartesi 5'te buluşalım", "12-26 17:00-17:15"),
    ("cuma 8'e kadar çalışıyorum, cumartesi 5'te buluşalım", "12-26 17:00-17:15"),
    ("annem cuma geliyor cumartesi akşam buluşalım", "12-26 18:00-22:00"),
    ("cuma 8'e kadar mesai var, cuma 9'da buluşalım", "12-25 21:00-21:15"),
])
def test_our_own_time_wins_over_the_time_of_something_else(text, expected):
    assert meeting(text) == expected


@pytest.mark.parametrize("text", ["cumadan sonra buluşalım", "yılbaşından sonra buluşalım", "cuma akşam işim var"])
def test_a_busy_time_is_not_taken_for_the_meeting(text):
    wishes = read_wishes(text, NOW)
    assert wishes.time_window is None and wishes.notes


@pytest.mark.parametrize("text, field, value", [
    ("merdiven çıkmak istemiyorum", "step_free", True),
    ("adaletsiz olmasın", "fairness", 30),
    ("eşit yol gitmek istemiyorum bana yakın olsun", "fairness", 0),
    ("çevreci değiliz", "carbon", 0),
    ("Adil ve Can cumartesi 7de müsait", "fairness", None),
])
def test_wishes_are_not_turned_into_their_opposite(text, field, value):
    assert getattr(read_wishes(text, NOW), field) == value


@pytest.mark.parametrize("text", ["kimse 45 dakikadan fazla yol gitmesin", "kimse 1 saatten fazla yol gitmesin"])
def test_a_travel_limit_is_left_to_the_model(text):
    wishes = read_wishes(text, NOW)
    assert wishes.fairness is None and wishes.rest == text
