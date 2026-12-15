# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

XOXO Pastry — a Hawaii home-bakery marketing site **with a real online ordering system**. Static front end (no framework, no build step) served from **GitHub Pages** at the custom domain `xoxopastry.com` (see [CNAME](CNAME)); all dynamic behavior is backed by **Supabase** (Postgres + PostgREST + Auth + pg_net). See [ARCHITECTURE.md](ARCHITECTURE.md) for the original design notes.

Deploy = `git push origin main`. There is nothing to build; GitHub Pages serves the repo root verbatim.

## Stack & layout

- **Front end:** plain HTML/CSS + vanilla JS (ES5-ish IIFEs, no bundler, no npm). Two pages:
  - [index.html](index.html) — marketing site + public order form. Loads [script.js](script.js) (sticky nav, floating "Order now" button that hides while `#order` is on screen, reveal-on-scroll), [js/config.js](js/config.js), [js/menu.js](js/menu.js) (draws `#menu` from the database), [js/order-form.js](js/order-form.js).
  - [admin.html](admin.html) — owner-only dashboard with two tabs: **Orders** ([js/admin.js](js/admin.js)) and **Menu** ([js/admin-menu.js](js/admin-menu.js)). Loads [vendor/supabase.js](vendor/supabase.js) (the supabase-js lib, only used here) and `js/config.js`. `admin.js` shares its client as `window.XOXOAdmin = { sb, toast }`.
- **Styles:** [styles.css](styles.css) (site), [admin.css](admin.css) (dashboard).
- **Backend:** Supabase project ref `xlicuyemmiapundcqqqf`. SQL lives in [db/migrations/](db/migrations/).
- **Config:** [js/config.js](js/config.js) ships the Supabase URL + **anon/publishable key**. This is intentionally public — **RLS is the only gate**. Never put the `service_role` key, access tokens, or the Telegram bot token in this repo.

## How ordering works (the core flow)

```
order form ──GET PostgREST──► products/product_flavors/product_addons   (RLS: public read of active rows)
order form ──POST rpc/place_order(jsonb)──► orders + order_items        (the ONLY write path)
admin.html ──GET orders + order_items──► dashboard                      (RLS: admins only, via is_admin())
admin.html ──UPDATE orders(status, deposit_paid)──► status changes      (RLS: admins only)
```

