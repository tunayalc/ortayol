from __future__ import annotations

import asyncio
import logging
import sqlite3
from contextlib import asynccontextmanager, suppress
from urllib.parse import urlparse

from fastapi import APIRouter, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import JSONResponse

from .config import get_settings
from .db import get_conn, init_db
from .schemas import (
    CandidateSearchRequest,
    ExperimentRequest,
    ExperimentResponse,
    LocationParseRequest,
    ParsedLocation,
    PlaceCandidate,
    PreferenceInterpretRequest,
    PreferenceSuggestion,
    RecommendationRequest,
    RecommendationResponse,
    RouteMatrixRequest,
    RouteMetric,
    Scenario,
    ScenarioCreate,
    UserMessage,
)
from .services import city_panel, transit_service
from .services.experiments import run_experiment
from .services.google_maps import RouteUnavailable, build_route_matrix, search_candidates
from .services.google_transport import capture_google_calls
from .services.google_usage import GoogleUsageBlocked, ensure_operation_capacity, search_operations, search_capacity, usage_status
from .services.location_parser import PlaceSearchUnavailable, parse_location_inputs, search_places
from .services.preference_interpreter import PreferenceServiceError, interpret_preferences, llm_status, rule_suggestion
from .services.scenario import GONE, create_scenario, get_scenario
from .services.places_catalog import normalize_categories
from .services.scoring import recommend
from .services import session_store
from .services import group_invites
from .services.google_prices import refresh_loop
from .services.public_safety import PublicSafetyMiddleware
from .services.mobile_session import ClientSessionMiddleware, issue_mobile_token
from .services.mobile_feedback import cleanup_feedback, router as mobile_feedback_router
from .services.meeting_planner import PlanBrief, PlanInterpretRequest, PlanInterpretation, PlanRecommendations, interpret_plan, recommend_plans


router = APIRouter()
_model_lock = asyncio.Lock()
_google_work_lock = asyncio.Lock()
GOOGLE_WORK_WAIT_SECONDS = 30


@asynccontextmanager
async def google_work():
    """One search step at a time (usage accounting depends on it); others wait their turn."""
    try:
        async with asyncio.timeout(GOOGLE_WORK_WAIT_SECONDS):
            await _google_work_lock.acquire()
    except TimeoutError as exc:
        raise HTTPException(429, "Mekân ve rota servisi yoğun. Aramanız başlatılmadı; kısa süre sonra yeniden deneyin.") from exc
    try:
        yield
    finally:
        _google_work_lock.release()


async def google_call_metadata(request, call_next):
    with capture_google_calls() as events:
        response = await call_next(request)
    response.headers["X-ORTAYOL-Google-Calls"] = str(len(events))
    response.headers["X-ORTAYOL-Google-Retries"] = str(sum(event["attempt"] > 1 for event in events))
    response.headers["X-ORTAYOL-Google-Elapsed-Ms"] = str(round(sum(event["elapsed_ms"] for event in events), 2))
    return response


@asynccontextmanager
async def lifespan(app):
    init_db()
    city_panel.upgrade_cells()
    async def cleanup():
        while True:
            session_store.cleanup_expired()
            group_invites.cleanup()
            try:
                await asyncio.to_thread(group_invites.purge_saved_rooms)
            except sqlite3.Error:
                logging.getLogger(__name__).warning("Saved room cleanup unavailable; will retry.")
            try:
                await asyncio.to_thread(cleanup_feedback)
                await asyncio.to_thread(city_panel.purge)
            except sqlite3.Error:
                logging.getLogger(__name__).warning("Feedback or city panel cleanup unavailable; will retry.")
            await asyncio.sleep(30)
    task = asyncio.create_task(cleanup())
    price_task = asyncio.create_task(refresh_loop())
    transit_task = asyncio.create_task(transit_service.refresh_loop())
    try:
        yield
    finally:
        task.cancel()
        price_task.cancel()
        transit_task.cancel()
        with suppress(asyncio.CancelledError):
            await transit_task
        with suppress(asyncio.CancelledError):
            await task
        with suppress(asyncio.CancelledError):
            await price_task


