"""Server-side release, read-only health and backups. Does not enable Google."""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parent
IMAGE = re.compile(r"^[a-z0-9./:_-]+@sha256:[a-f0-9]{64}$")


def compose(*args, check=True, timeout=None):
    return subprocess.run(["docker", "compose", "--project-directory", str(ROOT), "-f", str(ROOT / "compose.yaml"), *args], check=check, capture_output=True, text=True, timeout=timeout)


def configuration(*, require_google_disabled=True):
    config = json.loads(compose("config", "--format", "json").stdout)
    for service in ("web", "api", "ollama"):
        if not IMAGE.fullmatch(config["services"][service]["image"]):
            raise ValueError("Her üretim imajı doğrulanmış SHA-256 digest ile sabitlenmeli.")
    env = config["services"]["api"]["environment"]
    host = config["services"]["web"]["environment"]["PUBLIC_HOST"]
    if "REPLACE" in host or "/" in host or env["PUBLIC_BASE_URL"] != f"https://{host}":
        raise ValueError("HTTPS adresi ve PUBLIC_HOST eşleşmiyor.")
    if len(env.get("SESSION_SECRET", "")) < 32 or "REPLACE" in env["SESSION_SECRET"]:
        raise ValueError("Güçlü, özel bir oturum anahtarı gerekli.")
    if require_google_disabled and env.get("GOOGLE_MAPS_CALLS_ENABLED", "false").lower() not in {"false", "0"}:
        raise ValueError("Kurulum ve geri dönüş sırasında Google çağrıları kapalı olmalı.")
    return config


def save_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as handle:
        os.chmod(handle.name, 0o600)
        json.dump(payload, handle, indent=2)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(handle.name, path)


def apply():
    config = configuration()
    release_file = ROOT / "private/release.json"
    images = {service: config["services"][service]["image"] for service in ("api", "web", "ollama")}
    if release_file.exists():
        previous = json.loads(release_file.read_text())
        if previous["images"] == images:
            compose("up", "-d", "--wait", "--wait-timeout", "180")
            return
        save_json(ROOT / "private/previous-release.json", previous)
    compose("pull")
    compose("up", "-d", "--wait", "--wait-timeout", "180")
    save_json(release_file, {"recorded_at": datetime.now(timezone.utc).isoformat(),
                            "images": images})


def rollback():
    configuration()
    previous = json.loads((ROOT / "private/previous-release.json").read_text())
    # Only images change; the quota, guard, model and certificate volumes are untouched.
    override = ROOT / "private/rollback.json"
    save_json(override, {"services": {key: {"image": value} for key, value in previous["images"].items()}})
    args = ["-f", str(override)]
    compose(*args, "up", "-d", "--wait", "--wait-timeout", "180")
    save_json(ROOT / "private/release.json", previous)


def warmup():
    model = configuration(require_google_disabled=False)["services"]["api"]["environment"]["OLLAMA_MODEL"]
    if model != "llama3:8b":
        raise ValueError("Yalnızca onaylanan llama3:8b modeli yüklenebilir.")
    available = compose("exec", "-T", "ollama", "ollama", "list").stdout.splitlines()
    if model not in {line.split()[0] for line in available[1:] if line.split()}:
        raise ValueError("Model kurulu değil; otomatik indirme yapılmadı.")
    compose("exec", "-T", "ollama", "ollama", "run", model, "", timeout=240)
    loaded = compose("exec", "-T", "ollama", "ollama", "ps").stdout.splitlines()
    if model not in {line.split()[0] for line in loaded[1:] if line.split()}:
        raise ValueError("Model belleğe yüklenemedi.")
    print("Local model preloaded; no model download or Google call was made.")


