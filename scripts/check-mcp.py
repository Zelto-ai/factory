"""Use the actual stdio protocol to build a factory in an isolated directory."""
import base64
import copy
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import struct
import subprocess
import tempfile
import urllib.request

from check_health import health_client


def totp(secret):
    key = base64.b32decode(secret)
    tag = hmac.new(key, struct.pack(">q", int(time.time()) // 30), "sha1").digest()
    at = tag[-1] & 15
    return f"{(struct.unpack('>I', tag[at:at + 4])[0] & 0x7fffffff) % 1000000:06}"


def setup_owner(exe, cwd, env):
    # Use a separate short-lived local server only for account setup. Shut it
    # down before submitting work so the CLI test controls each worker tick.
    with subprocess.Popen([exe, "serve", "--port", "0"], cwd=cwd, env=env,
                          stderr=subprocess.PIPE, text=True) as server:
        try:
            line = server.stderr.readline()
            url = re.search(r"http://127\.0\.0\.1:\d+", line).group()
            body = {"action": "setup", "name": "Owner", "email": "owner@example.org",
                    "password": env["FACTORY_PASSWORD"]}
            req = urllib.request.Request(url + "/api/v1/session", json.dumps(body).encode(),
                                         {"Content-Type": "application/json", "Origin": url})
            http = health_client(urllib.request.ProxyHandler({}))
            with http.open(req, timeout=10) as response:
                return json.load(response)["user"]["id"]
        finally:
            server.terminate()
            server.wait(timeout=10)
import sys
import time


def listener_contract(exe, cwd, call):
    """Control the same isolated listener over stdio and CLI, using only fixture tools."""
    with tempfile.TemporaryDirectory() as home:
        root = Path(home)
        # The signed app always uses its own Node and Board SDK. Run only
        # this mock listener host outside the bundle so it uses the fixtures
        # below. The MCP client continues to run in the original location.
        if exe.parts[-3:] == ("Contents", "Helpers", "factory"):
            exe = Path(shutil.copy2(exe, root / "factory"))
        env = {"HOME": home, "PATH": home, "FACTORY_PASSWORD": "do-not-forward"}

        def fake(name, program):
            path = root / name
            path.write_text("#!" + sys.executable + "\n" + program)
            path.chmod(0o700)

        fake("npm", """from pathlib import Path
import sys
assert sys.argv[1] == 'ci' and '--ignore-scripts' in sys.argv
sdk = Path('node_modules/@vercel/board/dist')
sdk.mkdir(parents=True)
(sdk / 'index.node.mjs').touch()
""")
        fake("node", """import json, os, signal, sys, time
from pathlib import Path
if sys.argv[1] == 'bridge.mjs':
    assert 'FACTORY_PASSWORD' not in os.environ
    home = Path(os.environ['HOME'])
    def finish(*_):
        (home / 'stopped').touch()
        sys.exit(0)
    signal.signal(signal.SIGTERM, finish)
    (home / 'started').write_text(json.dumps(sys.argv[1:]))
    time.sleep(30)
""")

        def cli(*args, ok=True):
            result = subprocess.run([exe, "board", *args, "--json"], cwd=cwd, env=env,
                                    capture_output=True, text=True, timeout=15)
            assert (result.returncode == 0) == ok, result
            if ok:
                return json.loads(result.stdout)

        def wait_for(marker):
            deadline = time.monotonic() + 5
            while not (root / marker).exists():
                assert time.monotonic() < deadline, marker
                time.sleep(0.05)

        key = {"workspace": "studio", "board": "inbox"}
        args = ("--workspace", "studio", "--board", "inbox")
        route = dict(key, operation="start", scope="team_demo", remote="Test Board",
                     channel="issues", publish=["resolved=done"], sync_source="www/linear")
        cli("listener", "status", *args, ok=False)
        assert cli("setup")["installed"]
        with subprocess.Popen([exe, "serve", "--port", "0"], cwd=cwd, env=env,
                              stderr=subprocess.PIPE, stdout=subprocess.DEVNULL, text=True) as host:
            try:
                assert "Factory is ready" in host.stderr.readline()
                assert not call("listener", request=dict(key, operation="status"))["running"]
                assert not (root / "started").exists()
                started = cli("listener", "start", *args, "--scope", "team_demo",
                              "--remote", "Test Board", "--channel", "issues",
                              "--publish", "resolved=done", "--sync-source", "www/linear")
                wait_for("started")
                actual = json.loads((root / "started").read_text())
                assert "--remote=Test Board" in actual and "--publish=resolved=done" in actual
                assert "--sync-source=www/linear" in actual
                assert started["running"] and started == call("listener", request=dict(key, operation="status"))
                cli("listener", "start", *args, "--scope", "team_demo", "--remote", "Test Board",
                    "--channel", "issues", ok=False)
                assert not call("listener", request=dict(key, operation="stop"))["running"]
                wait_for("stopped")
                (root / "started").unlink()
                (root / "stopped").unlink()
                assert call("listener", request=route)["running"]
                wait_for("started")
                assert cli("listener", "status", *args)["running"]
            finally:
                host.terminate()
                host.wait(timeout=10)
        wait_for("stopped")
        cli("listener", "status", *args, ok=False)
        print("Board listener →  CLI and MCP shared the host and stopped the fake worker", flush=True)


def check(exe, cwd, env, read_only):
    env = dict(env, FACTORY_EMAIL="owner@example.org", FACTORY_PASSWORD=secrets.token_urlsafe(24))
    codex = Path(cwd) / "codex"
    codex.write_text("#!/bin/sh\nexit 1\n")
    codex.chmod(0o700)
    env["PATH"] = cwd + os.pathsep + env["PATH"]
    args = [exe, "mcp"] + (["--read-only"] if read_only else [])
    with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          text=True, cwd=cwd, env=env) as proc:
        try:
            seq = 0

            def rpc(method, params):
                nonlocal seq
                seq += 1
                msg = {"jsonrpc": "2.0", "method": method, "params": params}
                notify = method.startswith("notifications/")
                if not notify:
                    msg["id"] = seq
                print(json.dumps(msg), file=proc.stdin, flush=True)
                if not notify:
                    reply = json.loads(proc.stdout.readline())
                    assert reply["id"] == seq
                    return reply

            def call(tool, **kwargs):
                msg = rpc("tools/call", {"name": "factory_" + tool, "arguments": kwargs})
                assert "result" in msg and not msg["result"].get("isError"), msg
                return msg["result"]["structuredContent"]

            init = rpc("initialize", {"protocolVersion": "2025-11-25", "capabilities": {},
                                     "clientInfo": {"name": "factory-check", "version": "1"}})
            assert "tools" in init["result"]["capabilities"]
            rpc("notifications/initialized", {})
            tools = rpc("tools/list", {})["result"]["tools"]
            assert all(t["inputSchema"]["type"] == "object" for t in tools)
            profile = call("connection")["mcpServers"]
            assert len(profile) == 1
            assert next(iter(profile.values()))["args"][-1] == "--read-only"
            base = call("state")["config"]
            assert call("template", template="support") == {"workspace": base["workspaces"][0]}
            content = call("template", template="content")["workspace"]
            assert content["id"] == "content"
            assert call("validate", config={"version": 1, "workspaces": [content]})["valid"]
            assert call("state")["config"] == base
            assert call("agent_grants", workspace="studio")["agents"] == []
            report = call("doctor", workspace="studio")
            assert report["workspace"] == "studio" and report["checks"]
            assert all(check["level"] == "ok" for check in report["checks"])
            assert not call("members", workspace="studio")["invites"]
            if read_only:
                assert len(tools) == 15
                assert all(t["annotations"]["readOnlyHint"] for t in tools)
                design = next(t for t in tools if t["name"] == "factory_design")
                assert "revision" not in design["inputSchema"]["properties"]
                params = {"workspace":"studio", "edits":[{"op":"workspace_settings","name":"Blocked"}]}
                draft = call("design", **params)
                params["revision"] = draft["revision"]
                assert rpc("tools/call", {"name":"factory_design","arguments":params})["result"]["isError"]
                assert call("state")["config"] == base
                schema = next(t["inputSchema"] for t in tools if t["name"] == "factory_metrics")
                variants = schema["properties"]["request"]["oneOf"]
                assert [v["properties"]["operation"]["const"] for v in variants] == ["list"]
                mutation = {"name": "factory_metrics", "arguments": {"workspace": "studio",
                            "request": {"operation": "record", "id": "clicks", "value": 10, "key": "week-1"}}}
                assert rpc("tools/call", mutation)["result"]["isError"]
                assert call("metrics", workspace="studio", request={"operation": "list"})["metrics"] == []
                assert all(t["name"] != "factory_profile" for t in tools)
                names = {tool["name"] for tool in tools}
                assert {"factory_reviews", "factory_channels", "factory_messages"} <= names
                assert "factory_remove_agent" not in names
                assert "factory_acknowledge" not in names
                assert "factory_send_back" not in names
                assert "factory_discussion" not in names
                assert "factory_t3" not in names
                assert "factory_agent_connection" not in names
                assert call("messages", workspace="studio", board="inbox")["messages"] == []
                mutation = {"name": "factory_discussion", "arguments": {"workspace": "studio",
                            "request": {"operation": "post", "board": "inbox", "text": "No write"}}}
                assert "error" in rpc("tools/call", mutation)
                assert call("messages", workspace="studio", board="inbox")["messages"] == []
                assert names.isdisjoint({"factory_subscribe", "factory_unsubscribe",
                                         "factory_pick", "factory_release", "factory_assign"})
                assert call("channels", workspace="studio")["available"] == []
                assert all(tool["name"] != "factory_listener" for tool in tools)
                attack = {"name": "factory_state", "arguments": {"action": "pause", "workspace": "studio"}}
                rpc("tools/call", attack)
                assert "error" in rpc("tools/call", {"name": "factory_pause", "arguments": {"workspace": "studio"}})
                assert not call("state")["paused"]
                print("Read-only MCP  →  15 tools, writes blocked", flush=True)
                return
            assert len(tools) == 52
            assert [t["name"] for t in tools] == sorted(t["name"] for t in tools)
            assert not next(t for t in tools if t["name"] == "factory_design")["annotations"]["readOnlyHint"]
            assert "clone_agent" in json.dumps(call("design", workspace="studio")["schema"])
            edits = [{"op":"clone_agent","id":"writer","newId":"writer-two","name":"Second writer"},
                     {"op":"set_agent_avatar","id":"writer-two","icon":"pip"},
                     {"op":"configure_agent","id":"writer-two","provider":"factory-codex",
                      "model":"gpt-6.2-sol","reasoningEffort":"high"}]
            args = [exe, "-w", "studio", "design", json.dumps(edits), "--json"]
            draft = json.loads(subprocess.check_output(args, cwd=cwd, env=env))
            assert draft["revision"] == call("design",workspace="studio",edits=edits)["revision"]
            assert call("design",workspace="studio",edits=edits,revision=draft["revision"])["applied"]
            def clone_effort():
                agents = call("state")["config"]["workspaces"][0]["factories"][0]["agents"]
                return next(a for a in agents if a["id"] == "writer-two").get("reasoningEffort")

            assert clone_effort() == "high"
            reset = [{"op":"configure_agent","id":"writer-two","reasoningEffort":"default"}]
            draft = call("design", workspace="studio", edits=reset)
            args = [exe, "-w", "studio", "design", json.dumps(reset), "--revision", draft["revision"], "--json"]
            assert json.loads(subprocess.check_output(args, cwd=cwd, env=env))["applied"]
            assert clone_effort() is None
            assert call("remove_agent",workspace="studio",factory="support",agent="writer-two")["removed"]=="writer-two"
            widgets = [{"op":"add_metric","factory":"support","id":metric,"label":metric,"widgetId":key}
                       for metric, key in zip(["pages","posts","leads","clicks"], "abcd")]
            widgets[0]["agent"] = "writer"
            order = ["d","a","b","c"]
            widgets.append({"op":"set_metric_group","factory":"support","groupId":"scorecard","widgets":order})
            args = [exe, "-w", "studio", "design", json.dumps(widgets), "--json"]
            draft = json.loads(subprocess.check_output(args, cwd=cwd, env=env))
            assert draft["revision"] == call("design", workspace="studio", edits=widgets)["revision"]
            assert call("design", workspace="studio", edits=widgets, revision=draft["revision"])["applied"]
            base = call("state")["config"]
            layout = base["workspaces"][0]["factories"][0]["layout"]
            card = [w for w in layout["annotations"] if w.get("groupId") == "scorecard"]
            assert [w["id"] for w in card] == order and card[1]["agentId"] == "writer"
            # Restore the starter before the live worker scenarios below.
            clear = [{"op":"remove_widget","factory":"support","id":key} for key in order]
            draft = call("design", workspace="studio", edits=clear)
            assert call("design", workspace="studio", edits=clear, revision=draft["revision"])["applied"]
            base = call("state")["config"]
            print("Metric card → CLI preview and MCP group four readings with agent links", flush=True)
            print("Design → CLI and MCP share a reviewed clone and appearance change", flush=True)
            metric = {"operation": "record", "id": "clicks", "value": 102, "key": "clicks-week-1"}
            assert call("metrics", workspace="studio", request=metric)["metrics"][0]["value"] == 102
            command = [exe, "-w", "studio", "metrics", "increment", "clicks", "-2", "--key", "correction"]
            for _ in range(2):
                summary = subprocess.check_output(command, cwd=cwd, env=env, text=True)
                assert "100" in summary and "{{metrics.clicks}}" in summary
            metrics = call("metrics", workspace="studio", request={"operation": "list"})["metrics"]
            assert metrics[0]["value"] == 100 and len(metrics[0]["history"]) == 2
            listed = subprocess.check_output([exe, "-w", "studio", "metrics", "--json"], cwd=cwd, env=env)
            assert json.loads(listed)["metrics"] == metrics
            assert call("metrics", workspace="sandbox", request={"operation": "list"})["metrics"] == []
            cli_schema = next(t["inputSchema"] for t in tools if t["name"] == "factory_install_cli")
            assert cli_schema["properties"]["client"]["enum"] == ["codex", "claude"]
            reused = {"client": "codex", "installed": False, "path": str(codex)}
            assert call("install_cli", client="codex") == reused
            cli_install = [exe, "install-cli", "codex"]
            assert json.loads(subprocess.check_output(cli_install + ["--json"], cwd=cwd, env=env)) == reused
            assert "login --device-auth" in subprocess.check_output(cli_install, cwd=cwd, env=env, text=True)
            agent = call("agent_connection", workspace="studio", provider="cursor", operation="status")
            assert agent["id"] == "cursor" and not agent["connected"]
            status = subprocess.check_output([exe, "agent-connection", "cursor", "-w", "studio", "--json"],
                                             cwd=cwd, env=env)
            assert json.loads(status) == agent
            assert "factory_send_back" in {tool["name"] for tool in tools}
            schemas = {t["name"]: t["inputSchema"] for t in tools}
            assert set(schemas["factory_remove_agent"]["required"]) == {"workspace", "factory", "agent"}
            assert {"workspace", "task", "version"} <= set(schemas["factory_acknowledge"]["required"])
            for name in ("factory_enqueue", "factory_run"):
                assert "source" in schemas[name]["properties"] and "source" not in schemas[name]["required"]
            disconnected = call("t3", workspace="studio", operation="status")
            assert not disconnected["connected"] and disconnected["environments"] == []
            assert disconnected["connections"] == []
            t3_schema = next(t["inputSchema"] for t in tools if t["name"] == "factory_t3")
            assert "connection" in t3_schema["properties"] and "connection" not in t3_schema["required"]
            status = subprocess.check_output([exe, "t3", "-w", "studio", "--json"], cwd=cwd, env=env)
            assert json.loads(status) == disconnected
            assert "factory_profile" in {tool["name"] for tool in tools}
            assert rpc("tools/call", {"name":"factory_profile","arguments":{}})["result"]["isError"]
            if os.name == "posix":
                listener_contract(exe, cwd, call)
            assert call("chat", workspace="studio",request={"operation":"list"})["threads"] == []
            assert call("board_sync", request={"operation":"status"})["operation"] == "status"
            update = call("update", request={"operation": "mode", "mode": "off"})
            assert update["mode"] == "off" and update["version"] == call("state")["version"]
            attempted = rpc("tools/call", {"name": "factory_invite", "arguments": {
                "workspace": "studio", "email": "qa@example.org", "role": "viewer"}})
            assert attempted["result"]["isError"]  # owner setup is required first
            assert not call("members", workspace="studio")["invites"]
            config = copy.deepcopy(base)
            config["workspaces"].append({
                "id": "qa", "name": "QA", "logo": "orbit",
                "boards": [{"id": "issues", "name": "Issues", "review": True},
                           {"id": "findings", "name": "Findings", "review": True}],
                "factories": [{"id": "triage", "name": "Triage", "agents": [{
                    "id": "scout", "name": "Scout", "watches": ["issues"],
                    "instructions": "Reproduce {{input}}", "outputs": ["findings"],
                }]}],
            })
            assert call("validate", config=config)["valid"]
            call("save", config=config, base=base)
            assert call("state")["config"]["workspaces"][-1]["logo"] == "orbit"
            print("Factory MCP    →  validated and saved the QA workspace", flush=True)
            result = call("simulate", workspace="qa", agent="scout", input="the blank CSV")
            assert result["output"] == "Reproduce the blank CSV"
            print("Simulation     → ", result["output"], flush=True)
            owner = setup_owner(exe, cwd, env)

            def cli(*args):
                result = subprocess.run([exe, "--json", "-w", "qa", *args], cwd=cwd, env=env,
                                        capture_output=True, check=True, timeout=10)
                return json.loads(result.stdout)

            assert call("storage", request={"operation": "status"})["mode"] == "standard"
            storage = call("storage", request={"operation": "mode", "mode": "raspberry"})
            assert storage == {"mode": "raspberry", "confirmSeconds": 60}
            assert cli("storage") == storage
            assert cli("storage", "mode", "standard") == call("storage", request={"operation": "status"})
            print("Storage mode   →  MCP and CLI share one setting", flush=True)

            access = call("mcp_access", workspace="qa", request={"operation": "create"})
            assert abs(access["keys"][0]["expires"] - time.time() - 30 * 86400) < 10
            assert access["token"] and access["path"] == "/api/v1/mcp"
            listed = cli("mcp-access", "list")
            assert "token" not in listed and listed["keys"][0]["id"] == access["id"]
            assert not cli("mcp-access", "revoke", access["id"])["keys"]
            created = cli("mcp-access", "create", "--write", "--expires", "90d")
            assert abs(created["keys"][0]["expires"] - time.time() - 90 * 86400) < 10
            assert created["keys"][0]["write"]
            assert not call("mcp_access", workspace="qa", request={"operation": "revoke", "id": created["id"]})["keys"]
            full = cli("mcp-access", "create-full-control")
            assert abs(full["keys"][0]["expires"] - time.time() - 30 * 86400) < 10
            assert full["keys"][0]["fullControl"]
            assert call("mcp_access", workspace="studio", request={"operation": "list"})["keys"] == full["keys"]
            assert not call("mcp_access", workspace="studio", request={"operation": "revoke", "id": full["id"]})["keys"]
            full = call("mcp_access", workspace="qa", request={"operation": "create_full_control", "expires": "never"})
            assert full["keys"][0]["expires"] is None
            assert cli("mcp-access", "list")["keys"] == full["keys"]
            assert full["keys"][0]["fullControl"]
            assert not cli("mcp-access", "revoke", full["id"])["keys"]
            origin = "https://factory.example.org"
            grok = cli("mcp-access", "create-grok-bot", "--origin", origin, "--permission", "full")
            assert grok["keys"][0]["client"] == "grok_bot" and grok["keys"][0]["fullControl"]
            assert grok["setup"]["endpoint"] == origin + "/api/v1/mcp"
            assert "factory_run" in grok["setup"]["prompt"] and grok["token"] not in str(grok["setup"])
            assert not call("mcp_access", workspace="qa", request={"operation":"revoke", "id":grok["id"]})["keys"]
            grok = call("mcp_access", workspace="qa", request={"operation":"create_grok_bot", "origin":origin})
            assert "secure secret card" in grok["setup"]["prompt"] and not grok["keys"][0]["write"]
            assert cli("mcp-access", "list")["keys"] == grok["keys"]
            assert not cli("mcp-access", "revoke", grok["id"])["keys"]
            cli("metrics", "record", "clicks", "17", "--key", "page-stats")
            text = "{{metrics.clicks}} clicks"
            assert cli("simulate", "scout", text)["output"] == "Reproduce 17 clicks"
            assert call("simulate", workspace="qa", agent="scout", input=text)["output"] == "Reproduce 17 clicks"
            avatar = Path(__file__).resolve().parents[1] / "ui/public/assets/app-blue-32.png"
            picture = cli("profile", "--image", str(avatar))
            assert picture["id"] == owner and picture["picture"]
            profile = call("profile")
            assert profile["picture"] == picture["picture"] and profile["image"].startswith("data:image/png;base64,")
            assert call("profile", picture="")["picture"] is None
            assert cli("profile")["picture"] is None
            print("Profile        →  CLI upload, MCP read and removal", flush=True)
            security = cli("security")
            assert security["id"] == owner and security == call("security")
            assert security["url"].startswith("http://localhost:") and security["url"].endswith("/#security")
            assert cli("security", "add-passkey")["url"] == security["url"]
            leaked = rpc("tools/call", {"name": "factory_security", "arguments": {"password": "x"}})
            assert "error" in leaked
            options = call("security", request={"operation": "passkey_options"})["publicKey"]
            assert options["rp"]["id"] == "localhost" and options["challenge"]
            assert cli("passkey-address") == {"address": None}
            site = "https://factory.example.org"
            assert cli("passkey-address", site) == {"address": site}
            options = call("security", request={"operation": "passkey_options", "origin": site})["publicKey"]
            assert options["rp"]["id"] == "factory.example.org"
            assert cli("passkey-address", "--remove")["address"] is None
            setup = cli("security", "start-authenticator")
            enabled = call("security", request={"operation": "confirm_authenticator", "code": totp(setup["secret"])})
            assert enabled["authenticator"] == {"enabled": True, "recoveryCodesRemaining": 10}
            replaced = cli("security", "recovery-codes")
            assert not set(replaced["recoveryCodes"]) & set(enabled["recoveryCodes"])
            assert "recoveryCodes" not in call("security")
            assert not cli("security", "remove-authenticator")["authenticator"]["enabled"]
            setup = call("security", request={"operation": "start_authenticator"})
            enabled = cli("security", "confirm-authenticator", totp(setup["secret"]))
            assert len(enabled["recoveryCodes"]) == 10
            assert not call("security", request={"operation": "remove_authenticator"})["authenticator"]["enabled"]
            text = subprocess.run([exe, "security", "start-authenticator"], cwd=cwd, env=env,
                                  capture_output=True, check=True, text=True, timeout=10).stdout
            assert "Or enter this key: " in text and "\x1b" not in text
            print("Security       →  CLI and MCP set up and removed the same authenticator app", flush=True)
            assert cli("subscribe", "issues")["user"] == owner
            assert call("subscribe", workspace="qa", board="issues", user=owner)["subscribed"]
            submitted = call("enqueue", workspace="qa", board="issues", input="the blank CSV")
            def discuss(operation, **fields):
                request = {"operation": operation, "board": "issues", **fields}
                return call("discussion", workspace="qa", request=request)

            post = cli("discussion", "post", "issues", "Review the export", "--key", "report-42",
                       "--task", submitted["id"])["message"]
            assert post["author"] == owner and post["task"] == submitted["id"]
            msg_id = str(post["id"])
            retry = discuss("post", text=post["text"], task=submitted["id"], key="report-42")
            assert retry["message"]["id"] == post["id"]
            assert cli("messages", "issues") == call("messages", workspace="qa", board="issues")
            updated = discuss("edit", id=post["id"], version=post["version"],
                              text="Updated export")["message"]
            assert updated["version"] > post["version"]
            assert cli("messages", "issues", "--search", "Updated")["messages"] == [updated]
            cli("discussion", "pin", "issues", msg_id, "--active", "true")
            cli("discussion", "follow", "issues", msg_id, "--active", "true")
            cli("discussion", "label", "issues", msg_id, "triage", "--active", "true")
            discuss("react", id=post["id"], emoji="👍", active=True)
            for flag in (["--pinned"], ["--following"], ["--label", "triage"]):
                current, = cli("messages", "issues", *flag)["messages"]
                assert current["id"] == post["id"]
                assert current["pinned"] and current["following"] and current["labels"] == ["triage"]
                assert current["reactions"] == [{"emoji": "👍", "count": 1, "mine": True}]
            reply = discuss("post", text="Tested on Safari", thread=post["id"])["message"]
            thread = cli("messages", "issues", "--thread", msg_id)
            assert thread["root"]["id"] == post["id"] and thread["messages"] == [reply]
            assert call("messages", workspace="qa", board="findings")["messages"] == []
            summary = subprocess.check_output([exe, "-w", "qa", "messages", "issues", "--thread", msg_id],
                                              text=True, cwd=cwd, env=env, timeout=10)
            assert "Updated export" in summary and "Tested on Safari" in summary
            read = cli("discussion", "read", "issues", "--through", str(reply["id"]))
            assert read["read"] == reply["id"]
            removed = cli("discussion", "delete", "issues", str(reply["id"]),
                          "--version", str(reply["version"]))["message"]
            assert removed["deleted"] and not removed["text"]
            assert call("state")["tasks"] == [submitted]
            print("Discussion     →  CLI and MCP shared a local thread without enqueuing work", flush=True)

            inbox = call("reviews", workspace="qa")
            assert inbox["subscriptions"] == ["issues"] and inbox["reviews"] == [submitted]
            assert submitted["status"] == "review" and not submitted["agent"]
            assert cli("reviews", "--user", owner) == inbox
            summary = subprocess.check_output([exe, "-w", "qa", "reviews"],
                                              text=True, cwd=cwd, env=env, timeout=10)
            assert "Following #issues" in summary and submitted["id"] in summary
            assert not call("unsubscribe", workspace="qa", board="issues")["subscribed"]
            assert cli("reviews")["reviews"] == []
            assert cli("subscribe", "issues", "--user", owner)["subscribed"]
            assert call("reviews", workspace="qa", user=owner) == inbox
            detail = subprocess.check_output([exe, "-w", "qa", "tasks", submitted["id"]],
                                             text=True, cwd=cwd, env=env, timeout=10)
            assert "Board review" in detail and " changes " not in detail
            channels = cli("channels")
            assert channels == call("channels", workspace="qa")
            assert channels["available"] == [submitted] and channels["user"] == owner
            assert channels["assigned"] == [] and channels["others"] == []
            assert {m["id"] for m in channels["members"]} == {owner}
            picked = cli("pick", submitted["id"], "--version", str(submitted["version"]))
            assert picked["assignee"] == owner and picked["version"] > submitted["version"]
            assert call("channels", workspace="qa")["assigned"] == [picked]
            summary = subprocess.check_output([exe, "-w", "qa", "channels"],
                                              text=True, cwd=cwd, env=env, timeout=10)
            assert "Following #issues" in summary
            assert "Assigned to you (1)" in summary and picked["id"] in summary and owner in summary
            stale = rpc("tools/call", {"name": "factory_release", "arguments": {
                "workspace": "qa", "task": picked["id"], "version": submitted["version"]}})
            assert stale["result"]["isError"]
            available = call("release", workspace="qa", task=picked["id"], version=picked["version"])
            assert not available.get("assignee")
            assigned = cli("assign", picked["id"], "--user", owner, "--version", str(available["version"]))
            assert assigned["assignee"] == owner
            available = cli("release", assigned["id"], "--version", str(assigned["version"]))
            picked = call("pick", workspace="qa", task=available["id"], version=available["version"])
            available = call("release", workspace="qa", task=picked["id"], version=picked["version"])
            assigned = call("assign", workspace="qa", task=available["id"],
                            version=available["version"], user=owner)
            assert cli("channels")["assigned"] == [assigned]
            released = call("approve", workspace="qa", task=assigned["id"],
                            version=assigned["version"], text="the edited CSV")
            assert not released.get("assignee") and not cli("channels")["assigned"]
            assert released["status"] == "queued" and released["id"] == submitted["id"]
            assert not cli("unsubscribe", "issues")["subscribed"]
            print("Review inbox   →  CLI and MCP shared one board approval", flush=True)
            subprocess.run([exe, "work", "--json"], cwd=cwd, check=True, env=env, capture_output=True)
            tasks = call("state")["tasks"]
            task = next(t for t in tasks if t["id"] == submitted["id"])
            assert task["agent"] == "scout" and task["status"] == "completed"
            assert task["output"] == "Reproduce the edited CSV"
            review, = [t for t in tasks if t["parent"] == task["id"]]
            assert review["status"] == "review" and review["board"] == "findings"
            assert not review["agent"] and review["output"] == task["output"]
            assert cli("subscribe", "findings")["subscribed"]
            assert call("reviews", workspace="qa")["reviews"] == [review]
            report = call("doctor", workspace="qa")
            assert any(check["code"] == "pending_review" for check in report["checks"])
            assert "the blank CSV" not in json.dumps(report) and "the edited CSV" not in json.dumps(report)
            print("Shared state   →  Scout finished and #findings held its output for review", flush=True)

            base = call("state")["config"]
            config = json.loads(json.dumps(base))
            config["workspaces"][-1]["factories"][0]["agents"].append({
                "id": "offline", "name": "Offline", "provider": "unavailable", "instructions": "noop",
            })
            call("save", config=config, base=base)
            original = call("run", workspace="qa", agent="offline", input="first")
            cli("work")
            failed = cli("tasks", original["id"])
            assert failed["status"] == "failed"
            replacement = cli("run", "offline", "second", "--replace", failed["id"],
                              "--version", str(failed["version"]))
            assert replacement["replaces"] == failed["id"]
            assert cli("tasks", failed["id"])["acknowledged"]
            repeated = call("run", workspace="qa", agent="offline", input="second",
                            source={"id": failed["id"], "version": failed["version"]})
            assert repeated["id"] == replacement["id"]
            cli("work")
            second = cli("tasks", replacement["id"])
            cleared = call("acknowledge", workspace="qa", task=second["id"], version=second["version"])
            assert cleared["acknowledged"] and cleared["status"] == "failed"
            assert cli("tasks", second["id"]) == cleared
            print("Failures       →  Replaced once, acknowledged and retained in history", flush=True)

            base = call("state")["config"]
            config = copy.deepcopy(base)
            qa = config["workspaces"][-1]
            qa["boards"].append({"id": "reports", "name": "Reports"})
            qa["factories"][0]["agents"].append({
                "id": "analyst", "name": "Analyst", "instructions": "Review {{input}}",
                "watches": ["issues"], "outputs": ["reports"],
            })
            # Exercise the same request against the same initial state over both transports.
            for transport in ("cli", "mcp"):
                call("save", config=config, base=call("state")["config"])
                if transport == "cli":
                    result = cli("remove-agent", "triage", "analyst", "--detach-boards")
                else:
                    result = call("remove_agent", workspace="qa", factory="triage",
                                  agent="analyst", detach_boards=True)
                assert result == {"removed": "analyst", "detached": ["reports"]}
                saved = call("state")["config"]["workspaces"][-1]
                assert [b["id"] for b in saved["boards"]] == ["issues", "findings", "reports"]
                assert saved["factories"][0]["agents"] == base["workspaces"][-1]["factories"][0]["agents"]
                assert cli("tasks", second["id"]) == cleared
            print("Agent removal  →  CLI and MCP preserved shared channels and task history", flush=True)
        finally:
            proc.stdin.close()
            proc.wait(timeout=5)


if __name__ == "__main__":
    env = {k: v for k, v in os.environ.items() if not k.startswith("FACTORY_")}
    exe = Path(os.environ.get("FACTORY_BIN", "target/debug/factory")).resolve()
    with tempfile.TemporaryDirectory() as cwd:
        subprocess.run([exe, "init"], cwd=cwd, check=True, env=env, capture_output=True)
        check(exe, cwd, env, True)
        check(exe, cwd, env, False)