@router.get("/health")
async def health() -> dict[str, object]:
    settings = get_settings()
    usage = usage_status()
    return {
        "status": "ok",
        "google_configured": settings.has_google_key,
        "google_status": "configured_not_verified" if settings.has_google_key else "unconfigured",
        "google_services": ["Places API (New)", "Routes API", "Geocoding API"],
        "google_usage": {key: usage[key] for key in ("calls_enabled", "available", "budget_enforced", "budget_limit_tl", "usage_accounting_enforced", "daily_quota_enforced", "provider_quotas_managed_externally", "max_attempts_per_request")} if settings.production else usage,
        "timetables": await asyncio.to_thread(transit_service.valid_until),
        **(await llm_status()),
        **({} if settings.production else {"osrm_base_url": settings.osrm_base_url}),
    }


@router.get("/runtime-config")
def runtime_config(request: Request):
    settings = get_settings()
    usage = usage_status()
    return {
        "production": settings.production,
        "capabilities": {"conditions_v1": True, "plan_context_v1": True, "group_invites_v1": True,
                         "venue_types_v1": True, "travel_modes_v1": True,
                         "place_search_v1": True, "rooms_v1": True, "room_members_v1": True,
                         "mobility_v1": True, "accessibility_v1": True, "city_panel_v1": True,
                         "time_window_v1": True, "time_window_rerank_v1": True, "wishes_v1": True, "group_decision_v1": True},
        "transit_cities": transit_service.capability(),
        "csrf_token": request.session.get("csrf", "") if settings.production else "",
        "max_participants": settings.public_max_participants if settings.production else 12,
        "max_candidates": settings.public_max_candidates if settings.production else 12,
        "max_k": settings.public_max_k if settings.production else 20,
        "session_ttl_seconds": session_store.SESSION_TTL_SECONDS,
        "google_available": settings.has_google_key and usage.get("available", False),
        "google_remaining_requests": usage["remaining_today"],
        "google_daily_quota_enforced": usage["daily_quota_enforced"],
        "google_service_remaining": usage.get("service_remaining", {}),
        "google_unavailable_reason": usage.get("unavailable_reason", ""),
        "google_search_capacity": search_capacity(usage),
    }


@router.post("/mobile/session")
def mobile_session(request: Request):
    return {
        "access_token": issue_mobile_token(get_settings(), request.session["id"]),
        "token_type": "Bearer",
        "expires_in": session_store.SESSION_TTL_SECONDS,
    }


@router.get("/readyz")
def readyz():
    with get_conn() as conn:
        conn.execute("SELECT 1").fetchone()
    return {"status": "ok"}


@router.post("/locations/parse", response_model=list[ParsedLocation])
async def post_locations_parse(payload: LocationParseRequest) -> list[ParsedLocation]:
    if get_settings().production and len(payload.items) > get_settings().public_max_participants:
        raise HTTPException(400, "En fazla 8 kişi konumu girilebilir.")
    return await parse_location_inputs(payload.items)


class PlaceSearchRequest(BaseModel):
    query: str = Field(min_length=2, max_length=120)


@router.post("/locations/search")
async def post_locations_search(payload: PlaceSearchRequest) -> list[dict]:
    """Find a starting point by name. Costs one Geocoding request, so it is rate limited as paid."""
    try:
        if get_settings().has_google_key:
            ensure_operation_capacity({"geocoding_location": 1})
        return await search_places(payload.query)
    except GoogleUsageBlocked as exc:
        raise HTTPException(503, str(exc)) from exc
    except PlaceSearchUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/preferences/interpret", response_model=PreferenceSuggestion)
