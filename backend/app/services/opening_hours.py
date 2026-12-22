"""Weekly opening hours from Google, so that nobody is sent to a closed place.

Only the regular week is used: Google's holiday changes are not requested, and the app says so.
"""
from __future__ import annotations

from datetime import date
from typing import Any

from ..schemas import OpeningPeriod, PlaceCandidate, TimeWindow

DAY, WEEK = 1440, 7 * 1440
MORNING = 6 * 60  # hours up to here belong to the night before
MIN_STAY = 60  # a meeting that starts less than an hour before closing time is not suggested


def from_google(item: dict[str, Any]) -> list[OpeningPeriod] | None:
    """``regularOpeningHours`` as minutes since Monday 00:00; None when Google has no hours."""
    periods = (item.get("regularOpeningHours") or {}).get("periods")
    if not isinstance(periods, list) or not periods:
        return None
    result = []
    for period in periods:
        opens = _minute(period.get("open"))
        if opens is None:
            return None
        if not period.get("close"):  # open around the clock
            return [OpeningPeriod(opens=0, closes=WEEK)]
        closes = _minute(period["close"])
        if closes is None:
            return None
        result.append(OpeningPeriod(opens=opens, closes=closes if closes > opens else closes + WEEK))
    return _joined(result)


def _joined(periods: list[OpeningPeriod]) -> list[OpeningPeriod]:
    """Google may split long hours at midnight: join periods where one ends as the next begins, also over Sunday night."""
    joined: list[OpeningPeriod] = []
    for period in sorted(periods, key=lambda item: item.opens):
        if joined and period.opens <= joined[-1].closes:
            joined[-1].closes = max(joined[-1].closes, period.closes)
        else:
            joined.append(period.model_copy())
    if len(joined) > 1 and joined[-1].closes >= joined[0].opens + WEEK:
        joined[-1].closes = max(joined[-1].closes, joined[0].closes + WEEK)
        joined.pop(0)
    if any(period.closes - period.opens >= WEEK for period in joined):
        return [OpeningPeriod(opens=0, closes=WEEK)]
    return joined


def _minute(point: Any) -> int | None:
    if not isinstance(point, dict) or not isinstance(point.get("day"), int) or not 0 <= point["day"] <= 6:
        return None
    return (point["day"] - 1) % 7 * DAY + int(point.get("hour") or 0) * 60 + int(point.get("minute") or 0)  # Google: 0 is Sunday


def is_open(candidate: PlaceCandidate, day: str, slot: str) -> bool:
    """Open at this time and for the next hour; unknown hours count as open."""
    if candidate.opening is None:
        return True
    start = date.fromisoformat(day).weekday() * DAY + TimeWindow.minutes(slot)
    return any(period.opens <= at and at + MIN_STAY <= period.closes for period in candidate.opening for at in (start, start + WEEK)) \
        or any(period.closes - period.opens >= WEEK for period in candidate.opening)


def open_sometime(candidate: PlaceCandidate, window: TimeWindow) -> bool:
    return any(is_open(candidate, window.date, slot) for slot in window.slots())


def hours_text(candidate: PlaceCandidate, day: str) -> str:
    """The hours of that day in Turkish, for the result card."""
    if candidate.opening is None:
        return "Çalışma saati bilinmiyor"
    if any(period.closes - period.opens >= WEEK for period in candidate.opening):
        return "24 saat açık"
    first = date.fromisoformat(day).weekday() * DAY
    last = first + DAY
    hours = []
    for period in sorted(candidate.opening, key=lambda item: item.opens):
        for shift in (0, -WEEK):  # Sunday night runs into Monday
            opens, closes = period.opens + shift, period.closes + shift
            if first <= opens < last or opens < first and closes > first + MORNING:
                if opens <= first and closes >= last:
                    return "24 saat açık"
                hours.append(f"{_clock(max(opens, first))}–{_clock(closes if closes <= last + MORNING else last)}")
    return ", ".join(hours) if hours else "O gün kapalı"


def _clock(minute: int) -> str:
    return f"{minute % DAY // 60:02d}:{minute % 60:02d}"