- **`place_order(jsonb)` is the single write entry point** ([db/migrations/0001_orders_schema.sql](db/migrations/0001_orders_schema.sql)). No API role can `INSERT` into orders directly. It validates everything server-side and, crucially, **resolves all prices server-side** from `products`/`product_flavors`/`product_addons` — the client-shown totals are estimates only. It also enforces date ≥ tomorrow (Hawaii / `Pacific/Honolulu` time), phone format, delivery-requires-address, and a per-phone flood guard (max 8 orders / 24h).
- `place_order` reports failures by **raising string error codes** (`BAD_PHONE`, `DATE_TOO_SOON`, `UNKNOWN_PRODUCT`, `FLAVOR_REQUIRED`, `RATE_LIMITED`, etc.). [js/order-form.js](js/order-form.js) `handleRpcError()` maps each code to a user-facing message — **keep those two lists in sync** when you change the RPC's error codes.
- The catalog fetch is a hand-written PostgREST `select` string in `loadCatalog()` ([js/order-form.js](js/order-form.js)). If you add a catalog column the form needs, update that select string too.
- Order numbers start at 101; deposit is **20%** of the subtotal. Orders are **never deleted** — cancellation is `status = 'cancelled'`. Lifecycle: `new → confirmed → in_progress → ready → completed` (or `cancelled`).
- **`products.min_qty` is a per-order minimum, not a per-line one** ([0013](db/migrations/0013_per_product_minimums_and_fruit_by_piece.sql)). One form row carries exactly one flavor, so the 4-cookie minimum has to be satisfied by 4 rows of 1 as readily as by 1 row of 4 — the RPC sums `order_items.quantity` per product *after* writing the items and only then checks `min_qty` and the 200 cap (`BAD_QTY` / `QTY_TOO_MANY`, both with `hint = product_id`). `validate()` in [js/order-form.js](js/order-form.js) mirrors this via `productTotals()`. Per line the RPC only enforces 1..200 — **don't move the minimum back onto the line**, it is what blocked mixed-flavor orders.
- Anything sold "by the box" that customers may want to mix is modelled as **two catalog rows — a box and a per-piece twin** ([0014](db/migrations/0014_box_and_per_piece_variants.sql)): `fruit-desserts-box` $90 for 9 / `fruit-desserts` $10, `ny-cookies-box` $32 for 4 / `ny-cookies` $8. The box price is N × the base piece price, so the two paths agree on money (the fruit box was 7 for $100 in [0016](db/migrations/0016_fruit_box_price_100.sql), then 10 for $100, then one piece per flavor — 9 for $90 — in [0022](db/migrations/0022_fruit_box_of_9_price_90.sql)). A box's size lives in `products.name`/`note` and its price on the product *and* on every one of its flavor rows (`price_override`), so change all of them, plus the menu copy; `sort` keeps each pair adjacent in the dropdown. Boxes carry an `Assorted` flavor (one flavor for the whole box, or our pick); the per-piece rows deliberately don't. Tartlets were taken off the menu in [0020](db/migrations/0020_retire_tartlets.sql) — the `tartlets` row is kept with `active = false` because past orders reference it (retire products this way; never delete them). Donut Cake followed in [0021](db/migrations/0021_retire_donut_cake_and_flavors.sql), along with single flavors; `product_flavors` has no `active` flag and nothing references it, so retired flavors are deleted and the migration lists their old prices for restoring.
- **The public order form is pickup-only.** It always submits `fulfillment: 'pickup'` (the pickup/delivery toggle and address field were removed; a notice tells customers to message on WhatsApp to arrange delivery). The DB enum + RPC still support `delivery`/`delivery_address` (for manual/admin or future use), so the schema is unchanged — don't "fix" the unused delivery code paths.
- **Vacations / pausing orders = rows in `store_closures`** ([0019](db/migrations/0019_store_closures.sql); `starts_on`..`ends_on`, inclusive, Hawaii dates). While today is inside a closure, `place_order` raises `STORE_CLOSED` and the form shows the `#oform-closed` "we're on a short break" panel instead of the form; otherwise a pickup date inside a closure raises `DATE_CLOSED`. Ordering re-opens by itself the day after `ends_on` — no deploy needed to pause/resume, just insert/delete a row.
- The form is built to accept future channels (WhatsApp/Instagram/etc.) hitting the same RPC with `channel`/`external_ref`/`meta` — schema already supports it.

## Google Ads / analytics & the /thank-you page

- The Google tag `G-3TVH94LNMW` (GA4 + Google Ads) is on `index.html`, `thank-you.html` and `privacy.html` (never `admin.html`): gtag.js loads async from googletagmanager.com, and the usual inline snippet lives in [js/analytics.js](js/analytics.js). It only reports on the live hostname, and sends a GA4 `contact` event on WhatsApp/SMS/Instagram clicks.
- The **Meta Pixel `1485503546755774`** is on the same three pages: Meta's base code lives in [js/meta-pixel.js](js/meta-pixel.js) (same live-hostname gate, sends `PageView` and `Contact` on WhatsApp/SMS/Instagram clicks), plus a `<noscript>` image right after `<body>`. The Meta `Purchase` (value = subtotal, `eventID` `xoxo-<order#>`) is sent by [js/thank-you.js](js/thank-you.js) next to the GA4 `purchase`, under the same once-per-order `reported` flag. Purchase/Contact are set up in code, so don't also add them in Meta's codeless Event Setup Tool (double counting). [privacy.html](privacy.html) discloses the pixel.
- **These three public pages have no CSP** — the owner had it removed (Oct 2026) because it kept blocking Meta's Event Setup Tool (`www.facebook.com/signals/iwl.js`) and Google hits (`analytics.google.com`, `www.google.<country>`). Don't re-add one without asking; if you do, it must allow every Google tag and Meta host or tracking silently breaks. `admin.html` keeps its strict CSP.
- **A real order redirects to `/thank-you`** (`goToThankYou()` in `order-form.js`, data handed over via `sessionStorage['xoxo_last_order']`, rendered by [js/thank-you.js](js/thank-you.js)). That page load is the **Google Ads purchase conversion (URL rule on `https://xoxopastry.com/thank-you`)** — don't rename the page or turn it back into an in-page panel. GitHub Pages serves `thank-you.html` at the extensionless URL; plain `py -m http.server` doesn't, so the redirect 404s in that local preview.
- The old in-page success panel in `index.html` is now only shown for the honeypot (so bots never count as conversions). **The Zelle/Venmo payment block is duplicated** in `index.html` and `thank-you.html` — change payment details in both.
- [privacy.html](privacy.html) (required once ads/analytics collect data), [robots.txt](robots.txt), [sitemap.xml](sitemap.xml) and a schema.org `Bakery` JSON-LD block in `index.html` support SEO. The business is pickup in **Honolulu, Oahu** — copy, meta and JSON-LD say so.

