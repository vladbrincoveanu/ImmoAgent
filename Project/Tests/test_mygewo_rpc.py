"""Offline tests for mygewo's paginated RPC path (JSON-seroval decode + full crawl).

The production crawl no longer parses only the server-rendered first page — it
pages through mygewo's TanStack "server function", which returns a seroval-JSON
graph. These tests pin the decoder, the RPC-unit → Listing mapping, and the
pagination loop (dedup + stop condition) WITHOUT any network.
"""
import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from Application.scraping import genossenschaft_scraper as g  # noqa: E402


# --- seroval JSON node builders (mirror the live wire format) ------------------
def _str(s):  return {"t": 1, "s": s}
def _num(n):  return {"t": 0, "s": n}
_TRUE = {"t": 2, "s": 2}
_NULL = {"t": 2, "s": 0}


def _obj(i, fields):
    return {"t": 10, "i": i, "p": {"k": list(fields.keys()), "v": list(fields.values())}, "o": 0}


def _ref(i):
    return {"t": 3, "i": i}


def _unit(i, uuid, url, rooms, rent, area, zip_node, company_node, *,
          buyable=_NULL, capital="1000.00", street="Teststrasse 1",
          balcony=_NULL, terrace=_NULL, coordinates=_NULL,
          first_seen=_str("2024-01-01T00:00:00.000Z")):
    return _obj(i, {
        "uuid": _str(uuid), "url": _str(url), "buyable": buyable,
        "rooms": _str(rooms), "rent": _str(rent), "capital": _str(capital),
        "area": _str(area), "street": _str(street),
        "has_balcony": balcony, "has_terrace": terrace,
        "has_garden": _NULL, "has_loggia": _NULL,
        "company": company_node, "city": zip_node,
        "coordinates": coordinates, "first_seen": first_seen,
    })


def _city(i, zipcode):
    return _obj(i, {"id": _num(27), "name": _str("Wien"), "zipcode": _str(zipcode)})


def _company(i, name):
    return _obj(i, {"id": _num(13), "name": _str(name), "readable_url": _str("x.at")})


def _response(units, total, has_next):
    """Wrap units the way the live endpoint does: result.payload.{units,total,…}."""
    payload = _obj(2, {
        "units": {"t": 9, "i": 3, "a": units},
        "total": _num(total), "page": _num(0),
        "hasNextPage": _TRUE if has_next else _NULL,
    })
    result = _obj(1, {"payload": payload})
    return _obj(0, {"result": result, "error": _NULL, "context": _NULL})


def test_seroval_decode_resolves_back_references():
    # company defined once (i=50), reused by a bare back-ref on the second unit.
    comp = _company(50, "ÖVW")
    resp = _response([
        _unit(10, "u1", "https://oevw.at/a", "2.00", "600.00", "60.00", _city(60, "1210"), comp),
        _unit(11, "u2", "https://oevw.at/b", "3.00", "700.00", "70.00", _city(61, "1220"), _ref(50)),
    ], total=2, has_next=False)
    decoded = g._find_units_payload(g._seroval_json_decode(resp, {}))
    assert decoded["total"] == 2 and decoded["hasNextPage"] is None
    units = g._mygewo_units_from_rpc(decoded["units"])
    assert [u["company"] for u in units] == ["ÖVW", "ÖVW"]   # bare ref resolved
    assert [u["zipcode"] for u in units] == ["1210", "1220"]


