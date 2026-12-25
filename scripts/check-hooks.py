"""Exercise signed intake, four-way replay, scheduling and restarts in a disposable project."""
import argparse
import concurrent.futures
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import signal
import subprocess
import tempfile
import time
import urllib.request
import urllib.error

from check_health import health_client


def check(binary, duration):
    secret = secrets.token_hex(32)
    env = {k: v for k, v in os.environ.items() if not k.startswith('FACTORY_')}
    env['FACTORY_HOOK_TICKET'] = secret
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / 'factory.yaml'
        subprocess.run([binary, 'init'], cwd=directory, env=env, check=True)
        path.write_text(path.read_text().replace('enabled: false', 'enabled: true')
                        .replace('0 9 * * 1-5', '* * * * *'))
        start = time.monotonic()
        expected = set()
        slots = set()
        round_id = 0
        while True:
            with subprocess.Popen([binary, 'serve', '--local-no-auth', '--port', '0'], cwd=directory, env=env,
                                  stderr=subprocess.PIPE, text=True) as server:
                try:
                    message = server.stderr.readline().strip()
                    assert message.startswith('Factory is ready at '), message
                    url = message.split()[-1]
                    client = health_client(urllib.request.ProxyHandler({}))

                    def request(endpoint, body=None, headers=None, status=200):
                        req = urllib.request.Request(url + endpoint, body, headers or {})
                        try:
                            with client.open(req, timeout=10) as res:
                                assert res.status == status, res.status
                                return json.load(res)
                        except urllib.error.HTTPError as error:
                            if error.code != status:
                                raise
                            return None

                    def event(number, invalid=False):
                        body = json.dumps({'id': str(number), 'text': f'Issue {number}'}).encode()
                        ts = str(int(time.time()))
                        data = f'{ts}.studio.ticket.'.encode() + body
                        mac = hmac.new(secret.encode(), data, hashlib.sha256).hexdigest()
                        return request('/hooks/studio/ticket', body, {
                            'X-Factory-Timestamp': ts,
                            'X-Factory-Signature': 'sha256=' + ('0' * 64 if invalid else mac)
                        }, 401 if invalid else 200)

                    request('/api/v1/state', headers={'Origin': 'https://example.org'}, status=403)
                    event(-1, invalid=True)
                    event(0)
                    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
                        receipts = list(pool.map(event, [round_id] * 4))
                    assert len({r['id'] for r in receipts}) == 1
                    expected.add(f'Issue {round_id}')
                    slots.add(int(time.time() // 60))
                    deadline = time.monotonic() + 8
                    while True:
                        tasks = request('/api/v1/state')['tasks']
                        roots = [t for t in tasks if not t['parent']]
                        reviews = [t for t in tasks if t['parent']]
                        hooks = [t for t in roots if t['input'].startswith('Issue ')]
                        scheduled = [t for t in roots if t['input'].startswith('Review overnight')]
                        assert len(hooks) == len(expected) and {t['input'] for t in hooks} == expected
                        assert all(t['workspace'] == 'studio' for t in tasks)
                        assert all(t['agent'] == 'writer' for t in roots)
                        assert all(t['board'] == 'specs' and not t['agent'] and t['status'] == 'review'
                                   for t in reviews)
                        if len(scheduled) >= len(slots) and all(t['status'] == 'completed' for t in roots):
                            assert sorted(t['parent'] for t in reviews) == sorted(t['id'] for t in roots)
                            break
                        assert time.monotonic() < deadline, (len(scheduled), len(slots))
                        time.sleep(.25)
                    assert len(scheduled) == len({t['created'] // 60 for t in scheduled})
                    print(f'{round_id+1} starts, {len(hooks)} distinct events, {len(scheduled)} schedule slots, '
                          f'{time.monotonic()-start:.1f}s elapsed', flush=True)
                    remaining = duration - (time.monotonic() - start)
                    if remaining <= 0:
                        break
                    time.sleep(min(remaining, 58))
                    round_id += 1
                finally:
                    if server.poll() is None:
                        server.send_signal(signal.SIGINT)
                        server.wait(timeout=10)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--binary', default='target/debug/factory', type=Path)
    parser.add_argument('--seconds', default=0, type=int)
    args = parser.parse_args()
    check(args.binary.resolve(), args.seconds)
