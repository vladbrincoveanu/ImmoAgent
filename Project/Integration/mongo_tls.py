"""Client certificate for remote MongoDB jobs. Atlas and local workers need no files."""
from base64 import b64decode
from contextlib import contextmanager
import json
import os


@contextmanager
def _pem(contents):
    # The Linux runners can give PyMongo a file path without storing PEMs on disk.
    fd = os.memfd_create("mongo-tls")
    try:
        os.fchmod(fd, 0o600)
        data = contents.encode()
        if os.write(fd, data) != len(data):
            raise OSError("Incomplete MongoDB certificate")
        yield f"/proc/self/fd/{fd}"
    finally:
        os.close(fd)


@contextmanager
def mongo_tls():
    secret = os.environ.get("MONGODB_TLS")
    if not secret:
        yield {}
        return

    try:
        bundle = json.loads(b64decode(secret, validate=True))
        ca, cert, key = (bundle[name] for name in ("ca", "cert", "key"))
        if not all(isinstance(value, str) and value for value in (ca, cert, key)):
            raise ValueError
    except (ValueError, KeyError, TypeError):
        raise ValueError("Invalid MONGODB_TLS") from None

    # PyMongo reads these synchronously into its SSLContext at construction.
    with _pem(ca) as issuer, _pem(cert + "\n" + key) as client:
        yield {"tls": True, "tlsCAFile": issuer, "tlsCertificateKeyFile": client}
