"""Check the public session and MCP endpoints without credentials or writes."""
import argparse
import json
import urllib.error
import urllib.parse
import urllib.request


def health_client(*handlers):
    # Identify the actual client. Proxies may reject urllib's default user agent.
    client = urllib.request.build_opener(*handlers)
    client.addheaders = [("User-Agent", "Factory-HealthCheck/1.0")]
    return client


def check_endpoints(origin, client):
    session = origin + "/api/v1/session"
    with client.open(session, timeout=10) as response:
        if response.status != 200 or response.geturl() != session:
            raise SystemExit("Unexpected session response or redirect.")
        status = json.load(response)
        if status.get("initialized") is not True or status.get("local") is not False:
            raise SystemExit("Expected an initialized server with accounts enabled.")

    mcp = origin + "/api/v1/mcp"
    request = urllib.request.Request(mcp, b"{}", {"Content-Type": "application/json"})
    try:
        with client.open(request, timeout=10):
            raise SystemExit("MCP accepted a request without a key.")
    except urllib.error.HTTPError as error:
        with error:
            if error.code != 401 or error.geturl() != mcp:
                raise
            if json.load(error).get("error") != "Provide an active Factory MCP key.":
                raise SystemExit("Expected Factory's MCP authentication response.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", help="Factory HTTPS origin, e.g. https://factory.example.com")
    args = parser.parse_args()
    url = urllib.parse.urlsplit(args.origin)
    if (url.scheme != "https" or not url.hostname or url.username is not None
            or url.path not in ("", "/") or url.query or url.fragment):
        parser.error("Use an HTTPS origin without credentials, path, query or fragment.")
    try:
        check_endpoints(args.origin.rstrip("/"), health_client())
    except (OSError, ValueError) as error:
        raise SystemExit(f"Factory health check failed. {error}") from error
    print("Session OK (200). MCP requires a key (401).")
