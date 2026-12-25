"""Update a real server in place, then recover from a release that cannot start.

Builds three versions from copies of this checkout with a throwaway key. Uses a
loopback release host, disposable projects and a local command as the worker.
"""
import functools
import http.server
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from http.cookiejar import CookieJar
import urllib.request

from check_health import health_client

ROOT = Path(__file__).resolve().parents[1]
CARGO = shutil.which("cargo") or str(Path.home() / ".cargo/bin/cargo")
NEXT, BROKEN = "9.0.1", "9.0.2"


def check(condition, message):
    if not condition:
        raise SystemExit(message)


def run(*args, **options):
    return subprocess.run(args, check=True, text=True, capture_output=True, **options).stdout


def build(tmp, key, version=None, broken=False):
    """Compile a copy with another version. Dependencies share one cache."""
    tree = tmp / f"source-{version or 'current'}"
    names = run("git", "ls-files", "-co", "--exclude-standard", cwd=ROOT).splitlines()
    for name in names:
        if (ROOT / name).is_file():
            (tree / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, tree / name)
    if version:
        for name in ("Cargo.toml", "Cargo.lock"):
            path = tree / name
            text, count = re.subn(r'(name = "factory"\nversion = )"[^"]+"', rf'\1"{version}"',
                                  path.read_text())
            check(count == 1, f"Cannot set the version in {name}.")
            path.write_text(text)
    if broken:
        # Opening the project works, so only the real start can reveal this.
        path = tree / "src/server.rs"
        marker = "    let ipc = factory::service::listener_ipc::serve(app.clone())?;\n"
        text = path.read_text()
        check(marker in text, "Update the broken release fixture.")
        path.write_text(text.replace(
            marker, '    if port > 0 { return Err("Broken test release.".into()); }\n' + marker))
    target = ROOT / "target/update-check"
    subprocess.run([CARGO, "build", "--locked", "--quiet", "--bin", "factory"], cwd=tree, check=True,
                   env={**os.environ, "CARGO_TARGET_DIR": str(target), "FACTORY_UPDATE_KEY": key})
    binary = tmp / f"factory-{version or 'current'}"
    shutil.copy(target / "debug/factory", binary)
    return binary


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


class Api:
    def __init__(self, url):
        self.url = url
        self.http = health_client(
            urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(CookieJar()))

    def send(self, path, body=None):
        data = json.dumps(body).encode() if body else None
        request = urllib.request.Request(self.url + "/api/v1/" + path, data,
                                         {"Content-Type": "application/json", "Origin": self.url})
        with self.http.open(request, timeout=15) as response:
            return json.load(response)

    def command(self, **body):
        return self.send("command", body)

    def wait(self, test, message, seconds=60):
        deadline = time.monotonic() + seconds
        state = None
        while time.monotonic() < deadline:
            try:
                state = self.send("state")
                if test(state):
                    return state
            except OSError:
                pass  # Expected for a moment while the server restarts.
            time.sleep(0.1)
        raise SystemExit(f"{message} Last version: {state and state['version']}")


