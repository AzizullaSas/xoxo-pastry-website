/* XOXO Pastry — public order form.
   Fetches the catalog from Supabase, renders the items repeater,
   validates client-side and submits through the place_order RPC.
   Prices shown here are estimates; the server resolves real prices. */
(function () {
  'use strict';

  const WHATSAPP_URL = 'https://wa.me/19167799058';
  // One row = one flavor, so a mixed box of 11 fruit desserts already costs 11 rows.
  const MAX_ROWS = 14;
  const PHONE_RE = /^[0-9+() .\-]{7,24}$/;
  const NETWORK_MSG = 'We could not send your order. Please try again, or';
  const RATE_MSG = 'Looks like several orders came from this number today.' +
    ' To be safe,';
  const MENU_CHANGED_MSG = 'Our menu just changed — please reload the page and try again.';

  const els = {};
  let products = [];
  let closures = []; // [{ starts_on, ends_on }] — today and later, from store_closures
  let rowSeq = 0;
  let sending = false;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  /* ---------- bootstrap ---------- */

  function init() {
    const card = document.querySelector('.oform');
    if (!card) return;

    els.loading = document.getElementById('oform-loading');
    els.fallback = document.getElementById('oform-fallback');
    els.closed = document.getElementById('oform-closed');
    els.closedText = document.getElementById('oform-closed-text');
    els.success = document.getElementById('oform-success');
    els.successTitle = document.getElementById('oform-success-title');
    els.successText = document.getElementById('oform-success-text');
    els.payAmount = document.getElementById('oform-pay-amount');
    els.payNum = document.getElementById('oform-pay-num');
    els.payWa = document.getElementById('oform-pay-wa');
    els.form = document.getElementById('order-form');
    els.rows = document.getElementById('oform-rows');
    els.add = document.getElementById('oform-add');
    els.rowTemplate = document.getElementById('oform-row-template');
    els.date = document.getElementById('oform-date');       // hidden value (YYYY-MM-DD), driven by datepicker.js
    els.dateBtn = document.getElementById('oform-date-btn'); // visible trigger — where date errors are shown
    els.name = document.getElementById('oform-name');
    els.phone = document.getElementById('oform-phone');
    els.instagram = document.getElementById('oform-instagram');
    els.notes = document.getElementById('oform-notes');
    els.honeypot = document.getElementById('oform-website');
    els.total = document.getElementById('oform-total');
    els.formError = document.getElementById('oform-form-error');
    els.submit = document.getElementById('oform-submit');

    const cfg = window.XOXO_CONFIG || {};
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) return; // keep fallback visible

    els.fallback.hidden = true;
    els.loading.hidden = false;
    els.date.min = hawaiiTomorrow();

    wireEvents();
    loadCatalog(cfg);
  }

  function wireEvents() {
    els.add.addEventListener('click', () => addRow());
    els.form.addEventListener('submit', onSubmit);
  }

  function loadCatalog(cfg) {
    const headers = {
      apikey: cfg.SUPABASE_ANON_KEY,
      Authorization: 'Bearer ' + cfg.SUPABASE_ANON_KEY
    };
    const catalogUrl = (extra) => cfg.SUPABASE_URL +
      '/rest/v1/products?select=id,name,unit,base_price,min_qty,note,sort,' + extra +
      'product_flavors(name,price_override,sort),product_addons(name,price,sort,flavor)' +
      '&active=is.true&order=sort';
    // pickup_days comes with db/migrations/0030. Until that runs, PostgREST answers 400
    // for the unknown column — then load the catalog without it (every day allowed).
    const catalogReq = fetch(catalogUrl('pickup_days,'), { headers })
      .then((res) => (res.status === 400 ? fetch(catalogUrl(''), { headers }) : res));
    const closuresUrl = cfg.SUPABASE_URL +
      '/rest/v1/store_closures?select=starts_on,ends_on&ends_on=gte.' + hawaiiToday() +
      '&order=starts_on';
    // Closures are a nicety (place_order enforces them anyway), so a failed fetch
    // just means no closures rather than the fallback panel.
    const closuresReq = fetch(closuresUrl, { headers })
      .then((res) => (res.ok ? res.json() : []))
      .catch(() => []);
    Promise.all([catalogReq, closuresReq])
      .then(([res, closureData]) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        closures = Array.isArray(closureData) ? closureData : [];
        return res.json();
      })
      .then((data) => {
        if (!Array.isArray(data) || data.length === 0) throw new Error('empty catalog');
        products = data.map(normalizeProduct);
        const current = closureOn(hawaiiToday());
        if (current) {
          showClosed(current);
        } else {
          showForm();
        }
      })
      .catch(showFallback);
  }

  function normalizeProduct(raw) {
    const flavors = (raw.product_flavors || [])
      .slice()
      .sort((a, b) => (a.sort || 0) - (b.sort || 0))
      .map((f) => ({
        name: f.name,
        price: f.price_override == null ? Number(raw.base_price) : Number(f.price_override)
      }));
    const addons = (raw.product_addons || [])
      .slice()
      .sort((a, b) => (a.sort || 0) - (b.sort || 0))
      .map((a) => ({ name: a.name, price: Number(a.price), flavor: a.flavor || null }));
    // Weekdays it can be picked up (0 = Sunday … 6 = Saturday); null = any day.
    const days = Array.isArray(raw.pickup_days)
      ? raw.pickup_days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      : [];
    return {
      id: raw.id,
      name: raw.name,
      note: raw.note || '',
      basePrice: Number(raw.base_price),
      minQty: Math.max(1, parseInt(raw.min_qty, 10) || 1),
      pickupDays: days.length ? days : null,
      flavors,
      addons
    };
  }

  /* ---------- pickup weekdays ---------- */

  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  // [0, 3] -> "Wednesdays and Sundays" (Monday-first, like the calendar).
  function daysText(days) {
    const names = days.slice()
      .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
      .map((d) => DAY_NAMES[d] + 's');
    if (names.length <= 1) return names.join('');
    return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  }

  function weekdayOf(iso) {
    return new Date(iso + 'T00:00:00Z').getUTCDay();
  }

  // Products in the order that can only be picked up on some weekdays.
  function restrictedProducts() {
    const seen = new Map();
    rowList().forEach((row) => {
      const p = productById(rowProduct(row).value);
      if (p && p.pickupDays && !seen.has(p.id)) seen.set(p.id, p);
    });
    return Array.from(seen.values());
  }

  // Weekdays every product in the order allows (null = no limit). Read by datepicker.js.
  function allowedDays() {
    let allowed = null;
    restrictedProducts().forEach((p) => {
      allowed = allowed ? allowed.filter((d) => p.pickupDays.indexOf(d) !== -1) : p.pickupDays.slice();
    });
    return allowed;
  }

  // The first product in the order that can't be picked up on `iso`, or null.
  function productBlockingDate(iso) {
    if (!iso) return null;
    const dow = weekdayOf(iso);
    return restrictedProducts().find((p) => p.pickupDays.indexOf(dow) === -1) || null;
  }

  function dayMessage(p) {
    return p.name + ' is available for pickup on ' + daysText(p.pickupDays) +
      ' only. Please pick one of those days.';
  }
  const DAY_MSG_RE = / is available for pickup on .+ only\. Please pick one of those days\.$/;

  window.XOXOOrderDays = { allowed: allowedDays };

  // After the products change: flag an already chosen date that no longer fits.
  function checkChosenDate() {
    const errorEl = document.getElementById('oform-date-error');
    const p = productBlockingDate(els.date.value);
    if (p) {
      fieldError(els.dateBtn, errorEl, dayMessage(p));
    } else if (!errorEl.hidden && DAY_MSG_RE.test(errorEl.textContent)) {
      // only our own weekday message — leave "too soon" / "we are away" alone
      errorEl.hidden = true;
      errorEl.textContent = '';
      els.dateBtn.removeAttribute('aria-invalid');
    }
  }

  /* ---------- view switches ---------- */

  function showFallback() {
    els.loading.hidden = true;
    els.form.hidden = true;
    els.fallback.hidden = false;
  }

  function showClosed(closure) {
    els.loading.hidden = true;
    els.form.hidden = true;
    els.success.hidden = true;
    if (closure) {
      els.closedText.textContent = 'Our team is away until ' + prettyDate(closure.ends_on) +
        ', so online ordering is paused. We take orders again from ' +
        prettyDate(addDays(closure.ends_on, 1)) +
        ' — message us on WhatsApp and we will get back to you.';
    }
    els.closed.hidden = false;
  }

  function showForm() {
    els.loading.hidden = true;
    els.form.hidden = false;
    addRow();
  }

  function showSuccess(result) {
    els.form.hidden = true;
    var num = result.order_number;
    var dep = '$' + money(Number(result.deposit_due) || 0);
    els.successTitle.textContent = 'Order #' + num + ' received!';
    if (els.payAmount) { els.payAmount.textContent = dep; }
    if (els.payNum) { els.payNum.textContent = String(num); }
    if (els.payWa) {
      var msg = 'Hi! Order #' + num + ' — sending the ' + dep +
        ' deposit now. Here is my payment screenshot:';
      els.payWa.href = WHATSAPP_URL + '?text=' + encodeURIComponent(msg);
    }
    els.success.hidden = false;
    els.successTitle.focus();
  }

  // Real orders land on /thank-you: that page load is the Google Ads purchase
  // conversion (URL rule). The in-page panel above is kept only for the honeypot,
  // so bots never trigger a conversion. If the redirect can't carry the order
  // (storage blocked), thank-you.js falls back to generic copy.
  function goToThankYou(result) {
    try {
      sessionStorage.setItem('xoxo_last_order', JSON.stringify({
        order_number: result.order_number,
        deposit_due: Number(result.deposit_due) || 0
      }));
    } catch (e) { /* storage unavailable — page still works */ }
    location.assign('thank-you');
  }

  /* ---------- item rows ---------- */

  function rowList() {
    return Array.from(els.rows.querySelectorAll('.oform-row'));
  }

  function addRow() {
    if (rowList().length >= MAX_ROWS) return;

    const frag = els.rowTemplate.content.cloneNode(true);
    const row = frag.querySelector('.oform-row');
    rowSeq += 1;
    const idBase = 'oform-r' + rowSeq;

    labelField(row, '.oform-row__product', idBase + '-product');
    labelField(row, '.oform-row__flavor', idBase + '-flavor');
    labelField(row, '.oform-row__qty', idBase + '-qty');
    row.querySelector('.oform-row__error').id = idBase + '-error';
    // tie the row's qty input to its error message so screen readers announce it
    rowQty(row).setAttribute('aria-describedby', idBase + '-error');

    const productSelect = rowProduct(row);
    products.forEach((p) => {
      productSelect.appendChild(option(p.id, productOptionLabel(p)));
    });

    productSelect.addEventListener('change', () => syncRowProduct(row));
    rowFlavor(row).addEventListener('change', () => {
      const p = productById(rowProduct(row).value);
      if (p) renderRowAddons(row, p);
      refreshRowPrice(row);
    });
    rowQty(row).addEventListener('input', () => refreshRowPrice(row));
    row.querySelector('.oform-row__remove').addEventListener('click', () => {
      row.remove();
      syncRowChrome();
      updateSummary();
      checkChosenDate();
    });

    els.rows.appendChild(frag);
    syncRowProduct(row);
    syncRowChrome();
  }

  function labelField(row, selector, id) {
    const field = row.querySelector(selector);
    const control = field.querySelector('select, input');
    control.id = id;
    field.querySelector('label').htmlFor = id;
  }

  function option(value, text) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = text;
    return opt;
  }

  function rowProduct(row) { return row.querySelector('.oform-row__product select'); }
  function rowFlavor(row) { return row.querySelector('.oform-row__flavor select'); }
  function rowQty(row) { return row.querySelector('.oform-row__qty input'); }

  function productById(id) {
    return products.find((p) => p.id === id) || null;
  }

  function productOptionLabel(p) {
    if (!p.flavors.length) return p.name + ' — $' + money(p.basePrice);
    const lowest = p.flavors.reduce((min, f) => Math.min(min, f.price), Infinity);
    const highest = p.flavors.reduce((max, f) => Math.max(max, f.price), -Infinity);
    // "from" only when the flavors actually differ in price
    return p.name + (lowest === highest ? ' — $' : ' — from $') + money(lowest);
  }

  function flavorOptionLabel(p, flavor) {
    if (flavor.price !== p.basePrice) return flavor.name + ' — $' + money(flavor.price);
    return flavor.name;
  }

  function syncRowProduct(row) {
    const p = productById(rowProduct(row).value);
    if (!p) return;

    const flavorSelect = rowFlavor(row);
    flavorSelect.textContent = '';
    p.flavors.forEach((f) => flavorSelect.appendChild(option(f.name, flavorOptionLabel(p, f))));
    const hasFlavors = p.flavors.length > 0;
    row.classList.toggle('oform-row--noflavor', !hasFlavors);
    flavorSelect.disabled = !hasFlavors;
    flavorSelect.required = hasFlavors;

    const note = row.querySelector('.oform-row__note');
    if (note) {
      const text = [p.note, p.pickupDays ? 'Pickup on ' + daysText(p.pickupDays) + ' only.' : '']
        .filter(Boolean).join(' · ');
      note.textContent = text;
      note.hidden = !text;
    }

    // Minimums are counted over the whole order (see validate), so only the first
    // row of a product starts at its minimum — extra flavor rows start at 1.
    const qty = rowQty(row);
    qty.min = '1';
    qty.value = String(hasOtherRowFor(row, p) ? 1 : p.minQty);

    renderRowAddons(row, p);
    refreshRowPrice(row);
    checkChosenDate();
  }

  function hasOtherRowFor(row, p) {
    return rowList().some((r) => r !== row && rowProduct(r).value === p.id);
  }

  // Add-ons can be scoped to a flavor (a.flavor === null means whole product).
  function applicableAddons(row, p) {
    const flavor = rowFlavor(row).disabled ? null : rowFlavor(row).value;
    return p.addons.filter((a) => a.flavor == null || a.flavor === flavor);
  }

  function renderRowAddons(row, p) {
    const wrap = row.querySelector('.oform-row__addons');
    if (!wrap) return;
    wrap.textContent = '';
    const list = applicableAddons(row, p);
    list.forEach((a) => {
      const label = document.createElement('label');
      label.className = 'oform-addon';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = a.name;
      cb.dataset.price = String(a.price);
      cb.addEventListener('change', () => refreshRowPrice(row));
      label.appendChild(cb);
      label.appendChild(document.createTextNode(' Add ' + a.name + ' (+$' + money(a.price) + ')'));
      wrap.appendChild(label);
    });
    wrap.hidden = list.length === 0;
  }

  function rowAddonTotal(row) {
    let sum = 0;
    row.querySelectorAll('.oform-row__addons input:checked').forEach((cb) => {
      sum += Number(cb.dataset.price) || 0;
    });
    return sum;
  }

  function rowUnitPrice(row) {
    const p = productById(rowProduct(row).value);
    if (!p) return 0;
    let base = p.basePrice;
    if (p.flavors.length) {
      const chosen = p.flavors.find((f) => f.name === rowFlavor(row).value);
      base = chosen ? chosen.price : p.basePrice;
    }
    return base + rowAddonTotal(row);
  }

  function rowLineTotal(row) {
    const qty = parseInt(rowQty(row).value, 10);
    return rowUnitPrice(row) * (qty > 0 ? qty : 0);
  }

  function refreshRowPrice(row) {
    row.querySelector('.oform-row__price').textContent = '$' + money(rowLineTotal(row));
    updateSummary();
  }

  function syncRowChrome() {
    const rows = rowList();
    rows.forEach((row) => {
      row.querySelector('.oform-row__remove').hidden = rows.length === 1;
    });
    els.add.hidden = rows.length >= MAX_ROWS;
  }

  /* ---------- per-product quantities ---------- */

  // product id -> { product, qty (summed over every row), row (its first row) }.
  // Quantity limits are checked against these totals, never against a single row.
  function productTotals() {
    const totals = new Map();
    rowList().forEach((row) => {
      const p = productById(rowProduct(row).value);
      if (!p) return;
      const entry = totals.get(p.id) || { product: p, qty: 0, row: row };
      const qty = parseInt(rowQty(row).value, 10);
      if (Number.isInteger(qty) && qty > 0) entry.qty += qty;
      totals.set(p.id, entry);
    });
    return totals;
  }

  function minQtyMessage(p) {
    const msg = 'Minimum ' + p.minQty + ' ' + p.name + ' per order';
    return p.flavors.length > 1
      ? msg + ' — mix as many flavors as you like, just add a row for each.'
      : msg + '.';
  }

  function maxQtyMessage(p) {
    return 'Maximum 200 ' + p.name +
      ' per order — for bigger orders, message us on WhatsApp.';
  }

  /* ---------- summary ---------- */

  function currentTotal() {
    return round2(rowList().reduce((sum, row) => sum + rowLineTotal(row), 0));
  }

  function updateSummary() {
    const total = currentTotal();
    els.total.textContent = 'Estimated total $' + money(total) +
      ' · 20% deposit $' + money(round2(total * 0.2)) + ' confirms your order';
  }

  /* ---------- helpers ---------- */

  function hawaiiToday() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Honolulu' })
      .format(new Date()); // "YYYY-MM-DD"
  }

  function hawaiiTomorrow() {
    return addDays(hawaiiToday(), 1);
  }

  function addDays(iso, n) {
    const d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  // "Sunday, October 18" for a YYYY-MM-DD string.
  function prettyDate(iso) {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric'
    }).format(new Date(iso + 'T00:00:00Z'));
  }

  // The closure covering a YYYY-MM-DD date (bounds inclusive), or null.
  function closureOn(iso) {
    return closures.find((c) => iso >= c.starts_on && iso <= c.ends_on) || null;
  }

  function closedDateMessage(c) {
    return 'We are away ' + prettyDate(c.starts_on) + ' – ' + prettyDate(c.ends_on) +
      '. Please pick another date.';
  }

  function money(n) {
    return Number.isInteger(n) ? String(n) : n.toFixed(2);
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  /* ---------- errors ---------- */

  function clearErrors() {
    els.form.querySelectorAll('.oform__error').forEach((el) => {
      el.hidden = true;
      el.textContent = '';
    });
    els.form.querySelectorAll('[aria-invalid]').forEach((el) => {
      el.removeAttribute('aria-invalid');
    });
  }

  function fieldError(input, errorEl, message) {
    errorEl.textContent = message;
    errorEl.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    return input;
  }

  function rowError(row, message) {
    const qty = rowQty(row);
    const errorEl = row.querySelector('.oform-row__error');
    return fieldError(qty, errorEl, message);
  }

  function formError(message, withWhatsApp) {
    els.formError.textContent = message;
    if (withWhatsApp) {
      els.formError.appendChild(document.createTextNode(' '));
      const link = document.createElement('a');
      link.href = WHATSAPP_URL;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'message us on WhatsApp';
      els.formError.appendChild(link);
      els.formError.appendChild(document.createTextNode('.'));
    }
    els.formError.hidden = false;
    return null;
  }

  /* ---------- submit ---------- */

  function onSubmit(event) {
    event.preventDefault();
    if (sending) return;
    clearErrors();

    if (els.honeypot.value.trim() !== '') {
      // Bot filled the trap: pretend everything went fine, send nothing.
      showSuccess({
        order_number: 100 + Math.floor(Math.random() * 900),
        deposit_due: round2(currentTotal() * 0.2)
      });
      return;
    }

    const payload = collectPayload();
    const firstInvalid = validate(payload);
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }
    send(payload);
  }

  function collectPayload() {
    const payload = {
      customer_name: els.name.value.trim(),
      customer_phone: els.phone.value.trim(),
      fulfillment: 'pickup',
      needed_date: els.date.value,
      items: rowList().map((row) => {
        const item = {
          product_id: rowProduct(row).value,
          quantity: parseInt(rowQty(row).value, 10) || 0
        };
        if (!rowFlavor(row).disabled) item.flavor = rowFlavor(row).value;
        const addons = Array.from(row.querySelectorAll('.oform-row__addons input:checked'))
          .map((cb) => cb.value);
        if (addons.length) item.addons = addons;
        return item;
      })
    };
    const contact = els.instagram.value.trim();
    if (contact) payload.customer_contact = contact;
    const notes = els.notes.value.trim();
    if (notes) payload.notes = notes;
    return payload;
  }

  // Returns the first invalid control (to focus), or null when all good.
  function validate(payload) {
    let firstInvalid = null;
    const mark = (control) => { firstInvalid = firstInvalid || control; };

    rowList().forEach((row) => {
      const qty = parseInt(rowQty(row).value, 10);
      if (!productById(rowProduct(row).value)) return;
      if (!Number.isInteger(qty) || qty < 1) {
        mark(rowError(row, 'Please enter how many you would like.'));
      }
    });

    // Minimums apply to the product across the whole order, not to each row, so
    // four cookies split over four flavors (four rows of 1) is a valid order.
    productTotals().forEach((entry) => {
      if (entry.qty < entry.product.minQty) {
        mark(rowError(entry.row, minQtyMessage(entry.product)));
      } else if (entry.qty > 200) {
        mark(rowError(entry.row, maxQtyMessage(entry.product)));
      }
    });

    if (!payload.needed_date) {
      mark(fieldError(els.dateBtn, document.getElementById('oform-date-error'), 'Please pick a date.'));
    } else if (payload.needed_date < els.date.min) {
      mark(fieldError(els.dateBtn, document.getElementById('oform-date-error'),
        'We need at least 1 day notice (Hawaii time).'));
    } else if (closureOn(payload.needed_date)) {
      mark(fieldError(els.dateBtn, document.getElementById('oform-date-error'),
        closedDateMessage(closureOn(payload.needed_date))));
    } else if (productBlockingDate(payload.needed_date)) {
      mark(fieldError(els.dateBtn, document.getElementById('oform-date-error'),
        dayMessage(productBlockingDate(payload.needed_date))));
    }

    if (!payload.customer_name) {
      mark(fieldError(els.name, document.getElementById('oform-name-error'),
        'Please tell us your name.'));
    }
    if (!PHONE_RE.test(payload.customer_phone)) {
      mark(fieldError(els.phone, document.getElementById('oform-phone-error'),
        'Please enter a valid phone number.'));
    }

    return firstInvalid;
  }

  function send(payload) {
    const cfg = window.XOXO_CONFIG;
    sending = true;
    els.submit.disabled = true;
    els.submit.textContent = 'Sending…';

    fetch(cfg.SUPABASE_URL + '/rest/v1/rpc/place_order', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.SUPABASE_ANON_KEY,
        Authorization: 'Bearer ' + cfg.SUPABASE_ANON_KEY
      },
      body: JSON.stringify({ payload })
    })
      .then((res) => res.json().then((body) => ({ ok: res.ok, body })))
      .then((result) => {
        if (result.ok && result.body && result.body.ok) {
          goToThankYou(result.body);
        } else {
          handleRpcError(result.body || {});
        }
      })
      .catch(() => formError(NETWORK_MSG, true))
      .finally(() => {
        sending = false;
        els.submit.disabled = false;
        els.submit.textContent = 'Place order';
      });
  }

  function handleRpcError(body) {
    const code = body.message || '';
    switch (code) {
      case 'BAD_NAME':
        focusError(fieldError(els.name, document.getElementById('oform-name-error'),
          'Please tell us your name.'));
        break;
      case 'BAD_PHONE':
        focusError(fieldError(els.phone, document.getElementById('oform-phone-error'),
          'Please enter a valid phone number.'));
        break;
      case 'BAD_DATE':
        focusError(fieldError(els.dateBtn, document.getElementById('oform-date-error'),
          'Please pick a valid date.'));
        break;
      case 'DATE_TOO_SOON':
        focusError(fieldError(els.dateBtn, document.getElementById('oform-date-error'),
          'We need at least 1 day notice (Hawaii time).'));
        break;
      case 'DATE_CLOSED': {
        const c = closureOn(els.date.value);
        focusError(fieldError(els.dateBtn, document.getElementById('oform-date-error'),
          c ? closedDateMessage(c) : 'We are closed that day. Please pick another date.'));
        break;
      }
      case 'STORE_CLOSED':
        showClosed(closureOn(hawaiiToday()));
        break;
      case 'DATE_TOO_FAR':
        focusError(fieldError(els.dateBtn, document.getElementById('oform-date-error'),
          'Please pick a date within the next year.'));
        break;
      case 'BAD_QTY':
        handleQtyError(body.hint, minQtyMessage);
        break;
      case 'QTY_TOO_MANY':
        handleQtyError(body.hint, maxQtyMessage);
        break;
      case 'NO_ITEMS':
        formError('Please add at least one dessert.', false);
        break;
      case 'TOO_MANY_ITEMS':
        formError('That is quite a celebration! For large orders, please', true);
        break;
      case 'SOLD_OUT':
        handleSoldOut(body.hint);
        break;
      case 'DAY_UNAVAILABLE': {
        // The pickup days were changed after this page loaded (db trigger, hint = product id).
        const p = productById(body.hint);
        focusError(fieldError(els.dateBtn, document.getElementById('oform-date-error'),
          p && p.pickupDays ? dayMessage(p)
            : 'One of these desserts is not available on that day. Please reload the page and pick another date.'));
        break;
      }
      case 'UNKNOWN_PRODUCT':
      case 'FLAVOR_REQUIRED':
      case 'BAD_FLAVOR':
      case 'BAD_ADDON':
        formError(MENU_CHANGED_MSG, false);
        break;
      case 'BAD_TEXT':
        formError('One of the fields is a little too long — please shorten it and try again.', false);
        break;
      case 'RATE_LIMITED':
        formError(RATE_MSG, true);
        break;
      default:
        formError(NETWORK_MSG, true);
    }
  }

  // The RPC reports the offending product in `hint`; show the message on its first row.
  function handleQtyError(productId, message) {
    const row = rowList().find((r) => rowProduct(r).value === productId);
    const p = productById(productId);
    if (row && p) {
      focusError(rowError(row, message(p)));
    } else {
      formError('Please check the quantities and try again.', false);
    }
  }

  // A flavor/product was marked sold out (admin.html → Menu) after this page loaded;
  // the trigger on order_items names the product in `hint`.
  function handleSoldOut(productId) {
    const row = rowList().find((r) => rowProduct(r).value === productId);
    const p = productById(productId);
    const msg = 'Sorry — ' + (p ? p.name : 'one of these desserts') +
      ' just sold out. Please reload the page to see what is available today.';
    if (row) {
      focusError(rowError(row, msg));
    } else {
      formError(msg, false);
    }
  }

  function focusError(control) {
    if (control) control.focus();
  }
})();