async def post_preferences_interpret(payload: PreferenceInterpretRequest) -> PreferenceSuggestion:
    if get_settings().production and len(payload.participants) > get_settings().public_max_participants:
        raise HTTPException(400, "En fazla 8 kişi kullanılabilir.")
    try:
        known = rule_suggestion(payload)
    except PreferenceServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    if known and known[1]:
        return known[0]
    if _model_lock.locked():
        if known:
            return known[0]
        raise HTTPException(429, "Model şu anda başka bir isteği işliyor. Manuel ayarları kullanabilir veya kısa süre sonra yeniden deneyebilirsiniz.")
    try:
        async with _model_lock:
            return await interpret_preferences(payload)
    except PreferenceServiceError as exc:
        if known:
            return known[0]
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


@router.post("/plans/interpret", response_model=PlanInterpretation)
async def post_plan_interpret(payload: PlanInterpretRequest) -> PlanInterpretation:
    if _model_lock.locked():
        raise HTTPException(429, "Model şu anda meşgul. Buluşma bilgilerini kendiniz doldurabilir veya biraz sonra deneyebilirsiniz.")
    try:
        async with _model_lock:
            return await interpret_plan(payload)
    except PreferenceServiceError as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc


@router.post("/plans/recommend", response_model=PlanRecommendations)
def post_plan_recommend(payload: PlanBrief) -> PlanRecommendations:
    return recommend_plans(payload)


@router.post("/scenarios", response_model=Scenario)
async def post_scenario(payload: ScenarioCreate) -> Scenario:
    settings = get_settings()
    if settings.production:
        if not settings.has_google_key:
            raise HTTPException(503, "Google bağlantısı hazır değil. Yeni ücretli işlem başlatılmadı.")
        size = len(payload.participant_locations or []) if payload.input_mode == "link" else payload.group_size
        if size > settings.public_max_participants or payload.users or payload.synthetic_fixture:
            raise HTTPException(400, "En fazla 8 kişi kullanılabilir; doğrudan test verisi yalnızca yerel geliştirmede kabul edilir.")
        try:
            normalize_categories(payload.categories, payload.category)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        try:
            session_store.ensure_capacity()
        except ValueError as exc:
            raise HTTPException(429, str(exc)) from exc
        ensure_operation_capacity(search_operations(size, settings.public_max_candidates, payload.input_mode))
    try:
        async with google_work():
            scenario = await create_scenario(payload)
        group_invites.searched(scenario)
        return scenario
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except GoogleUsageBlocked:
        raise
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail="Konum işlemi tamamlanamadı. Daha sonra yeniden deneyin.") from exc


@router.get("/scenarios/{scenario_id}", response_model=Scenario)
def get_scenario_endpoint(scenario_id: str) -> Scenario:
    try:
        return get_scenario(scenario_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=exc.args[0]) from exc


@router.delete("/scenarios/{scenario_id}", status_code=204)
async def delete_scenario_endpoint(scenario_id: str):
    if not session_store.delete_scenario(scenario_id):
        raise HTTPException(404, GONE)
    group_invites.forget_scenario(scenario_id)


@router.post("/candidates/search", response_model=list[PlaceCandidate])
async def post_candidates(payload: CandidateSearchRequest) -> list[PlaceCandidate]:
    if get_settings().production and payload.max_results > get_settings().public_max_candidates:
        raise HTTPException(400, "Bu beta sürümde en fazla 3 mekân aranabilir.")
    try:
        async with google_work():
            return await search_candidates(payload.scenario_id, payload.max_results, payload.radius_m)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=exc.args[0]) from exc
    except GoogleUsageBlocked:
        raise
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail="Mekân araması tamamlanamadı. Daha sonra yeniden deneyin.") from exc


