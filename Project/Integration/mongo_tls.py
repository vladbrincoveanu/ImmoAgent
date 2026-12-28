"""Client certificate for remote MongoDB jobs. Atlas and local workers need no files."""
from base64 import b64decode
from contextlib import contextmanager
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory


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
    with TemporaryDirectory() as directory:
        issuer = Path(directory) / "ca.pem"
        client = Path(directory) / "client.pem"
        issuer.write_text(ca)
        client.write_text(cert + "\n" + key)
        yield {"tls": True, "tlsCAFile": str(issuer), "tlsCertificateKeyFile": str(client)}