## Admin dashboard

Supabase email+password auth. Access is gated by the `is_admin()` SQL function checking the signed-in email against the `admin_users` allow-list (RLS). To add an admin: insert the email into `admin_users`, then that person signs up on `admin.html` with the same email. On orders, admins are granted `UPDATE` only on `orders(status, deposit_paid)`; the menu/catalog rights from 0027 are listed in "Menu in the database" below.

## Telegram notifications

[db/migrations/0007_telegram_notify.sql](db/migrations/0007_telegram_notify.sql): an `AFTER UPDATE` trigger (`orders_telegram_notify`) fires when `place_order` writes the totals (`subtotal_estimate` goes `NULL → value`) and posts a formatted (Russian-language) order card to the XOXO Pastry Telegram group via the Bot API using `pg_net` (async — a failed send never rolls back the order). Admin status/deposit edits don't re-fire it. **Secrets (`telegram_bot_token`, `telegram_chat_id`) live in the `app_config` table, not in the repo** — that table has RLS on with no policies, so only `SECURITY DEFINER` functions can read it.

**Reliability / retry (0009).** The database→`api.telegram.org` TLS handshake via `pg_net` intermittently *hangs* until timeout (measured ~1 in 6; worse on the cold connections typical of spaced-out real orders), so a single fire-and-forget send silently loses notifications — and a bigger timeout doesn't help. [db/migrations/0009_telegram_notify_retry_outbox.sql](db/migrations/0009_telegram_notify_retry_outbox.sql) fixes this with a retry/outbox:
- `orders` has `tg_request_id` / `tg_delivered` / `tg_attempts` / `tg_last_attempt`.
- The trigger delegates to `tg_try_send(order_id)` (build message via `tg_order_message`, `net.http_post`, record the attempt) — instant send on the happy path.
- A **pg_cron** job `telegram-retry-sweep` runs `tg_deliver_pending()` every minute: marks orders delivered once Telegram returns `200`, and re-sends the stalled ones (90 s after the prior attempt, up to 10 attempts). It **stops on the first 200 → no duplicates**.
- New orders default `tg_delivered=false`; all pre-0009 orders were backfilled to `true` so the sweep only acts on new orders.
- Debugging: `net._http_response` holds pg_net outcomes (status_code / error_msg) for recent requests — the place to see what Telegram actually returned. The whole notify path is `SECURITY DEFINER` with `EXECUTE` revoked from `anon`/`authenticated`.

**Forum topics (0012).** The group has forum **topics** enabled, which made it a **supergroup and changed the chat_id** (`-5529291589` → `-1003962640420`) — enabling topics on any Telegram group does this, so if notifications suddenly stop, re-check `app_config.telegram_chat_id`. Order cards are routed to the **"Orders" topic** via `app_config.telegram_orders_topic_id` (= `message_thread_id`, currently `4`; General=1, Ideas=2). `tg_try_send` adds `message_thread_id` to the send when that key is set; unset → posts to General. To re-route, just change the key. The bot must be a member with rights to post in that topic.