def import_ledger(source: Path):
    if os.geteuid() != 0:
        raise ValueError("Kullanım kaydı aktarımı sudo ile çalıştırılmalı.")
    configuration()
    backups = ROOT / "backups"
    if not backups.is_dir() or backups.stat().st_uid != 10001 or backups.stat().st_mode & 0o077:
        raise ValueError("Özel yedek dizini API kullanıcısına ait ve 0700 olmalı.")
    # The API already mounts /backups; a second Compose container can collide with its static IP.
    with tempfile.NamedTemporaryFile(prefix="ledger-transfer-", suffix=".json", dir=backups, delete=False) as handle:
        staged = Path(handle.name)
    try:
        with source.open("rb") as original, staged.open("wb") as copy:
            shutil.copyfileobj(original, copy)
            copy.flush()
            os.fsync(copy.fileno())
        os.chmod(staged, 0o600)
        os.chown(staged, 10001, 10001)
        compose("exec", "-T", "api", "python", "scripts/backup_database.py", "import-ledger", f"/backups/{staged.name}")
    finally:
        staged.unlink(missing_ok=True)


def health():
    config = json.loads(compose("config", "--format", "json").stdout)
    origin = config["services"]["api"]["environment"]["PUBLIC_BASE_URL"]
    checks, warnings = {}, []
    for path in ("readyz", "health"):
        try:
            with urllib.request.urlopen(origin + "/api/" + path, timeout=10) as response:
                payload = json.load(response)
            checks[path] = payload.get("status") == "ok"
            if path == "health":
                checks["llama_ready"] = payload.get("ai_ready") is True and payload.get("ai_model") == "llama3:8b"
                if not payload.get("google_usage", {}).get("available"):
                    warnings.append("Google searches are switched off: check the price reference and the daily limit.")
                soon = (datetime.now(timezone.utc) + timedelta(days=21)).date().isoformat()
                warnings += [f"The {city} timetable ends on {day}: copy a new file." for city, day in payload.get("timetables", {}).items() if day < soon]
        except Exception:
            checks[path] = False
    checks["free_disk"] = shutil.disk_usage(ROOT).free >= 2 * 1024 ** 3
    ids = compose("ps", "-aq").stdout.split()
    if ids:
        containers = json.loads(subprocess.run(["docker", "inspect", *ids], capture_output=True, text=True, check=True).stdout)
        checks["no_oom"] = all(not item["State"].get("OOMKilled") for item in containers)
        checks["running"] = len(containers) == 3 and all(item["State"]["Running"] for item in containers)
    else:
        checks["running"] = False
    result = {"timestamp": datetime.now(timezone.utc).isoformat(), "passed": all(checks.values()), "checks": checks, "warnings": warnings}
    history = ROOT / "private/health.jsonl"
    history.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with history.open("a") as handle:
        os.chmod(history, 0o600)
        handle.write(json.dumps(result) + "\n")
    observation_file = ROOT / "private/observation.json"
    observation = json.loads(observation_file.read_text()) if observation_file.exists() else {}
    now = time.time()
    if not result["passed"] or now - observation.get("last_check", now) > 600:
        observation = {}
    if result["passed"]:
        observation.setdefault("healthy_since", now)
    observation.update(last_check=now, accepted_24h=bool(result["passed"] and now - observation.get("healthy_since", now) >= 86400))
    save_json(observation_file, observation)
    print(json.dumps(result))
    return result["passed"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("verify", "apply", "rollback", "warmup", "health", "backup", "import-ledger"))
    parser.add_argument("--ledger", type=Path, help="Private ledger-only export to merge before enabling Google")
    args = parser.parse_args()
    try:
        if args.command == "verify":
            configuration()
            print("Production configuration verified; Google calls remain disabled.")
        elif args.command == "apply":
            apply()
        elif args.command == "rollback":
            rollback()
        elif args.command == "warmup":
            warmup()
        elif args.command == "backup":
            compose("exec", "-T", "api", "python", "scripts/backup_database.py", "backup")
        elif args.command == "import-ledger":
            if args.ledger is None:
                raise ValueError("Özel kullanım kaydı dosyası gerekli.")
            import_ledger(args.ledger)
            print("Ledger merged; temporary transfer removed and original export preserved.")
        else:
            raise SystemExit(0 if health() else 1)
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
        # Subprocess output may contain rendered configuration; never echo it.
        parser.exit(1, "Operation failed. Inspect the private server state; secrets were not printed.\n")
