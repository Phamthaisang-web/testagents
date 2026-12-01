#!/usr/bin/env python3
"""CLI Runner cho TestAgent4 Console (16 Root Causes / 25 Scenarios + 22 Actions).

Sử dụng:
  python test_all_scenarios.py --mode all --duration 10 --intensity medium
  python test_all_scenarios.py --mode causes --group group_2
  python test_all_scenarios.py --mode actions --intensity high --cleanup
  python test_all_scenarios.py --id G2_PROBE_CONFIG_TIGHT --duration 15 --intensity medium
"""

import argparse
import json
import sys
import time
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional


GREEN = "\033[92m"
RED = "\033[91m"
YELLOW = "\033[93m"
CYAN = "\033[96m"
RESET = "\033[0m"
BOLD = "\033[1m"


def http_json(url: str, method: str = "GET", payload: Optional[Dict[str, Any]] = None, timeout: int = 210) -> Dict[str, Any]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            err_json = json.loads(raw)
            msg = err_json.get("error") or err_json.get("message") or raw
        except Exception:
            msg = raw
        raise RuntimeError(f"HTTP {exc.code}: {msg}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Connection failed: {exc.reason}") from exc


def print_banner(console_url: str, target_url: str, target_dep: str) -> None:
    print(f"{BOLD}{CYAN}{'=' * 84}{RESET}")
    print(f"{BOLD}{CYAN}  TESTAGENT4 AUTOMATED VERIFICATION RUNNER (16 CAUSES / 25 SCENARIOS + 22 ACTIONS){RESET}")
    print(f"{CYAN}  Console : {console_url}{RESET}")
    print(f"{CYAN}  Target  : {target_url} (deployment: {target_dep}){RESET}")
    print(f"{BOLD}{CYAN}{'=' * 84}{RESET}\n")


def wait_target_ready(console_url: str, target_url: str, target_dep: str, timeout_sec: int = 60) -> None:
    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        try:
            probe = http_json(
                f"{console_url}/api/attack/probe",
                method="POST",
                payload={"targetUrl": target_url, "intensityLevel": "low"},
                timeout=10,
            )
            status_code = probe.get("probeResult", {}).get("status", 0)
            k8s = http_json(f"{console_url}/api/k8s/status?targetDeployment={target_dep}", timeout=10)
            dep = k8s.get("deployment") or {}
            in_cluster = bool(k8s.get("inCluster"))
            if not in_cluster:
                if 200 <= status_code < 400:
                    return
            else:
                desired = dep.get("desired", 0) or 0
                available = dep.get("available", 0) or 0
                pods = [p for p in (k8s.get("pods") or []) if p.get("name", "").startswith(target_dep)]
                all_ready = len(pods) == desired and all(p.get("ready") for p in pods)
                if 200 <= status_code < 400 and desired >= 1 and available >= desired and all_ready:
                    return
        except Exception:
            pass
        time.sleep(2.0)


def isolate_reset(console_url: str, target_url: str, target_dep: str) -> None:
    try:
        http_json(
            f"{console_url}/api/attack/clean-all",
            method="POST",
            payload={"targetUrl": target_url, "targetDeployment": target_dep, "preserveWorker": True},
            timeout=25,
        )
    except Exception:
        pass
    wait_target_ready(console_url, target_url, target_dep, timeout_sec=65)