## Database: migrations are a record, not the source of truth

Migrations are applied to the live Supabase project via the **Supabase MCP server** (`.mcp.json` → `mcp__supabase__apply_migration` / `execute_sql`), not by any local migration runner. **The live database is the source of truth for function bodies.** Some files in [db/migrations/](db/migrations/) only record the *schema delta* — e.g. [0005](db/migrations/0005_add_product_addons.sql)/[0006](db/migrations/0006_addon_flavor_scope.sql) note that the full add-on-aware `place_order` body was applied directly via MCP, so reading the `.sql` files alone will not give you the current `place_order`. When changing DB logic, inspect the live function (via MCP `execute_sql`) and add a new numbered file documenting the change.

**To change the menu or prices:** the owner does it in **admin.html → Menu** (since [0027](db/migrations/0027_menu_admin_and_sold_out.sql)); add-ons (`product_addons`) are still edited in Supabase directly. See "Menu in the database" below.

## Menu in the database, Sold out (0027)

- **`menu_sections` / `menu_items` are the source of truth for the `#menu` section.** [js/menu.js](js/menu.js) fetches them (anon, RLS shows only visible rows) and replaces the static cards in `index.html`; if the fetch fails or returns nothing, the static cards stay — they are only a no-JS / outage fallback now and will drift from the database, which is fine.
- A card's **`sells`** (jsonb) lists the order-form rows it stands for: `[{"p":"basque","f":"Pistachio"}]` (one flavor) or `[{"p":"meringue-roll"}]` (whole product). Fruit/cookie flavor cards sell both the piece and the box flavor; the box card sells the box product.
- **`products.sold_out` / `product_flavors.sold_out` are derived — never write them.** `menu_sync_availability()` (statement triggers on `menu_items`, `menu_sections`, `product_flavors` insert/delete) sets a row sold out when some card sells it and every such card is off (sold_out, hidden, or in a hidden section); a product with flavors is also sold out when all its flavors are. Rows no card sells stay orderable.
- Public RLS hides sold-out rows (`products_public_read` = `active and not sold_out`, `flavors_public_read` = `not sold_out`), so the order form **and the iPhone app** stop offering them with no code change. `place_order` bypasses RLS, so the `order_items_refuse_sold_out` BEFORE INSERT trigger raises **`SOLD_OUT`** (hint = product id); `handleSoldOut()` in `order-form.js` shows it.
- Renaming a flavor (`product_flavor_renamed` trigger) rewrites the cards' `sells` and `product_addons.flavor`. Deleting a flavor leaves its links in place, so re-adding the same name re-attaches the card.
- Admin rights added by 0027 (all via `is_admin()` RLS): full CRUD on menu tables (a section with cards can't be deleted — FK restrict), insert/update on `products` (column grants exclude `sold_out`; no delete — retire with `active = false`; new ids must match `products_id_slug`), insert/update/delete on `product_flavors`, upload to the public Storage bucket **`menu-photos`** (photos are resized to 1000 px JPEG in the browser; `menu_items.image_url` must be `images/...` or that bucket's public URL — check constraint).
- admin.html's CSP `img-src` allows `blob:` (photo preview) and the Supabase origin (bucket photos).

## Pickup weekdays (0030 — APPLIED and site code pushed 15.12.2026)

Applied by the owner pressing Run in the dashboard SQL editor, after a dry run (the script ended in a forced `raise exception`, so the one implicit transaction rolled back): Monday Mochi → `DAY_UNAVAILABLE`, Wednesday Mochi + Christmas Box → ok. Counts before = after: 123 orders, 231 order_items, 22 products; 6 products have `{0,3}`; anon reads `pickup_days` (HTTP 200). The dry run used up order number 263 from the sequence (sequences don't roll back) — the next real order is #264, #263 never existed.

Owner's request: **Mochi Cheesecake only for a Wednesday or Sunday pickup** (it is made for the Windward Mall farmers' market; other days it may not be ready). [db/migrations/0030_pickup_days.sql](db/migrations/0030_pickup_days.sql):

