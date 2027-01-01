"""Run only on a disposable CI machine, as root. Installs the real services next to a stand-in database gateway."""
from pathlib import Path
import re
import shutil
import ssl
import subprocess
import sys
import threading
import time
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy/vps/web'))
import web

ONLY_DATABASE = """global
    maxconn 400
    nbthread 2
    ssl-default-bind-options ssl-min-ver TLSv1.2 no-tls-tickets
defaults
    mode tcp
    timeout connect 5s
    timeout client 10m
    timeout server 10m
    timeout client-fin 10s
    timeout server-fin 10s
listen immo
    bind 95.216.219.187:443 ssl crt /run/credentials/immo-db-tls.service/server.pem ca-file /run/credentials/immo-db-tls.service/immo-client-ca.crt verify required
    server mongo 127.0.0.1:27018
"""
GATEWAY_UNIT = """[Service]
DynamicUser=yes
LoadCredential=server.pem:/etc/immo-mongod/edge/server.pem
LoadCredential=immo-client-ca.crt:/etc/immo-mongod/edge/immo-client-ca.crt
ExecStart=/usr/sbin/haproxy -db -f /opt/immo-db-tls/haproxy.cfg
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
ProtectSystem=strict
RestrictAddressFamilies=AF_INET AF_UNIX AF_NETLINK
"""
EDGE = Path('/etc/immo-mongod/edge')


def sh(command, **options):
    return subprocess.run(['bash', '-euo', 'pipefail', '-c', command], check=True, text=True, timeout=120, **options)


def database():
    """A client with its certificate reads through the public port, as the GitHub jobs do."""
    result = sh(f"docker run --rm --network host -v {EDGE}:/edge:ro {MONGO} mongosh --quiet "
                f"'mongodb://{web.ADDRESS}:443/immo?tls=true&directConnection=true&tlsCAFile=/edge/server.crt"
                "&tlsCertificateKeyFile=/edge/client.pem' --eval 'db.runCommand({ping: 1}).ok'", capture_output=True)
    assert result.stdout.strip().endswith('1'), result.stdout


def page(path='/api/destinations', scheme='https'):
    # Redirects from http end on https, so both need to accept the throwaway certificate.
    with urllib.request.urlopen(f'{scheme}://{web.SITE}{path}', timeout=20,
                                context=ssl._create_unverified_context()) as response:
        return response.status, response.geturl(), response.read().decode()


def relabel(archive, version, broken=False):
    folder = Path('/tmp/relabel')
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    sh(f'tar xzf {archive} -C {folder}')
    (folder / 'REVISION').write_text(version)
    if broken:
        # Looks alive, but cannot read the database.
        (folder / 'server.js').write_text("require('http').createServer((q, s) => "
                                          "s.writeHead(q.url === '/api/destinations' ? 200 : 503).end('{}'))"
                                          ".listen(process.env.PORT, '127.0.0.1')")
    sh(f'tar czf /tmp/{version}.tar.gz -C {folder} .')
    return Path(f'/tmp/{version}.tar.gz')


def main(archive, version):
    assert web.hashlib.sha256(ONLY_DATABASE.encode()).hexdigest() == web.OLD_GATEWAY_SHA256
    sh(f"ip address add {web.ADDRESS}/32 dev lo; echo '{web.ADDRESS} {web.SITE} www.{web.SITE}' >> /etc/hosts")
    EDGE.mkdir(parents=True)
    sh(f"""cd {EDGE}
        new() {{ openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 "$@" 2>/dev/null; }}
        new -keyout server.key -out server.crt -subj /CN=immo-server -addext 'subjectAltName=IP:{web.ADDRESS}'
        new -keyout client.key -out immo-client-ca.crt -subj /CN=client
        cat server.crt server.key > server.pem; cat immo-client-ca.crt client.key > client.pem; chmod 644 *""")
    Path('/etc/immo-mongod/MONGODB_URI').write_text('mongodb://127.0.0.1:27018/immo?directConnection=true\n')
    sh(f'docker run -d --name mongo --network host {MONGO} --bind_ip 127.0.0.1 --port 27018')
    web.GATEWAY.parent.mkdir()
    web.GATEWAY.write_text(ONLY_DATABASE)
    Path('/etc/systemd/system/immo-db-tls.service').write_text(GATEWAY_UNIT)
    sh('systemctl daemon-reload; systemctl start immo-db-tls; '
       'timeout 30 bash -c "until docker exec mongo mongosh --port 27018 --quiet --eval 1 >/dev/null 2>&1; do sleep 1; done"')
    database()

    web.install(Path(archive), version)
    # A timer can start a separate updater immediately on an already booted runner.
    assert not web.active('immo-web-update.timer')
    assert not web.active('immo-caddy')
    database()
    # No real certificate here. Everything else about Caddy is as in production.
    Path('/etc/immo-web/none.caddy').write_text('# none\n')
    sh("""mkdir -p /etc/systemd/system/immo-caddy.service.d
        printf '[Service]\nEnvironment=IMMO_WEB_ISSUER=internal IMMO_WEB_ISSUER_OPTIONS=/etc/immo-web/none.caddy\n' \
          > /etc/systemd/system/immo-caddy.service.d/test.conf
        systemctl daemon-reload; systemctl start immo-caddy; sleep 3""")
    for path in ('/', '/de', '/dashboard', '/dashboard/map', '/coop', '/legal', '/api/listings/top?limit=1'):
        assert page(path)[0] == 200, path
    assert page('/revision.txt')[2].strip() == version  # web-live.yml compares this with the release.
    script = re.search(r'/_next/static/chunks/app/[^"\\]+\.js', page('/dashboard')[2])[0]
    assert page(script)[0] == 200
    assert page('/api/saved-searches/confirm')[1] == f'https://{web.SITE}/?confirmed=error'
    assert page('/de?a=1', 'http')[1] == f'https://{web.SITE}/de?a=1'
    database()
    # The running site is another user and sees neither homes, other processes nor the operator's files.
    user = sh('ps -o user= -p "$(systemctl show -P MainPID immo-web@1)"', capture_output=True).stdout.strip()
    assert user not in ('root', ''), user

    failures, done = [], threading.Event()

    def visit():
        while not done.is_set():
            try:
                assert page('/robots.txt')[0] == 200
            except Exception as error:
                failures.append(repr(error))
            time.sleep(0.05)

    visitor = threading.Thread(target=visit)
    visitor.start()
    try:
        other, broken = 'b' * 40, 'c' * 40
        web.unpack(relabel(archive, other), other)
        web.switch(other)
        web.unpack(relabel(archive, broken, broken=True), broken)
        real, clock = web.time.monotonic, iter(range(0, 10_000, 30))
        web.time.monotonic = lambda: next(clock)  # Do not wait out the full 90 seconds.
        try:
            web.switch(broken)
        except SystemExit as error:
            assert 'did not become healthy' in str(error)
        else:
            raise AssertionError('The broken release went live')
        finally:
            web.time.monotonic = real
        assert web.record()['version'] == other
        web.rollback()
        assert web.record()['version'] == version
    finally:
        done.set()
        visitor.join()
    assert not failures, failures[:3]
    database()

    web.uninstall()
    assert web.GATEWAY.read_text() == ONLY_DATABASE
    database()
    print('Installed, updated without a failed request, refused a broken release, rolled back and uninstalled.')


if __name__ == '__main__':
    MONGO = sys.argv[3]
    main(*sys.argv[1:3])
