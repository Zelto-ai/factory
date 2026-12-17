"""Exercise the real Factory worker with an isolated, fake subscription CLI."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

exe = Path(os.environ.get("FACTORY_BIN", "target/debug/factory")).resolve()
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp).resolve()
    repo = root / "project"
    repo.mkdir()
    profile = root / "Work"
    profile.mkdir()
    profiles = root / "profiles.json"
    profiles.write_text(json.dumps({"studio": {"codex": {"Work": str(profile)}}}))
    env = dict(HOME=str(root), PATH=f"{root}:/bin:/usr/bin",
               FACTORY_SUBSCRIPTION_PROFILES=str(profiles), OPENAI_API_KEY="must-be-stripped")
    cli = root / "codex"
    cli.write_text("""#!/bin/sh
set -eu
test -z "${OPENAI_API_KEY:-}"
test "$CODEX_HOME" -ef "$HOME/Work"
case "$1" in
 login) if test -e "$HOME/logout"; then echo "Logged in using an API key" >&2
        else echo "Logged in using ChatGPT" >&2; fi; exit 0 ;;
 exec) ;;
 *) exit 1 ;;
esac
test "$PWD" -ef "$HOME/project"
/bin/cat >/dev/null
echo "$*" >> "$HOME/executions"
/bin/sleep 1
echo '{"type":"thread.started","thread_id":"11111111-0000-0000-0000-000000000000"}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Done"}}'
echo '{"type":"turn.completed"}'
""")
    cli.chmod(0o700)
    agent = dict(id="writer", name="Writer", provider="factory-codex", model="default",
                 environment="Work", persistentSession=True, repo=str(repo),
                 instructions="Review {{input}}", enabled=True)
    factory = dict(id="sales", name="Sales", agents=[agent])
    (root / "factory.yaml").write_text(json.dumps(dict(version=1, workspaces=[
        dict(id="studio", name="Studio", factories=[factory])])))
    args = [exe, "-w", "studio", "--json"]

    def run(*cmd):
        p = subprocess.run([*args, *cmd], cwd=root, env=env, capture_output=True, timeout=15)
        assert not p.returncode, (cmd, p.stdout, p.stderr)
        return json.loads(p.stdout)

    grant = run("agent-grants")["agents"][0]
    run("grant-agent", "writer", "--fingerprint", grant["fingerprint"], "--confirm")
    first = run("run", "writer", "Check this")
    worker = subprocess.Popen([*args, "work"], env=env, cwd=root)
    log = root / "executions"
    for _ in range(100):
        if log.exists():
            break
        time.sleep(.05)
    assert log.exists(), run("tasks")
    worker.kill()
    worker.wait()
    for _ in range(100):
        result = run("tasks", first["id"])
        if result["status"] == "completed":
            break
        time.sleep(.05)
    assert result["status"] == "completed", result
    run("run", "writer", "Check again")
    run("work")
    lines = log.read_text().splitlines()
    assert len(lines) == 2 and "resume 11111111-" in lines[1], lines
    (root / "logout").touch()
    last = run("run", "writer", "No API fallback")
    run("work")
    assert run("tasks", last["id"])["status"] == "failed"
    assert log.read_text().splitlines() == lines
    print("PASS: scoped subscription, restart, explicit resume and API-key rejection")