- `products.pickup_days smallint[]` — Postgres weekday numbers (0 = Sunday … 6 = Saturday), `NULL` = any day. The six `mochi-cheesecake-*` products get `{0,3}`. Admins can write the column (column grant), anon reads it.
- `order_items_check_pickup_day` — BEFORE INSERT trigger on `order_items` (next to the Sold-out one): reads `orders.needed_date`, raises **`DAY_UNAVAILABLE`** (hint = product id) → the whole `place_order` rolls back. `place_order` itself is not changed.
- [js/order-form.js](js/order-form.js): the row note says "Pickup on Wednesdays and Sundays only."; `validate()` blocks other days; `handleRpcError` maps `DAY_UNAVAILABLE`; `window.XOXOOrderDays.allowed()` tells [js/datepicker.js](js/datepicker.js) which weekdays to leave open (only Wed/Sun while a Mochi is in the order). Until 0030 runs, the catalog request with `pickup_days` gets HTTP 400 and the form reloads it without the column (every day open) — so the code can ship before or after the SQL.
- [js/admin-menu.js](js/admin-menu.js): "Pickup days" checkboxes in *Edit order form option* (all ticked = any day), a "Pickup: Wed, Sun" tag in the list; a **new option created from a card copies the days of the other products in that section** (a new Mochi flavor card is Wed/Sun automatically). Hidden until 0030 runs.
- Tested 15.12: SQL on local Postgres (PGlite) — Mochi refused Mon/Tue/Thu/Fri/Sat, accepted Wed/Sun, other products any day, bad arrays refused, file re-runnable; the form in headless Chrome against the live catalog (with and without the column mocked; every `place_order` intercepted, no real order).
- The iPhone app (not released) doesn't know `pickup_days` yet: the server would refuse a Mochi on a wrong day, the app would show a generic error. Add it there before release.

## Menu images / photo pipeline (Python)

Two distinct, manually-run pipelines using Pillow (and `rembg` for cutouts). They are not part of any automated build.

- [scripts/build-menu.py](scripts/build-menu.py) — generator of the **static fallback** menu cards (the live menu comes from the database since 0027 — new cards and photos are added in admin.html → Menu, not here). The big per-flavor menu card grid in `index.html` (the `#menu` section) is generated from the `MENU` list in this script, written to `_menu_snippet.html`, and pasted into `index.html` by hand. It also resizes/compresses each photo into [images/menu/](images/menu/) and appends a **content-hash `?v=` query** to each `<img src>` for cache-busting (so swapping a photo doesn't serve stale cached images). Run: `py scripts/build-menu.py "<source photos dir>"`.
- [scripts/process-photos.py](scripts/process-photos.py) — background-removal pipeline (rembg/u2net) that centers a subject on a warm-cream gradient; produces square product shots. Requires `pip install rembg pillow numpy onnxruntime scipy`.

When you edit menu items in `index.html`, prefer editing `scripts/build-menu.py` and regenerating the snippet rather than hand-editing the generated card markup, so the two stay consistent.

## Security model (don't weaken these)

- Strict CSP in [admin.html](admin.html): `default-src 'none'`, `script-src 'self'`, `connect-src` limited to the Supabase project origin. No third-party scripts there. (The public pages have no CSP — see the analytics section above.)
- All untrusted text (customer names, notes, addresses) is rendered with `textContent` / DOM APIs in [js/admin.js](js/admin.js) — never `innerHTML`. Keep it that way.
- RLS is the security boundary, not the front end. `orders`/`order_items` are unreadable by `anon`; `admin_users` and `app_config` are unreachable through the API entirely.

## Local preview

Open over HTTP, not `file://` (`fetch` to Supabase and admin's CSP need a real origin), e.g. from the repo root: `py -m http.server 8000` then visit `http://localhost:8000/`. There are no automated tests, linters, or a build step in this project.
