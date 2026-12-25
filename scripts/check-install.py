"""Exercise an installed executable or a trusted archive in a disposable project."""
import argparse
import hashlib
from http.cookiejar import CookieJar
import json
import os
from pathlib import Path
import re
import secrets
import selectors
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.error
import urllib.request

from check_health import check_endpoints, health_client


def check(condition, message):
    if not condition:
        raise SystemExit(message)


def unpack(archive, tmp):
    name = archive.name[:-len(".tar.gz")]
    checksum = Path(str(archive) + ".sha256").read_text().split()
    check(checksum == [hashlib.sha256(archive.read_bytes()).hexdigest(), archive.name],
          "Archive checksum mismatch.")
    required = {"factory", "LICENSE", "install.md", "licenses/fonts.txt",
                "licenses/clients.md", "licenses/react-flow.txt", "licenses/dependencies.txt",
                "licenses/pi.txt"}
    with tarfile.open(archive, "r:gz") as package:
        for item in package:
            if item.isdir() and item.name in (name, name + "/licenses"):
                continue
            relative = item.name[len(name) + 1:]
            check(item.isfile() and item.name.startswith(name + "/") and item.size > 0
                  and relative in required,
                  f"Unexpected archive entry {item.name}")
            required.discard(relative)
        check(not required, f"Missing package files {required}")
        with package.extractfile(name + "/install.md") as guide:
            for target in re.findall(r"\]\(([^)]+)\)", guide.read().decode("utf-8")):
                check(target.startswith(("https://", "http://127.0.0.1:", "#")),
                      f"Install guide links outside the standalone package: {target}")
        item = package.getmember(name + "/factory")
        check(item.mode & 0o111, "Packaged binary is missing executable permissions.")
        binary = tmp / "factory"
        with package.extractfile(item) as source, binary.open("wb") as target:
            shutil.copyfileobj(source, target)
        binary.chmod(0o755)
    return binary


def check_api(url, task_id):
    client = health_client(urllib.request.ProxyHandler({}),
                           urllib.request.HTTPCookieProcessor(CookieJar()))

    def get(path, mime):
        with client.open(url + path, timeout=10) as response:
            check(response.headers.get_content_type() == mime, f"Unexpected MIME type for {path}")
            data = response.read()
            check(data, f"Empty resource {path}")
            return data

    def post(path, body):
        request = urllib.request.Request(url + path, json.dumps(body).encode(),
                                         {"Content-Type": "application/json", "Origin": url})
        with client.open(request, timeout=10) as result:
            return json.load(result)

    html = get("/", "text/html").decode()
    for ext, mime in [("js", "text/javascript"), ("css", "text/css")]:
        asset = re.search(r'(?:src|href)="(/assets/[^"]+\.' + ext + ')"', html)
        check(asset, f"Missing embedded {ext} asset.")
        get(asset.group(1), mime)
    get("/fonts.txt", "text/plain")
    try:
        get("/api/v1/state", "application/json")
    except urllib.error.HTTPError as error:
        check(error.code == 401, "Unexpected anonymous state response.")
    else:
        raise SystemExit("Anonymous access to workspace state was accepted.")
    session = post("/api/v1/session", {"action": "setup", "name": "Test owner",
                   "email": "owner@example.org", "password": secrets.token_urlsafe(24)})
    check(session["user"]["owner"], "First-run setup failed.")
    check_endpoints(url, health_client(urllib.request.ProxyHandler({})))
    state = json.loads(get("/api/v1/state", "application/json"))
    check(any(t["id"] == task_id and t["status"] == "review" for t in state["tasks"]),
          "API cannot see the CLI review.")
    check(post("/api/v1/command", {"action": "doctor", "workspace": "studio"})["checks"],
          "Expected workspace diagnostics.")


def smoke(binary, tmp, browser):
    project = tmp / "new project"
    project.mkdir()
    env = {k: v for k, v in os.environ.items() if not k.startswith("FACTORY_")}

    def cli(*args):
        result = subprocess.run([binary, "--json", *args], cwd=project, env=env,
                                capture_output=True, text=True, timeout=15)
        check(result.returncode == 0, f"Factory {args[0]} failed. {result.stderr}")
        return json.loads(result.stdout)

    if sys.platform == "linux":
        units = cli("install-service", "--watchdog", "--dry-run")
        check("/factory serve --port 4141" in units["server"]
              and "WatchdogSec=75s" in units["watchdog"]
              and "NotifyAccess=main" in units["watchdog"], "Missing systemd watchdog settings.")
        check(not any(project.iterdir()), "Service preview wrote to the project.")
    cli("init")
    check(cli("validate")["valid"], "Invalid starter.")
    check(cli("template", "content")["workspace"]["id"] == "content", "Missing template.")
    cli("workspace", "create", "sample", "--logo", "film")
    task = cli("enqueue", "-w", "studio", "inbox", "Check CSV exports")
    cli("work", "-w", "studio")
    tasks = cli("tasks", "-w", "studio")
    check(any(t["id"] == task["id"] and t["agent"] == "writer" and t["status"] == "completed"
              for t in tasks), "The mock writer did not complete.")
    reviews = [t for t in tasks if t["parent"] == task["id"] and t["board"] == "specs"
               and t["status"] == "review" and not t["agent"]]
    check(len(reviews) == 1, "Expected a single review in #specs.")

    with subprocess.Popen([binary, "serve", "--port", "0"], cwd=project, env=env,
                          stderr=subprocess.PIPE, text=True) as server:
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(server.stderr, selectors.EVENT_READ)
                check(selector.select(timeout=15), "Timed out waiting for Factory.")
                message = server.stderr.readline().strip()
            match = re.fullmatch(r"Factory is ready at (http://127\.0\.0\.1:\d+)", message)
            check(match, f"Unexpected startup message {message}")
            check_api(match.group(1), reviews[0]["id"])
        finally:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()
    print("CLI, embedded canvas, owner setup, API and persisted review passed.", flush=True)
    if browser:
        ui = Path(__file__).resolve().parents[1] / "ui"
        subprocess.run([ui / "node_modules/.bin/playwright", "test", "accounts.spec.ts",
                        "--output", tmp / "browser-results"], cwd=ui, check=True, timeout=120,
                       env={**env, "FACTORY_BINARY": str(binary)})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path, help="Factory executable or .tar.gz with adjacent .sha256")
    parser.add_argument("--browser", action="store_true", help="Also run the Chromium account test")
    args = parser.parse_args()
    source = args.path.resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="factory install ") as folder:
        temp = Path(folder)
        exe = unpack(source, temp) if source.name.endswith(".tar.gz") else source
        smoke(exe, temp, args.browser)
