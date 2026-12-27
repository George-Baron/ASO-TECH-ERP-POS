# Storefront test: store.html in a real browser with a simulated Supabase (REST + RPC). Run: python3 tests/storefront_test.py
import json, re, sys, os
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PRODS = [{"id": f"P{i}", "name": f"Item {i}", "category": "Food" if i % 2 else "Home", "price": 100 * i, "stock": 5 if i != 3 else 0, "img": "https://x.test/i.jpg" if i == 1 else "", "descr": ""} for i in range(1, 31)]
PRODS[1]["name"] = "<img src=x onerror=window.PWNED=1>Evil"
orders, calls, res = {}, [], []
def ok(n, c, v=""): res.append(("PASS " if c else "FAIL ") + n + ("" if c else "  " + str(v)))
def handler(route):
    req = route.request; u = urlparse(req.url); q = parse_qs(u.query)
    def js(o, s=200): route.fulfill(status=s, content_type="application/json", headers={"access-control-allow-origin": "*"}, body=json.dumps(o))
    if req.method == "OPTIONS": return route.fulfill(status=204, headers={"access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*"})
    if u.path.endswith("/rest/v1/web_products"):
        rows = list(PRODS)
        if "category" in q and q["category"][0].startswith("eq."): rows = [r for r in rows if r["category"] == q["category"][0][3:]]
        if "name" in q and q["name"][0].startswith("ilike."): t = q["name"][0][6:].strip("*").lower(); rows = [r for r in rows if t in r["name"].lower()]
        calls.append(("products", req.url))
        if q.get("select") == ["category"]: return js([{"category": r["category"]} for r in rows])
        off, lim = int(q.get("offset", ["0"])[0]), int(q.get("limit", ["24"])[0]); return js(rows[off:off + lim])
    if u.path.endswith("/rpc/place_order"):
        p = json.loads(req.post_data)["payload"]; calls.append(("place", p))
        if p["client_key"] in orders: return js(orders[p["client_key"]])
        if p["items"][0]["p"] == "P3": return js({"message": "Sorry, Item 3 is not available in that quantity."}, 400)
        r = {"order_no": "WEB-000001", "token": "a" * 32, "total": 100 * p["items"][0]["q"] + 500, "pay_method": p["pay_method"], "repeat": False}; orders[p["client_key"]] = r; return js(r)
    if u.path.endswith("/rpc/track_order"):
        t = json.loads(req.post_data)["tok"]
        return js({"order_no": "WEB-000001", "status": "packed", "pay_status": "unpaid", "pay_method": "cod", "total": 700, "first_name": "Ada", "items": [{"name": "Item 1", "q": 2}]} if t == "a" * 32 else None)
    if u.path.endswith("/functions/v1/paystack-init"): calls.append(("init", req.post_data)); return js({"url": "https://checkout.paystack.com/abc"})
    route.fulfill(status=404, body="")
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={"width": 390, "height": 800}); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("dialog", lambda d: d.accept())
    pg.route("**/*", lambda r: handler(r) if ("/rest/v1/" in r.request.url or "/functions/v1/" in r.request.url) else r.continue_())
    pg.route("https://checkout.paystack.com/**", lambda r: r.fulfill(status=200, body="<h1>paystack page</h1>"))
    pg.goto("file://" + ROOT + "/store.html"); pg.wait_for_selector(".card")
    ok("first page shows 24 products", pg.locator(".card").count() == 24, pg.locator(".card").count())
    ok("product names are escaped (no script from data)", pg.evaluate("window.PWNED") is None and "Evil" in pg.content())
    ok("sold-out item cannot be added", pg.locator("button:disabled", has_text="Sold out").count() == 1)
    ok("low stock shown", "5 left" in pg.inner_text("#main"))
    pg.click("#more"); pg.wait_for_function("document.querySelectorAll('.card').length===30"); ok("show more loads the rest (30)", True)
    pg.click(".cats button:has-text('Home')"); pg.wait_for_function("document.querySelectorAll('.card').length===15"); ok("category filter (15 Home items)", True)
    pg.fill("#q", "Item 1"); pg.wait_for_timeout(700); n = pg.locator(".card").count(); ok("search narrows results", 0 < n < 15, n)
    pg.fill("#q", "*,%(x"); pg.wait_for_timeout(700); ok("odd search characters are stripped from the query", any(c[1].endswith("name=ilike.*x*") for c in calls if c[0] == "products"), [c[1][-60:] for c in calls if c[0]=="products"][-1])
    pg.fill("#q", ""); pg.wait_for_timeout(700); pg.click(".cats button:has-text('All')"); pg.wait_for_selector(".card")
    pg.click("button[data-add='P1']"); pg.click("button[data-add='P1']"); ok("cart counts 2", "Cart (2)" in pg.inner_text("#cartBtn"))
    for _ in range(5): pg.click("button[data-add='P1']") if pg.locator("button[data-add='P1']").count() else None
    ok("cannot exceed stock (5)", "Cart (5)" in pg.inner_text("#cartBtn"), pg.inner_text("#cartBtn"))
    pg.reload(); pg.wait_for_selector(".card"); ok("cart survives a reload", "Cart (5)" in pg.inner_text("#cartBtn"))
    pg.click("#cartBtn"); pg.click("button[data-m='0']"); pg.click("button[data-m='0']"); pg.click("button[data-m='0']"); ok("minus lowers quantity", "Cart (2)" in pg.inner_text("#cartBtn"))
    pg.click("button[data-x='checkout']"); pg.fill("[name=name]", "Ada Obi"); pg.fill("[name=phone]", "08031234567"); pg.fill("[name=address]", "12 Marina Road"); pg.select_option("[name=pay]", "cod")
    pg.click("#place"); pg.wait_for_selector("text=Order received")
    pl = [c for c in calls if c[0] == "place"][0][1]
    ok("only product ids and quantities are sent as items (no price)", pl["items"] == [{"p": "P1", "q": 2}], pl["items"])
    ok("confirmation shows order number and tracking link", "WEB-000001" in pg.inner_text("#dlgin") and "?track=" + "a" * 32 in pg.inner_html("#dlgin"))
    ok("cart emptied after the order", "Cart (0)" in pg.inner_text("#cartBtn"))
    pg.click("button[data-x='close']")
    # failure path: product 3 is sold out server side (force it into the cart)
    pg.evaluate("localStorage.setItem('cart',JSON.stringify([{id:'P3',name:'Item 3',price:300,q:1,stock:9}]))"); pg.reload(); pg.wait_for_selector(".card")
    pg.click("#cartBtn"); pg.click("button[data-x='checkout']"); ok("details remembered for next time", pg.input_value("[name=name]") == "Ada Obi")
    pg.click("#place"); pg.wait_for_selector(".err:has-text('not available')"); ok("server refusal is shown, form stays usable", pg.locator("#place").is_enabled())
    # card payment
    pg.evaluate("localStorage.setItem('cart',JSON.stringify([{id:'P1',name:'Item 1',price:100,q:1,stock:9}]))"); pg.reload(); pg.wait_for_selector(".card")
    pg.click("#cartBtn"); pg.click("button[data-x='checkout']"); pg.select_option("[name=pay]", "paystack"); pg.click("#place"); pg.wait_for_selector("h1:has-text('paystack page')", timeout=5000)
    ok("card order goes to the Paystack page", "checkout.paystack.com" in pg.url, pg.url)
    ok("init sent only order number and token", set(json.loads([c for c in calls if c[0] == "init"][0][1]).keys()) == {"order_no", "token"})
    # tracking
    pg.goto("file://" + ROOT + "/store.html?track=" + "a" * 32); pg.wait_for_selector("h2:has-text('WEB-000001')")
    ok("tracking page shows status steps and no address/phone", pg.locator(".steps .on").count() == 3 and "Marina" not in pg.content() and "0803" not in pg.content(), pg.locator(".steps .on").count())
    pg.goto("file://" + ROOT + "/store.html?track=" + "b" * 32); pg.wait_for_selector(".err:has-text('not found')"); ok("wrong token says not found", True)
    pg.goto("file://" + ROOT + "/store.html?track=<script>alert(1)</script>"); pg.wait_for_selector(".card"); ok("bad token is ignored, store loads", True)
    ok("no page errors", not errs, errs)
    pg.screenshot(path="/tmp/store_mobile.png"); b.close()
print("\n".join(res)); print("errors", [r for r in res if r.startswith("FAIL")] and "FAILED" or "none")
sys.exit(1 if any(r.startswith("FAIL") for r in res) else 0)