def main():
    with tempfile.TemporaryDirectory() as directory:
        tmp = Path(directory).resolve()
        key = run("node", ROOT / "scripts/release.mjs", "key", tmp / "key").strip()
        signing = {**os.environ, "FACTORY_UPDATE_SIGNING_KEY": (tmp / "key").read_text(),
                   "FACTORY_UPDATE_KEY": key}
        current = build(tmp, key)
        version = run(current, "--version").split()[1]
        target = next(line.split()[1] for line in run(Path(CARGO).with_name("rustc"), "-vV").splitlines()
                      if line.startswith("host:"))
        releases = {NEXT: build(tmp, key, NEXT), BROKEN: build(tmp, key, BROKEN, broken=True)}

        site = tmp / "site"
        site.mkdir()
        host = http.server.ThreadingHTTPServer(
            ("127.0.0.1", 0), functools.partial(Quiet, directory=site))
        threading.Thread(target=host.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{host.server_port}"

        def publish(release):
            staging = tmp / f"release-{release}"
            staging.mkdir()
            name = f"factory-v{release}-{target}"
            with tarfile.open(staging / f"{name}.tar.gz", "w:gz") as archive:
                archive.add(releases[release], f"{name}/factory")
            run("node", ROOT / "scripts/release.mjs", "manifest", release, base, staging, env=signing)
            for path in staging.glob("*.tar.gz"):
                path.rename(site / path.name)
            (staging / "factory-update.json").rename(site / "factory-update.json")

        installed = tmp / "bin/factory"
        installed.parent.mkdir()
        shutil.copy(current, installed)
        project = tmp / "project"
        project.mkdir()
        worker = tmp / "worker.sh"
        worker.write_text("#!/bin/sh\ncat >/dev/null\nsleep 4\necho finished\n")
        worker.chmod(0o755)
        sessions = tmp / "sessions.json"
        sessions.write_text(json.dumps({"slow": [str(worker)]}))
        env = {k: v for k, v in os.environ.items() if not k.startswith("FACTORY_")}
        env |= {"FACTORY_SESSIONS": str(sessions), "FACTORY_UPDATE_URL": base + "/factory-update.json"}

        def cli(*args, ok=True, binary=installed, cwd=project):
            result = subprocess.run([binary, "--json", *args], cwd=cwd, env=env, text=True,
                                    capture_output=True, timeout=120)
            check((result.returncode == 0) == ok, f"Unexpected result for {args}: {result}")
            return json.loads(result.stdout) if ok else result.stderr

        cli("init")
        definition = project / "factory.yaml"
        text = definition.read_text()
        check("provider: mock" in text, "Update the worker fixture.")
        definition.write_text(text.replace("provider: mock", "provider: slow", 1))
        check(cli("update", "mode", "notify")["mode"] == "notify", "Could not choose a mode.")
        check("No release" in cli("update", "check", ok=False), "Expected no release yet.")
        publish(NEXT)

        log = (tmp / "server.log").open("w+")
        server = subprocess.Popen([installed, "serve", "--port", "0"], cwd=project, env=env, stderr=log)
        try:
            for _ in range(100):
                match = re.search(r"http://127\.0\.0\.1:\d+", (tmp / "server.log").read_text())
                if match:
                    break
                time.sleep(0.1)
            api = Api(match.group())
            api.send("session", {"action": "setup", "name": "Owner", "email": "owner@example.org",
                                 "password": secrets.token_urlsafe(24)})
            task = api.command(action="enqueue", workspace="studio", board="inbox", input="Slow work")

            def find(state):
                return next(t for t in state["tasks"] if t["id"] == task["id"])

            api.wait(lambda s: find(s)["status"] == "running", "The worker never started.")
            status = api.command(action="update", request={"operation": "check"})
            check(status["available"] and status["latest"] == NEXT, "The release was not offered.")
            check(status["version"] == version, "Notify mode installed a release.")

            # Same URL, process and session on the other side of an automatic update.
            api.command(action="update", request={"operation": "mode", "mode": "auto"})
            state = api.wait(lambda s: s["version"] == NEXT, "The server did not update itself.")
            finished = find(state)
            check(finished["status"] == "completed" and finished["attempt"] == 1
                  and "finished" in finished["output"], f"The update interrupted a task: {finished}")
            check(server.poll() is None, "The server process was replaced by another one.")
            status = api.command(action="update", request={"operation": "status"})
            check(status["last"]["ok"] and status["last"]["from"] == version, "Missing update result.")
            check(run(installed, "--version").split()[1] == NEXT, "The executable was not replaced.")
            backups = list((project / ".factory/backups").iterdir())
            check(len(backups) == 1 and (backups[0] / ".factory/auth.sqlite3").is_file(),
                  "Missing project backup.")
            print("Automatic update kept the process, port, session and running task.", flush=True)

            publish(BROKEN)
            error = cli("update", ok=False)
            check("Broken test release" in error, f"Unexpected update error: {error}")
            state = api.wait(lambda s: s["version"] == NEXT, "The server did not go back.")
            check(find(state)["status"] == "completed", "The failed update lost task history.")
            check(server.poll() is None, "The server exited after a failed update.")
            check(run(installed, "--version").split()[1] == NEXT, "The old executable was not restored.")
            # Toggling the mode forces an automatic check. It must not loop.
            for mode in ("off", "auto"):
                api.command(action="update", request={"operation": "mode", "mode": mode})
                time.sleep(1)
            saved = json.loads((project / ".factory/update.json").read_text())
            check(saved["skipped"] == BROKEN and not saved["trial"], f"Unexpected state: {saved}")
            check((tmp / "server.log").read_text().count("Returning to") == 1,
                  "The broken release was retried.")
            again = api.command(action="enqueue", workspace="studio", board="inbox", input="More work")
            api.wait(lambda s: any(t["id"] == again["id"] and t["status"] == "completed"
                                   for t in s["tasks"]), "Workers did not resume.")
            print("A release that cannot start was rolled back and skipped.", flush=True)
        except BaseException:
            print((tmp / "server.log").read_text(), file=sys.stderr)
            raise
        finally:
            server.terminate()
            server.wait(timeout=20)

        # Without a server or project, the CLI replaces its own executable.
        alone = tmp / "alone/factory"
        alone.parent.mkdir()
        shutil.copy(current, alone)
        report = cli("update", binary=alone, cwd=alone.parent)
        check(report["installed"] == BROKEN, f"Unexpected report: {report}")
        check(run(alone, "--version").split()[1] == BROKEN, "The CLI did not update.")
        print("The CLI updated a standalone executable.")

        # A busy port after an offline update is not the release's fault.
        (project / ".factory/update.json").unlink()
        shutil.copy(current, installed)
        check(cli("update")["installed"] == BROKEN, "Offline project update failed.")
        with socket.create_server(("127.0.0.1", 0)) as busy:
            error = cli("serve", "--port", str(busy.getsockname()[1]), ok=False)
        saved = json.loads((project / ".factory/update.json").read_text())
        check("Could not bind" in error and not saved["trial"]["started"], "A busy port used up the trial.")
        print("A busy port left the new version in place.")
        host.shutdown()


if __name__ == "__main__":
    main()