def test_rpc_units_map_to_wien_rentals_and_drop_buy_and_nonwien():
    # Real mygewo EWKB point (little-endian, SRID 4326) -> lat 48.25254, lon 16.43728.
    ewkb = "0101000020E6100000E4310395F16F30404777103B53204840"
    resp = _response([
        _unit(10, "u1", "https://oevw.at/rental", "2.00", "600.00", "60.00",
              _city(60, "1210"), _company(50, "ÖVW"), terrace=_TRUE,
              coordinates=_str(ewkb), first_seen=_str("2026-07-20T12:08:02.203Z")),
        _unit(11, "u2", "https://wohnen.at/buy", "2.00", "800.00", "55.00",
              _city(61, "1220"), _company(51, "Neues Leben"), buyable=_TRUE),
        _unit(12, "u3", "https://gedesag.at/nö", "3.00", "700.00", "75.00",
              _city(62, "3100"), _company(52, "Gedesag")),
    ], total=3, has_next=False)
    decoded = g._find_units_payload(g._seroval_json_decode(resp, {}))
    listings = g._units_to_listings(g._mygewo_units_from_rpc(decoded["units"]), {})
    assert len(listings) == 1                         # buy + non-Wien dropped
    l = listings[0]
    assert l.bezirk == "1210" and l.bautraeger == "ÖVW"
    assert l.rooms == 2.0 and l.area_m2 == 60.0 and l.price_total == 600.0
    assert l.buyable is False and l.is_genossenschaft is True
    assert l.builder_url == "https://oevw.at/rental"
    assert "Terrasse" in (l.special_features or []) and l.balcony_terrace is True
    assert l.coordinates is not None
    assert round(l.coordinates.lat, 4) == 48.2525 and round(l.coordinates.lon, 4) == 16.4373
    assert l.coordinate_source == "publisher"
    assert l.first_seen_at == "2026-07-20T12:08:02.203Z"


def test_fetch_all_mygewo_pages_until_complete_and_dedups(monkeypatch):
    # 3 pages of 2 units each; last page repeats a uuid (dedup) and flips has_next.
    pages = {
        0: ([{"uuid": "a", "url": "https://b.at/a", "buyable": False, "rooms": "2.0",
              "rent": "500", "capital": "0", "area": "50", "street": "S1", "zipcode": "1100",
              "company": "B", "has_balcony": False, "has_terrace": False,
              "has_garden": False, "has_loggia": False},
             {"uuid": "b", "url": "https://b.at/b", "buyable": False, "rooms": "3.0",
              "rent": "600", "capital": "0", "area": "60", "street": "S2", "zipcode": "1110",
              "company": "B", "has_balcony": False, "has_terrace": False,
              "has_garden": False, "has_loggia": False}], 5, True),
        1: ([{"uuid": "c", "url": "https://b.at/c", "buyable": False, "rooms": "2.0",
              "rent": "700", "capital": "0", "area": "70", "street": "S3", "zipcode": "1120",
              "company": "B", "has_balcony": False, "has_terrace": False,
              "has_garden": False, "has_loggia": False},
             {"uuid": "d", "url": "https://b.at/d", "buyable": False, "rooms": "1.0",
              "rent": "400", "capital": "0", "area": "40", "street": "S4", "zipcode": "1130",
              "company": "B", "has_balcony": False, "has_terrace": False,
              "has_garden": False, "has_loggia": False}], 5, True),
        2: ([{"uuid": "d", "url": "https://b.at/d", "buyable": False, "rooms": "1.0",
              "rent": "400", "capital": "0", "area": "40", "street": "S4", "zipcode": "1130",
              "company": "B", "has_balcony": False, "has_terrace": False,
              "has_garden": False, "has_loggia": False},
             {"uuid": "e", "url": "https://b.at/e", "buyable": False, "rooms": "2.0",
              "rent": "550", "capital": "0", "area": "55", "street": "S5", "zipcode": "1200",
              "company": "B", "has_balcony": False, "has_terrace": False,
              "has_garden": False, "has_loggia": False}], 5, False),
    }
    calls = []

    def fake_page(states, page, feed=None):
        calls.append(page)
        # already in _mygewo_units shape; map to the raw-json shape fetch expects
        raw, total, nxt = pages[page]
        return [{**u} for u in raw], total, nxt

    monkeypatch.setattr(g, "_fetch_mygewo_page", fake_page)
    monkeypatch.setattr(g, "_mygewo_units_from_rpc", lambda units: list(units))  # already shaped
    monkeypatch.setattr(g, "fetch", lambda url: "<html></html>")  # no SSR network

    listings = g.fetch_all_mygewo("28_")
    assert calls == [0, 1, 2]                    # paged through all
    bez = sorted(l.bezirk for l in listings)
    assert bez == ["1100", "1110", "1120", "1130", "1200"]  # 5 unique, 'd' deduped


