import sys
import os
from unittest.mock import MagicMock, patch

import pytest
from pymongo.errors import ConnectionFailure, DuplicateKeyError

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))

from Application import main as main_module
from Integration import mongodb_handler as mongodb_handler_module
from Domain.listing import Listing
from Domain.sources import Source


def test_save_listings_uses_configured_mongodb_uri_by_default():
    target_uri = "mongodb://atlas.example/immo"
    handler = MagicMock()
    collection = handler.collection
    collection.find_one.return_value = None

    listing = Listing(
        url="https://example.test/listing-1",
        source=Source.WILLHABEN,
        title="Test flat",
        price_total=210000,
        area_m2=70.0,
    )

    with patch.object(main_module, "load_config", return_value={"mongodb_uri": target_uri}), \
            patch.object(mongodb_handler_module, "MongoDBHandler", return_value=handler) as handler_cls, \
            patch.object(main_module, "geocode_listing", return_value={"coordinate_source": "none"}):
        assert main_module.save_listings_to_mongodb([listing]) == 1

    handler_cls.assert_called_once_with(uri=target_uri, db_name="immo", collection_name="listings")
    handler.close.assert_called_once()


def test_atlas_uses_driver_certificate_validation():
    uri = 'mongodb+srv://cluster.mongodb.net/immo?retryWrites=true'
    with patch.object(mongodb_handler_module, 'MongoClient') as connect:
        handler = mongodb_handler_module.MongoDBHandler(uri=uri, maintain_indexes=False)
        assert connect.call_args.args == (uri,)
        assert not connect.call_args.kwargs.get('tlsAllowInvalidCertificates')
        handler.close()


def test_database_failure_returns_zero_for_direct_callers_but_stops_delivery(caplog):
    handler = MagicMock()
    handler.collection.find_one.side_effect = ConnectionFailure('private connection details')
    ad = Listing('https://example.test/flat', Source.WILLHABEN, price_total=250000, area_m2=65)
    with patch.object(mongodb_handler_module, 'MongoDBHandler', return_value=handler), \
            patch.object(main_module, 'geocode_listing'):
        assert main_module.save_listings_to_mongodb([ad], 'mongodb://fake/') == 0
        with pytest.raises(RuntimeError, match='MongoDB'):
            main_module.save_listings_to_mongodb([ad], 'mongodb://fake/', raise_on_error=True)
    assert handler.close.call_count == 2
    assert 'ConnectionFailure' in caplog.text and 'private connection details' not in caplog.text


@pytest.mark.parametrize('same_url', [True, False])
def test_concurrent_insert_continues_only_for_the_same_url(same_url):
    handler = MagicMock()
    handler.collection.find_one.side_effect = [None, None, {'_id': 123} if same_url else None, None, None]
    handler.collection.insert_one.side_effect = [DuplicateKeyError('race'), MagicMock(inserted_id=456)]
    ads = [Listing(f'https://example.test/{n}', Source.WILLHABEN, price_total=250000, area_m2=65) for n in (1, 2)]
    with patch.object(mongodb_handler_module, 'MongoDBHandler', return_value=handler), \
            patch.object(main_module, 'geocode_listing'):
        if not same_url:
            with pytest.raises(RuntimeError, match='MongoDB'):
                main_module.save_listings_to_mongodb(ads, 'mongodb://fake/', raise_on_error=True)
            handler.close.assert_called_once()
            return
        assert main_module.save_listings_to_mongodb(ads, 'mongodb://fake/', raise_on_error=True) == 1
    assert handler.collection.find_one.call_args_list[2].args[0] == {'url': ads[0].url}
    assert handler.collection.insert_one.call_args.args[0]['url'] == ads[1].url
    handler.close.assert_called_once()


def test_actions_keeps_tls_credentials_in_memory_only_while_opening(monkeypatch):
    from base64 import b64encode
    from pathlib import Path
    from Application import waitlist_mail

    if not hasattr(os, "memfd_create"):
        pytest.skip("GitHub MongoDB jobs run on Linux")
    monkeypatch.setenv("MONGODB_TLS", b64encode(b'{"ca":"issuer","cert":"client","key":"private"}').decode())
    paths = []

    def check(uri, **options):
        assert options["tls"] is True
        ca, client = Path(options["tlsCAFile"]), Path(options["tlsCertificateKeyFile"])
        assert ca.read_text() == "issuer"
        assert client.read_text() == "client\nprivate"
        assert all("memfd:" in os.readlink(path) and path.stat().st_mode & 0o077 == 0 for path in (client, ca))
        paths.extend([ca, client])
        return MagicMock()

    uri = "mongodb://db.example.org:443/immo?tls=true"
    with patch.object(mongodb_handler_module, 'MongoClient', side_effect=check), \
            patch.object(waitlist_mail, 'MongoClient', side_effect=check):
        mongodb_handler_module.MongoDBHandler(uri=uri, maintain_indexes=False)
        waitlist_mail.mail_client(uri)
    assert len(paths) == 4 and all(not p.exists() for p in paths)
