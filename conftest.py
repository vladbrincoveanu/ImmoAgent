"""Tests open no connections. A config.json or environment with real credentials must never let a test
reach the production database, Telegram or a mail server. The database may run on this machine, so
localhost is refused too. Only TEST_MONGODB_URI, naming a throwaway local server, opens its one port."""
import ipaddress
import os
import socket
from urllib.parse import urlsplit

import pytest

for name in list(os.environ):
    if name.startswith(('TELEGRAM_', 'SMTP_', 'MONGODB_')):
        del os.environ[name]

_test_port = None
if uri := os.environ.get('TEST_MONGODB_URI'):
    # A throwaway server needs no login, so an address with one is probably a real database.
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.exit('TEST_MONGODB_URI must be a throwaway server: mongodb://127.0.0.1:<port>/... without a login', 4)
    _test_port = urlsplit(uri).port
    os.environ['MONGODB_URI'] = uri

_smoke = False


def _loopback(host):
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _guard(connect):
    def guarded(sock, address):
        host, port = address[:2] if sock.family in (socket.AF_INET, socket.AF_INET6) else (address, None)
        if host == 'localhost' or _loopback(host):
            allowed = port == _test_port
        else:
            allowed = _smoke and port in (80, 443)
        if not allowed:
            raise PermissionError(f'Tests may not connect to {host}:{port}. Mock it, mark a read-only website test as '
                                  'smoke, or set TEST_MONGODB_URI to a throwaway local MongoDB.')
        return connect(sock, address)
    return guarded


socket.socket.connect = _guard(socket.socket.connect)
socket.socket.connect_ex = _guard(socket.socket.connect_ex)


@pytest.hookimpl(wrapper=True)
def pytest_runtest_protocol(item):
    global _smoke
    _smoke = item.get_closest_marker('smoke') is not None
    try:
        return (yield)
    finally:
        _smoke = False