def test_fetch_all_mygewo_returns_partial_results_on_page_failure(monkeypatch):
    # Page 0 succeeds; page 1 raises (transient RPC hiccup) — must return page 0's
    # units instead of losing the whole crawl.
    page0 = [{"uuid": "a", "url": "https://b.at/a", "buyable": False, "rooms": "2.0",
              "rent": "500", "capital": "0", "area": "50", "street": "S1", "zipcode": "1100",
              "company": "B", "has_balcony": False, "has_terrace": False,
              "has_garden": False, "has_loggia": False}]

    def fake_page(states, page, feed=None):
        if page == 0:
            return [dict(page0[0])], 5, True
        raise ConnectionError("mygewo RPC unreachable")

    monkeypatch.setattr(g, "_fetch_mygewo_page", fake_page)
    monkeypatch.setattr(g, "_mygewo_units_from_rpc", lambda units: list(units))
    monkeypatch.setattr(g, "fetch", lambda url: "<html></html>")

    listings = g.fetch_all_mygewo("28_")
    assert len(listings) == 1 and listings[0].bezirk == "1100"


def test_fetch_all_mygewo_stops_on_max_pages(monkeypatch):
    # has_next never flips False and total never reached → must stop at the cap.
    def fake_page(states, page, feed=None):
        return ([{"uuid": f"u{page}", "url": f"https://b.at/{page}", "buyable": False,
                  "rooms": "2.0", "rent": "500", "capital": "0", "area": "50", "street": "S",
                  "zipcode": "1100", "company": "B", "has_balcony": False,
                  "has_terrace": False, "has_garden": False, "has_loggia": False}], 9999, True)
    monkeypatch.setattr(g, "_fetch_mygewo_page", fake_page)
    monkeypatch.setattr(g, "_mygewo_units_from_rpc", lambda units: list(units))
    monkeypatch.setattr(g, "fetch", lambda url: "<html></html>")
    listings = g.fetch_all_mygewo("28_")
    assert len(listings) == g._MYGEWO_MAX_PAGES     # capped, no infinite loop


def _ssr_unit(uuid="s1", zipcode="1150"):
    return {"uuid": uuid, "url": f"https://b.at/{uuid}", "buyable": False, "rooms": "2.0",
            "rent": "500", "capital": "0", "area": "50", "street": "S1", "zipcode": zipcode,
            "company": "B", "has_balcony": False, "has_terrace": False,
            "has_garden": False, "has_loggia": False}


def test_page0_rpc_failure_falls_back_to_ssr_page(monkeypatch):
    # mygewo redeploys → the pinned server-fn hash 404s. The crawl must degrade to
    # the SSR page instead of silently reporting an empty inventory.
    def fake_page(states, page, feed=None):
        raise ConnectionError("404 server-fn id stale")

    monkeypatch.setattr(g, "_fetch_mygewo_page", fake_page)
    monkeypatch.setattr(g, "fetch", lambda url: "<html>ssr</html>")
    monkeypatch.setattr(g, "_offer_url_map", lambda html: {})
    monkeypatch.setattr(g, "_mygewo_units", lambda html: [_ssr_unit()])

    listings = g.fetch_all_mygewo("28_")
    assert len(listings) == 1 and listings[0].bezirk == "1150"


def test_page0_empty_rpc_falls_back_to_ssr_page(monkeypatch):
    # RPC answers 200 but with zero units (shape drift) — same fallback path.
    monkeypatch.setattr(g, "_fetch_mygewo_page", lambda states, page, feed=None: ([], 0, False))
    monkeypatch.setattr(g, "fetch", lambda url: "<html>ssr</html>")
    monkeypatch.setattr(g, "_offer_url_map", lambda html: {})
    monkeypatch.setattr(g, "_mygewo_units", lambda html: [_ssr_unit("s2", "1160")])

    listings = g.fetch_all_mygewo("28_")
    assert len(listings) == 1 and listings[0].bezirk == "1160"


def test_dead_rpc_and_dead_ssr_raises_so_the_poll_fails_loudly(monkeypatch):
    # Both paths dead → must RAISE, so run_coop counts the adapter as failed and
    # exits non-zero rather than reporting "0 new listings" on a dead feed.
    def fake_page(states, page, feed=None):
        raise ConnectionError("404 server-fn id stale")

    monkeypatch.setattr(g, "_fetch_mygewo_page", fake_page)
    monkeypatch.setattr(g, "fetch", lambda url: "<html>ssr</html>")
    monkeypatch.setattr(g, "_offer_url_map", lambda html: {})
    monkeypatch.setattr(g, "_mygewo_units", lambda html: [])

    try:
        g.fetch_all_mygewo("28_")
    except RuntimeError as e:
        assert "no listings" in str(e)
    else:
        raise AssertionError("expected RuntimeError when RPC and SSR both yield nothing")


