"""Tests only talk to this machine. A config.json or environment with real credentials must never
let a test reach the production database, Telegram or a mail server."""
import ipaddress
import os
import socket

import pytest

for name in list(os.environ):
    if name.startswith(('TELEGRAM_', 'SMTP_')):
        del os.environ[name]

_smoke = False


def _loopback(host):
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _guard(connect):
    def guarded(sock, address):
        if sock.family in (socket.AF_INET, socket.AF_INET6) and not _smoke:
            host = address[0]
            if not (host == 'localhost' or _loopback(host)):
                raise PermissionError(f'Tests may not connect to {host}. Mock it, or mark a read-only website test as smoke.')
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
