"""Use the actual stdio protocol to build a factory in an isolated directory."""
import copy
import json
import os
from pathlib import Path
import subprocess
import tempfile


def check(exe, cwd, env, read_only):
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
                assert len(tools) == 10
                attack = {"name": "factory_state", "arguments": {"action": "pause", "workspace": "studio"}}
                rpc("tools/call", attack)
                assert "error" in rpc("tools/call", {"name": "factory_pause", "arguments": {"workspace": "studio"}})
                assert not call("state")["paused"]
                print("Read-only MCP  →  10 tools, writes blocked", flush=True)
                return
            assert len(tools) == 29
            assert call("chat", workspace="studio",request={"operation":"list"})["threads"] == []
            assert call("board_sync", request={"operation":"status"})["operation"] == "status"
            attempted = rpc("tools/call", {"name": "factory_invite", "arguments": {
                "workspace": "studio", "email": "qa@example.org", "role": "viewer"}})
            assert attempted["result"]["isError"]  # owner setup is required first
            assert not call("members", workspace="studio")["invites"]
            config = copy.deepcopy(base)
            config["workspaces"].append({
                "id": "qa", "name": "QA", "logo": "orbit", "boards": [{"id": "issues", "name": "Issues"}],
                "factories": [{"id": "triage", "name": "Triage", "agents": [{
                    "id": "scout", "name": "Scout", "watches": ["issues"],
                    "instructions": "Reproduce {{input}}", "approval": True,
                }]}],
            })
            assert call("validate", config=config)["valid"]
            call("save", config=config, base=base)
            assert call("state")["config"]["workspaces"][-1]["logo"] == "orbit"
            print("Factory MCP    →  validated and saved the QA workspace", flush=True)
            result = call("simulate", workspace="qa", agent="scout", input="the blank CSV")
            assert result["output"] == "Reproduce the blank CSV"
            print("Simulation     → ", result["output"], flush=True)
            submitted = call("enqueue", workspace="qa", board="issues", input="the blank CSV")
            subprocess.run([exe, "work", "--json"], cwd=cwd, check=True, env=env, capture_output=True)
            task = call("state")["tasks"][0]
            assert task["id"] == submitted["id"] and task["status"] == "review"
            report = call("doctor", workspace="qa")
            assert any(check["code"] == "pending_review" for check in report["checks"])
            assert "the blank CSV" not in json.dumps(report)
            print("Shared state   →  CLI worker stopped at the human review", flush=True)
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