def test_max_pages_truncation_is_logged_as_error(monkeypatch, caplog):
    def fake_page(states, page, feed=None):
        return ([{**_ssr_unit(f"u{page}")}], 9999, True)
    monkeypatch.setattr(g, "_fetch_mygewo_page", fake_page)
    monkeypatch.setattr(g, "_mygewo_units_from_rpc", lambda units: list(units))
    monkeypatch.setattr(g, "fetch", lambda url: "<html></html>")
    with caplog.at_level("ERROR"):
        g.fetch_all_mygewo("28_")
    assert any("TRUNCATED" in r.message for r in caplog.records)


# --- the full read through a fake HTTP layer ----------------------------------
_NEW_ID = "ab" * 32
_SSR = '<link rel="modulepreload" href="/assets/api-Other1.js"><link rel="modulepreload" href="/assets/api-Units2.js">'
_UNITS_SCRIPT = ("var a=e().handler(t(`%s`)),o=e().handler(t(`%s`)),"
                 "c=(e,t=0)=>n({queryKey:[`units`,e,t],queryFn:()=>a({data:{search:e,page:t}})})"
                 % (_NEW_ID, "cd" * 32))


class _Reply:
    def __init__(self, text="", status=200):
        self.text, self.status_code = text, status

    def raise_for_status(self):
        if self.status_code >= 400:
            raise g.requests.HTTPError(f"{self.status_code} Client Error")


def _fake_site(monkeypatch, feed_reply):
    requested = []

    def get(url, headers=None, timeout=None):
        requested.append((url, headers))
        if "/_serverFn/" in url:
            return feed_reply(url)
        if url.endswith("api-Units2.js"):
            return _Reply(_UNITS_SCRIPT)
        if url.endswith("api-Other1.js"):
            return _Reply("var n=e().handler(t(`%s`))" % ("ef" * 32))
        return _Reply(_SSR)

    monkeypatch.setattr(g.requests, "get", get)
    return requested


def test_full_read_finds_the_feed_address_on_the_site_and_reads_every_page(monkeypatch):
    def feed_reply(url):
        page = int(url.split("%22s%22%3A")[-1].split("%7D")[0])  # the page number in the payload
        comp, units = _company(50, "B"), []
        for n in range(2):
            i = page * 2 + n
            units.append(_unit(10 + i, f"u{i}", f"https://b.at/{i}", "2.00", "600.00", "60.00",
                               _city(60 + i, "1100"), comp if not n else _ref(50)))
        return _Reply(g.json.dumps(_response(units, total=6, has_next=page < 2)))

    requested = _fake_site(monkeypatch, feed_reply)
    listings = g.fetch_all_mygewo("28_")

    feed_calls = [(url, headers) for url, headers in requested if "/_serverFn/" in url]
    assert len(listings) == 6 and len(feed_calls) == 3
    assert all(url.startswith(f"https://mygewo.at/_serverFn/{_NEW_ID}?") for url, _ in feed_calls)
    assert all(headers["Sec-Fetch-Site"] == "same-origin" for _, headers in feed_calls)


def test_refused_feed_falls_back_to_the_first_page_with_a_warning(monkeypatch, caplog):
    _fake_site(monkeypatch, lambda url: _Reply("Forbidden", 403))
    monkeypatch.setattr(g, "_offer_url_map", lambda html: {})
    monkeypatch.setattr(g, "_mygewo_units", lambda html: [_ssr_unit()])

    with caplog.at_level("WARNING"):
        listings = g.fetch_all_mygewo("28_")

    assert [ad.bezirk for ad in listings] == ["1150"]
    warnings = [r for r in caplog.records if "SSR fallback" in r.message]
    assert warnings and all(r.levelname == "WARNING" for r in caplog.records)


def test_unreadable_site_scripts_keep_the_last_known_feed_address(monkeypatch, caplog):
    monkeypatch.setattr(g, "fetch", lambda url: "<html></html>")
    with caplog.at_level("WARNING"):
        assert g._mygewo_feed_url("<html></html>") == g._MYGEWO_SERVERFN
    assert any("last known" in r.message for r in caplog.records)