def main() -> int:
    parser = argparse.ArgumentParser(description="TestAgent4 Automated Scenario & Action Runner")
    parser.add_argument("--url", default="http://localhost:30898", help="Base URL cua TestAgent4 Console (mac dinh: http://localhost:30898)")
    parser.add_argument("--target-url", default=None, help="Target Store URL tuy chinh")
    parser.add_argument("--target-deployment", default=None, help="Ten Deployment K8s muc tieu")
    parser.add_argument(
        "--mode",
        choices=["all", "causes", "actions", "group1", "group2", "group3", "group4", "self_healing", "chaos"],
        default="all",
        help="Chon nhom kiem thu can chay",
    )
    parser.add_argument("--id", default=None, help="Chay 1 Scenario ID hoac Action ID cu the")
    parser.add_argument("--duration", type=int, default=None, help="Ghi de thoi gian chay (giay)")
    parser.add_argument("--intensity", choices=["low", "medium", "high", "extreme"], default=None, help="Ghi de muc do (low/medium/high/extreme)")
    parser.add_argument("--isolate", action="store_true", help="Tu dong clean-all va cho target khoe lai giua cac ca gay sap/rollout khi chay batch")
    parser.add_argument("--cleanup", action="store_true", help="Goi /api/attack/clean-all sau khi chay xong")
    args = parser.parse_args()

    console_url = args.url.rstrip("/")
    catalog = http_json(f"{console_url}/api/catalog")
    target_url = args.target_url or catalog.get("defaultTargetUrl", "http://testagent4-store-service:8080")
    target_dep = args.target_deployment or catalog.get("defaultDeployment", "testagent4-store-app")

    print_banner(console_url, target_url, target_dep)

    scenarios: List[Dict[str, Any]] = catalog.get("rootCauseScenarios", [])
    actions: List[Dict[str, Any]] = catalog.get("actionsCatalog", [])

    selected_scenarios: List[Dict[str, Any]] = []
    selected_actions: List[Dict[str, Any]] = []

    if args.id:
        sc_match = [s for s in scenarios if s["id"].lower() == args.id.lower()]
        act_match = [a for a in actions if a["id"].lower() == args.id.lower()]
        if not sc_match and not act_match:
            print(f"{RED}[ERROR] Khong tim thay Scenario hoac Action ID '{args.id}' trong catalog.{RESET}")
            return 2
        selected_scenarios = sc_match
        selected_actions = act_match
    else:
        group_map = {"group1": "group_1", "group2": "group_2", "group3": "group_3", "group4": "group_4"}
        if args.mode in ("all", "causes"):
            selected_scenarios = scenarios
        elif args.mode in group_map:
            selected_scenarios = [s for s in scenarios if s.get("group") == group_map[args.mode]]

        if args.mode in ("all", "actions"):
            selected_actions = actions
        elif args.mode == "self_healing":
            selected_actions = [a for a in actions if a.get("section") == "self_healing_k8s"]
        elif args.mode == "chaos":
            selected_actions = [a for a in actions if a.get("section") == "chaos_lifecycle"]

    results = []
    start_ts = time.time()

    disruptive_scenarios = {
        "G1_MEM_OOM_REAL",
        "G1_STORAGE_DISK_90",
        "G2_UNSTABLE_CRASH",
        "G2_UNSTABLE_CRASHLOOP",
        "G2_INSUFFICIENT_REPLICAS",
        "G2_SCHEDULING_PENDING",
        "G2_DEPLOY_5XX",
        "G2_DEPLOY_BAD_IMAGE",
        "G2_PROBE_CONFIG_TIGHT",
        "G3_DEP_ECONNREFUSED",
        "G3_DEP_ENOTFOUND",
        "G3_NET_PACKET_LOSS",
        "G4_UNDERUTILIZED",
        "G4_UNKNOWN_EXIT137",
    }
    disruptive_actions = {
        "RESTART_POD",
        "REPLACE_POD",
        "RESTART_DEPLOYMENT",
        "SCALE_REPLICAS",
        "ROLLBACK_DEPLOYMENT",
        "ADJUST_RESOURCE_LIMITS",
        "FILL_DISK",
        "CLEANUP_ALL_ARTIFACTS",
    }

    for sc in selected_scenarios:
        dur = args.duration or sc.get("defaultDuration", 15)
        inten = args.intensity or sc.get("defaultIntensity", "medium")
        print(f"{YELLOW}[SCENARIO]{RESET} {sc['id']} ({sc['causeCode']}) | {dur}s @ {inten} ... ", end="", flush=True)
        try:
            resp = http_json(
                f"{console_url}/api/scenarios/run",
                method="POST",
                payload={
                    "scenarioId": sc["id"],
                    "durationSeconds": dur,
                    "intensityLevel": inten,
                    "targetUrl": target_url,
                    "targetDeployment": target_dep,
                },
            )
            summary = resp.get("result", {}).get("summary", "OK")
            print(f"{GREEN}PASS{RESET} -> {summary}")
            results.append(("SCENARIO", sc["id"], "PASS", summary))
        except Exception as exc:
            print(f"{RED}FAIL{RESET} -> {exc}")
            results.append(("SCENARIO", sc["id"], "FAIL", str(exc)))
        if args.isolate and sc["id"] in disruptive_scenarios:
            isolate_reset(console_url, target_url, target_dep)

    for act in selected_actions:
        dur = args.duration or act.get("defaultDuration", 10)
        inten = args.intensity or act.get("defaultIntensity", "medium")
        print(f"{YELLOW}[ACTION]  {RESET} {act['id']} ({act['section']}) | {dur}s @ {inten} ... ", end="", flush=True)
        try:
            resp = http_json(
                f"{console_url}/api/actions/run",
                method="POST",
                payload={
                    "action": act["id"],
                    "durationSeconds": dur,
                    "intensityLevel": inten,
                    "targetUrl": target_url,
                    "targetDeployment": target_dep,
                },
            )
            summary = resp.get("result", {}).get("summary", "OK")
            print(f"{GREEN}PASS{RESET} -> {summary}")
            results.append(("ACTION", act["id"], "PASS", summary))
        except Exception as exc:
            print(f"{RED}FAIL{RESET} -> {exc}")
            results.append(("ACTION", act["id"], "FAIL", str(exc)))
        if args.isolate and act["id"] in disruptive_actions:
            isolate_reset(console_url, target_url, target_dep)

    if args.cleanup:
        print(f"\n{CYAN}[CLEANUP] Dang goi /api/attack/clean-all (preserveWorker=True) ...{RESET}")
        try:
            clean_resp = http_json(
                f"{console_url}/api/attack/clean-all",
                method="POST",
                payload={"targetUrl": target_url, "targetDeployment": target_dep, "preserveWorker": True},
            )
            print(f"{GREEN}[CLEANUP] {clean_resp.get('message', 'Done')}{RESET}")
        except Exception as exc:
            print(f"{RED}[CLEANUP FAIL] {exc}{RESET}")

    elapsed = round(time.time() - start_ts, 2)
    passed = sum(1 for r in results if r[2] == "PASS")
    failed = sum(1 for r in results if r[2] == "FAIL")

    print(f"\n{BOLD}{'=' * 84}{RESET}")
    print(f"{BOLD}  TONG KET ({elapsed}s): Total={len(results)} | {GREEN}PASS={passed}{RESET} | {RED}FAIL={failed}{RESET}")
    print(f"{BOLD}{'=' * 84}{RESET}")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
