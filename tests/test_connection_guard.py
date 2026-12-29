"""The live database can run on the machine the tests run on: conftest.py must refuse it there too."""
import os
import socket

import pytest


def refused(address, family=socket.AF_INET):
    for method in ('connect', 'connect_ex'):
        with socket.socket(family) as sock, pytest.raises(PermissionError, match='Tests may not connect'):
            getattr(sock, method)(address)


@pytest.mark.parametrize('smoke', [False, pytest.param(True, marks=pytest.mark.smoke)])
def test_databases_are_refused_wherever_they_listen(smoke):
    with socket.create_server(('127.0.0.1', 0)) as server:  # A free port, so never the one in TEST_MONGODB_URI.
        port = server.getsockname()[1]
        refused(('127.0.0.1', port))
        refused(('localhost', port))
    refused(('::1', port, 0, 0), socket.AF_INET6)
    refused(('192.0.2.1', 27017))
    refused('/tmp/mongodb-27017.sock', socket.AF_UNIX)


def test_only_the_test_setting_names_a_database():
    assert os.environ.get('MONGODB_URI') == os.environ.get('TEST_MONGODB_URI')
