import argparse
import hashlib
import json
import subprocess
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

REPO_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = REPO_ROOT / "apps" / "web" / "public" / "data"
CHAIN_FILE = DATA_DIR / "chain.json"
CURVE_FILE = DATA_DIR / "yield-curve.json"

TEHRAN_TZ = timezone(timedelta(hours=3, minutes=30))


def _fetch_json(url: str, timeout: float = 15.0) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            if resp.status != 200:
                return None, f"HTTP {resp.status}"
            return json.loads(resp.read().decode("utf-8")), None
    except Exception as e:
        return None, f"{type(e).__name__}: {e}".strip(": ")


def _load_existing(path: Path) -> Optional[Dict[str, Any]]:
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def _stable_hash(payload: Dict[str, Any]) -> str:
    clone = dict(payload)
    clone.pop("ingestedAt", None)
    clone.pop("updatedAt", None)
    if isinstance(clone.get("macro"), dict):
        macro_copy = dict(clone["macro"])
        macro_copy.pop("updatedAt", None)
        clone["macro"] = macro_copy
    raw = json.dumps(clone, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _write_json(path: Path, data: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(path)


def _run_git(args: list, timeout: int = 60) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", *args],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def publish_once(api_base: str, push: bool) -> None:
    now_irst = datetime.now(TEHRAN_TZ).strftime("%Y-%m-%d %H:%M IRST")
    changed_files = []

    # 1. Fetch and validate chain.json
    chain, chain_err = _fetch_json(f"{api_base}/api/v1/chain")
    if chain_err or not isinstance(chain, dict):
        print(f"[{now_irst}] chain fetch skipped ({chain_err})")
    else:
        existing_chain = _load_existing(CHAIN_FILE)
        new_contracts = chain.get("contracts") or []
        old_contracts = (existing_chain or {}).get("contracts") or []

        if len(new_contracts) == 0 and len(old_contracts) > 0:
            print(f"[{now_irst}] chain empty — keeping existing {len(old_contracts)} contracts")
        elif existing_chain is None or _stable_hash(chain) != _stable_hash(existing_chain):
            _write_json(CHAIN_FILE, chain)
            changed_files.append(str(CHAIN_FILE.relative_to(REPO_ROOT)))
            print(f"[{now_irst}] updated chain.json ({len(new_contracts)} contracts)")
        else:
            print(f"[{now_irst}] chain.json unchanged ({len(new_contracts)} contracts)")

    # 2. Fetch and validate yield-curve.json
    curve, curve_err = _fetch_json(f"{api_base}/api/v1/yield-curve")
    if curve_err or not isinstance(curve, dict):
        print(f"[{now_irst}] yield-curve fetch skipped ({curve_err})")
    else:
        existing_curve = _load_existing(CURVE_FILE)
        new_pts = curve.get("points") or []
        old_pts = (existing_curve or {}).get("points") or []

        if len(new_pts) == 0 and len(old_pts) > 0:
            print(f"[{now_irst}] yield-curve offline/empty — keeping existing {len(old_pts)} bills")
        elif existing_curve is None or _stable_hash(curve) != _stable_hash(existing_curve):
            _write_json(CURVE_FILE, curve)
            changed_files.append(str(CURVE_FILE.relative_to(REPO_ROOT)))
            print(f"[{now_irst}] updated yield-curve.json ({len(new_pts)} bills)")
        else:
            print(f"[{now_irst}] yield-curve.json unchanged ({len(new_pts)} bills)")

    if not changed_files or not push:
        return

    # 3. Stage, commit, and push only the snapshot JSON files
    add = _run_git(["add", *changed_files])
    if add.returncode != 0:
        print(f"[{now_irst}] git add failed: {add.stderr.strip()}")
        return

    diff = _run_git(["diff", "--cached", "--quiet"])
    if diff.returncode == 0:
        return  # Nothing staged

    commit = _run_git(["commit", "-m", f"chore(data): update IME snapshot {now_irst}"])
    if commit.returncode != 0:
        print(f"[{now_irst}] git commit failed: {commit.stderr.strip()}")
        return

    try:
        pushed = _run_git(["push"], timeout=60)
        if pushed.returncode == 0:
            print(f"[{now_irst}] pushed snapshot -> GitHub Pages build triggered")
        else:
            print(f"[{now_irst}] git push failed: {pushed.stderr.strip()}")
    except subprocess.TimeoutExpired:
        print(f"[{now_irst}] git push timed out (check GitHub reachability / VPN)")


def main() -> None:
    parser = argparse.ArgumentParser(description="Publish IME Gold Options snapshots to GitHub Pages.")
    parser.add_argument("--api", default="http://localhost:8000", help="Local FastAPI base URL")
    parser.add_argument("--interval", type=int, default=180, help="Seconds between snapshots (default: 180)")
    parser.add_argument("--once", action="store_true", help="Run a single publish and exit")
    parser.add_argument("--no-push", action="store_true", help="Write JSON files locally without git commit/push")
    args = parser.parse_args()

    if args.once:
        publish_once(args.api.rstrip("/"), push=not args.no_push)
        return

    print(f"Publishing snapshots every {args.interval}s (Ctrl+C to stop)...")
    while True:
        try:
            publish_once(args.api.rstrip("/"), push=not args.no_push)
        except KeyboardInterrupt:
            print("\nStopped.")
            return
        except Exception as e:
            print(f"Loop error: {type(e).__name__}: {e}")
        time.sleep(max(30, args.interval))


if __name__ == "__main__":
    main()