@router.post("/routes/matrix", response_model=list[RouteMetric])
async def post_routes(payload: RouteMatrixRequest, request: Request) -> list[RouteMetric]:
    if get_settings().production and (payload.provider not in {"auto", "google"} or not get_settings().has_google_key):
        raise HTTPException(400, "Canlı sürümde yalnızca doğrulanmış Google rotaları kullanılır.")
    try:
        async with google_work():
            routes = await build_route_matrix(payload.scenario_id, payload.provider)
        if payload.provider == "google" and str(request.session.get("id", "")).startswith("mobile:"):
            # A mobile client that asks for "google" gets every leg under that label; one that asks
            # for "auto" sees timetable legs as "gtfs".
            routes = [route.model_copy(update={"provider": "google"}) if route.provider == "gtfs" else route for route in routes]
        return routes
    except RouteUnavailable as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=exc.args[0]) from exc
    except GoogleUsageBlocked:
        raise
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail="Rota matrisi tamamlanamadı. Eksik rotalar gerçek başarı olarak gösterilmez.") from exc


@router.post("/recommendations", response_model=RecommendationResponse)
def post_recommendations(payload: RecommendationRequest) -> RecommendationResponse:
    if get_settings().production and payload.k > get_settings().public_max_k:
        raise HTTPException(400, "En fazla 3 öneri gösterilebilir.")
    try:
        response = recommend(payload)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=exc.args[0]) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if response.recommendations and (payload.notice or "") >= city_panel.NOTICE:  # only people who were told about the panel
        try:
            city_panel.record_meeting(response.scenario, response.recommendations[0], group_invites.panel_turn)
        except sqlite3.Error:  # the statistic is optional, the finished answer is not
            logging.getLogger(__name__).warning("City panel count skipped: database unavailable.")
    return response


@router.get("/city/demand")
def get_city_demand(days: int = 30):
    """Anonymous, aggregated meeting demand per H3 cell; cells under the threshold are hidden."""
    return city_panel.demand(days)


@router.get("/city/access")
def get_city_access(city: str):
    """Public-transport trips per H3 cell on an ordinary weekday, from the city's open timetable."""
    result = city_panel.access(city)
    if result is None:
        raise HTTPException(404, "Bu şehir için açık sefer verisi yok.")
    return result


@router.post("/experiments/run", response_model=ExperimentResponse)
def post_experiment(payload: ExperimentRequest) -> ExperimentResponse:
    try:
        return run_experiment(payload)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=exc.args[0]) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def create_app() -> FastAPI:
    settings = get_settings()
    application = FastAPI(title="Ortayol API", version="0.1.0", lifespan=lifespan,
                          docs_url=None if settings.production else "/docs",
                          redoc_url=None if settings.production else "/redoc")
    application.include_router(router)
    application.include_router(group_invites.router)
    application.include_router(mobile_feedback_router)
    application.middleware("http")(google_call_metadata)
    application.add_middleware(CORSMiddleware, allow_origins=settings.origins,
                               allow_credentials=True, allow_methods=["GET", "POST", "DELETE"],
                               allow_headers=["Content-Type", "X-ORTAYOL-CSRF", "Authorization"])
    if settings.production:
        application.add_middleware(TrustedHostMiddleware, allowed_hosts=[urlparse(settings.public_base_url).hostname])
    application.add_middleware(PublicSafetyMiddleware, settings=settings)
    application.add_middleware(ClientSessionMiddleware, settings=settings)

    @application.exception_handler(GoogleUsageBlocked)
    async def quota_error(request, exc):
        return JSONResponse({"detail": str(exc)}, status_code=429)

    @application.exception_handler(RequestValidationError)
    async def validation_error(request, exc):
        # Never echo a rejected body (coordinates, links or preference text).
        messages = [str(cause) for error in exc.errors() if isinstance(cause := (error.get("ctx") or {}).get("error"), UserMessage)]
        if messages:  # our own sentences, which never contain input
            return JSONResponse({"detail": " ".join(dict.fromkeys(messages))}, status_code=422)
        errors = [{"loc": list(error["loc"]), "msg": "Geçersiz veya izin verilen aralığın dışında bir değer."} for error in exc.errors()]
        return JSONResponse({"detail": errors}, status_code=422)

    return application


app = create_app()
