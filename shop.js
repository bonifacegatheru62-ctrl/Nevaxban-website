  // Live Render backend URL
const BACKEND_URL = "https://nevaxban.onrender.com";

// Wake the server the moment any page opens, so it is ready by the time someone taps Pay
try { fetch(BACKEND_URL + "/api/health", { mode: "no-cors", cache: "no-store" }).catch(function () {}); } catch (_e) {}

const MAX_QTY = 10;              // the server never charges more than 10 pairs of one item
const ORDER_KEY = "nvx_last_order"; // remembers the last payment, so it survives page changes
const PRODUCTS_KEY = "nvx_products_v1"; // last known shoes/prices, so pages open instantly
const SCORE_KEY = "nvx_score_v1";       // last known score, so the Score pill never flashes 0

const SOLD_OUT = new Array();
const SOLD_OUT_SIZES = {};

const SHOE_COLORS = {
  "shoe-jordan1": ["Royal Toe (Blue/Black)", "Chicago (Red/White)", "Panda (Black/White)", "Dark Mocha", "University Blue"],
  "shoe-jordan14": ["Black Toe (White/Black)", "Last Shot (Black/Red)", "Ferrari Red", "Oxidized Green"],
  "shoe-jordan3": ["True Blue (White/Blue)", "White Cement", "Black Cement", "Fire Red"],
  "shoe-nb9060": ["Sea Salt Cream", "Rain Cloud Grey", "Triple Black", "Quartz Grey"],
  "shoe-clarks": ["Triple Black Suede", "Maple (Tan Suede)", "Dark Brown Leather", "Sand Suede"],
  "shoe-jordan4": ["Military Black", "Bred Reimagined", "Black Cat (Triple Black)", "University Blue"],
  "shoe-jordan6": ["Black Infrared", "Carmine (White/Red)", "UNC (White/Blue)", "Metallic Silver"],
  "shoe-jordan9": ["Space Jam (White/Black)", "University Gold", "Chile Red", "Cool Grey"],
  "shoe-airforce": ["Triple White", "Triple Black", "White / Black Swoosh", "Supreme White"],
  "shoe-jordan11": ["Concord (White/Black)", "Bred (Black/Red)", "Cool Grey", "Jubilee"]
};

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizePhone(raw) {
  let clean = String(raw || "").replace(/\D/g, "");
  if (clean.startsWith("0") && clean.length === 10) {
    clean = "254" + clean.slice(1);
  } else if ((clean.startsWith("7") || clean.startsWith("1")) && clean.length === 9) {
    clean = "254" + clean;
  }
  return /^254(7|1)\d{8}$/.test(clean) ? clean : "";
}

function isMpesa(phone) {
  return normalizePhone(phone) !== "";
}

function loadSavedBag() {
  try {
    const parsed = JSON.parse(localStorage.getItem("nvx_bag") || "[]");
    return Array.isArray(parsed) ? parsed : new Array();
  } catch (_e) {
    return new Array();
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const method = String(options.method || "GET").toUpperCase();
  const attempts = method === "GET" ? 2 : 1; // only GETs are retried (never a payment)
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...options, signal: controller.signal });
      if (i < attempts - 1 && [502, 503, 504].includes(res.status)) {
        await new Promise((r) => setTimeout(r, 2500));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 2500));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

const state = {
  items: loadSavedBag(),
  phone: normalizePhone(localStorage.getItem("nvx_phone") || ""),
  score: 0,
  redeem: false,
  polling: false
};

function kes(n) {
  return "KES\u00a0" + Number(n).toLocaleString("en-KE"); // non-breaking space: "KES 4,850" never splits
}

function loadCachedScore(phone) {
  try {
    const s = JSON.parse(localStorage.getItem(SCORE_KEY) || "null");
    return s && s.phone === phone ? Number(s.score) || 0 : 0;
  } catch (_e) {
    return 0;
  }
}

function saveBag() {
  localStorage.setItem("nvx_bag", JSON.stringify(state.items));
  renderBag();
}

function updateScoreUI(score) {
  state.score = Number(score) || 0;
  try {
    if (state.phone) localStorage.setItem(SCORE_KEY, JSON.stringify({ phone: state.phone, score: state.score }));
  } catch (_e) {}
  document.querySelectorAll("[data-score]").forEach((el) => {
    el.textContent = state.score;
  });

  const tierEl = document.querySelector("[data-tier]");
  const spentEl = document.querySelector("[data-spent]");
  if (tierEl) {
    tierEl.textContent = state.score >= 500 ? "Gold Member" : state.score >= 100 ? "Regular" : "Opening";
  }
  if (spentEl) {
    spentEl.textContent = state.score > 0
      ? `Verified balance: ${state.score} scores (= ${kes(state.score)} discount value).`
      : "Nothing confirmed yet. Your score starts at 0 (50 scores per shoe paid).";
  }
  renderBag();
}

async function fetchVerifiedScores(rawPhone, showFeedback = false) {
  const phone = normalizePhone(rawPhone);
  const spentEl = document.querySelector("[data-spent]");

  if (!phone) {
    if (showFeedback && spentEl) {
      spentEl.textContent = "Enter a valid Safaricom number, like 0712 345 678.";
    }
    return;
  }

  localStorage.setItem("nvx_phone", phone);
  state.phone = phone;

  try {
    const res = await fetchWithTimeout(
      `${BACKEND_URL}/api/scores/${encodeURIComponent(phone)}`,
      {},
      30000
    );
    if (!res.ok) {
      if (showFeedback && spentEl) {
        spentEl.textContent = "Could not reach the score server right now. Try again shortly.";
      }
      return;
    }
    const data = await res.json();
    updateScoreUI(data.scores || 0);
  } catch (_err) {
    if (showFeedback && spentEl) {
      spentEl.textContent = "Server is waking up or unreachable. Please try again in a few seconds.";
    }
  }
}

function applyProducts(rail, products) {
  SOLD_OUT.length = 0;
  Object.keys(SOLD_OUT_SIZES).forEach((k) => delete SOLD_OUT_SIZES[k]);

  const activeNames = new Set();

  products.forEach((p) => {
    const name = String(p.name || "").trim();
    if (!name) return;
    activeNames.add(name.toLowerCase());

    const rawColors = String(p.colors || "Standard").split(",").map((c) => c.trim()).filter(Boolean);
    const cleanColors = new Array();

    rawColors.forEach((c) => {
      const isColorOut = c.includes("[SOLD OUT]");
      const cleanName = c.replace("[SOLD OUT]", "").trim();
      if (cleanName) {
        cleanColors.push(cleanName);
        if (isColorOut) {
          SOLD_OUT.push(`${name} - ${cleanName}`);
        }
      }
    });

    if (!p.in_stock) {
      SOLD_OUT.push(name);
    }

    SOLD_OUT_SIZES[name.toLowerCase()] = String(p.sold_out_sizes || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const existingCard = Array.from(rail.querySelectorAll(".card")).find(
      (c) => (c.dataset.name || "").toLowerCase().trim() === name.toLowerCase()
    );

    if (existingCard) {
      existingCard.dataset.price = p.price;
      const priceEl = existingCard.querySelector(".price");
      if (priceEl) priceEl.textContent = kes(p.price);
      SHOE_COLORS[existingCard.dataset.id] = cleanColors;
    }
  });

  if (products.length > 0) {
    Array.from(rail.querySelectorAll(".card")).forEach((card) => {
      const cardName = (card.dataset.name || "").toLowerCase().trim();
      if (!activeNames.has(cardName)) {
        card.remove();
      }
    });
  }

  const newShoes = products.filter((p) => {
    const name = String(p.name || "").toLowerCase().trim();
    return name && !Array.from(rail.querySelectorAll(".card")).some(
      (c) => (c.dataset.name || "").toLowerCase().trim() === name
    );
  });

  for (let i = newShoes.length - 1; i >= 0; i--) {
    const p = newShoes[i];
    const name = String(p.name || "").trim();
    const dbId = `db-${p.id}`;
    const rawColors = String(p.colors || "Standard").split(",").map((c) => c.trim()).filter(Boolean);
    SHOE_COLORS[dbId] = rawColors.map((c) => c.replace("[SOLD OUT]", "").trim()).filter(Boolean);

    const card = document.createElement("article");
    card.className = "card";
    card.dataset.id = dbId;
    card.dataset.name = name;
    card.dataset.price = p.price;
    card.innerHTML = `
      <div class="plate tone-court"><img src="${esc(p.image_url)}" alt="${esc(name)}" decoding="async" /></div>
      <div class="card-body">
        <p class="badge">${esc(p.badge || "New")}</p>
        <h3>${esc(name)}</h3>
        <p class="blurb">${esc(p.blurb || "")}</p>
        <p class="price">${esc(kes(p.price))}</p>
        <div class="row">
          <label>Size
            <select aria-label="Size for ${esc(name)}">
              <option>36</option><option>37</option><option>38</option><option>39</option>
              <option selected>40</option><option>41</option><option>42</option><option>43</option>
              <option>44</option><option>45</option>
            </select>
          </label>
          <button class="add" type="button" data-add>Add</button>
        </div>
      </div>`;

    rail.prepend(card);
  }
}

function revealRail() {
  document.documentElement.classList.remove("nvx-boot");
}

async function loadDynamicProducts() {
  const rail = document.querySelector(".rail");
  if (!rail) {
    revealRail();
    return;
  }

  // 1) Show the last known prices / colors / stock straight away (no waiting for the server)
  let cachedText = "";
  try {
    cachedText = localStorage.getItem(PRODUCTS_KEY) || "";
    const cached = cachedText ? JSON.parse(cachedText) : null;
    if (cached && Array.isArray(cached.products) && cached.products.length > 0) {
      applyProducts(rail, cached.products);
      setupShoeColorsAndStock();
      syncBagPrices();
      requestAnimationFrame(revealRail); // returning visitor: shoes show instantly, already final
    }
  } catch (_e) {
    cachedText = "";
  }

  // 2) Then quietly refresh from the server and only touch the page if something changed
  try {
    const res = await fetchWithTimeout(`${BACKEND_URL}/api/products`, {}, 30000);
    if (!res.ok) return;
    const data = await res.json();
    const products = Array.isArray(data.products) ? data.products : new Array();
    const freshText = JSON.stringify({ products });
    if (freshText === cachedText) return;
    if (products.length > 0) {
      try { localStorage.setItem(PRODUCTS_KEY, freshText); } catch (_e) {}
    }
    applyProducts(rail, products);
  } catch (_err) {
    // Fallback to hardcoded cards with default colors
  } finally {
    requestAnimationFrame(revealRail); // first-ever visit: shown once the server answered (or failed)
  }
}

function setupShoeColorsAndStock() {
  document.querySelectorAll(".card").forEach((card) => {
    const id = card.dataset.id;
    const name = card.dataset.name || "";
    const colors = SHOE_COLORS[id];
    const row = card.querySelector(".row");
    const addBtn = card.querySelector("[data-add]");
    if (!colors || !row || !addBtn) return;

    const prevColor = row.querySelector(".color-select")?.value || "";
    row.querySelector(".color-label")?.remove();

    const sizeSelect = row.querySelector("select:not(.color-select)");
    const prevSize = sizeSelect ? String(sizeSelect.value).replace(" (Out of Stock)", "").trim() : "";
    const outSizesForShoe = SOLD_OUT_SIZES[name.toLowerCase()] || new Array();

    const colorLabel = document.createElement("label");
    colorLabel.className = "color-label";
    colorLabel.innerHTML = `Color <select class="color-select" aria-label="Color for ${esc(name)}">${colors
      .map((c) => {
        const key = `${name} - ${c}`;
        const isOut = SOLD_OUT.some(
          (s) => s.toLowerCase() === key.toLowerCase() || s.toLowerCase() === name.toLowerCase()
        );
        return `<option value="${esc(c)}" ${isOut ? "disabled" : ""}>${esc(c)}${isOut ? " (Out of Stock)" : ""}</option>`;
      })
      .join("")}</select>`;

    row.insertBefore(colorLabel, row.firstChild);
    const colorSelect = colorLabel.querySelector("select");

    if (sizeSelect) {
      Array.from(sizeSelect.options).forEach((opt) => {
        const rawSz = opt.value.replace(" (Out of Stock)", "").trim();
        opt.value = rawSz;
        const szOut = outSizesForShoe.includes(rawSz);
        opt.disabled = szOut;
        opt.textContent = szOut ? `${rawSz} (Out of Stock)` : rawSz;
      });
      const keepSize = Array.from(sizeSelect.options).find((opt) => opt.value === prevSize && !opt.disabled);
      const firstAvailSize = Array.from(sizeSelect.options).find((opt) => !opt.disabled);
      if (keepSize) sizeSelect.value = keepSize.value;
      else if (firstAvailSize) sizeSelect.value = firstAvailSize.value;
    }

    const keepColor = Array.from(colorSelect.options).find((opt) => opt.value === prevColor && !opt.disabled);
    const firstAvailableColor = Array.from(colorSelect.options).find((opt) => !opt.disabled);
    if (keepColor) {
      colorSelect.value = keepColor.value;
    } else if (firstAvailableColor) {
      colorSelect.value = firstAvailableColor.value;
    } else {
      colorSelect.value = "";
    }

    function checkAvailability() {
      const chosenColor = colorSelect.value;
      const chosenSize = sizeSelect ? sizeSelect.value : "40";
      const selectedSizeOpt = sizeSelect ? sizeSelect.options[sizeSelect.selectedIndex] : null;
      const key = `${name} - ${chosenColor}`;

      const noColorAvailable = !chosenColor;
      const isColorOrShoeOut = SOLD_OUT.some(
        (s) => s.toLowerCase() === key.toLowerCase() || s.toLowerCase() === name.toLowerCase()
      );
      const isSizeOut = outSizesForShoe.includes(chosenSize) || Boolean(selectedSizeOpt?.disabled);

      const isOut = noColorAvailable || isColorOrShoeOut || isSizeOut;
      addBtn.disabled = isOut;
      addBtn.textContent = isOut ? "Sold Out" : "Add";
    }

    colorSelect.onchange = checkAvailability;
    if (sizeSelect) sizeSelect.onchange = checkAvailability;
    checkAvailability();
  });
}

// If you changed a price in manage.html, shoes already in a customer's bag follow the new price
function syncBagPrices() {
  let changed = false;
  const cards = Array.from(document.querySelectorAll(".card"));
  state.items.forEach((item) => {
    const card = cards.find((c) => c.dataset.id === item.id);
    const live = card ? Number(card.dataset.price) : NaN;
    if (live > 0 && live !== Number(item.price)) {
      item.price = live;
      changed = true;
    }
  });
  if (changed) saveBag();
}

function getTotals() {
  const subtotal = state.items.reduce((sum, item) => sum + Number(item.price) * Number(item.qty), 0);
  const maxRedeemable = Math.max(0, subtotal - 1);
  const discount = state.redeem && state.score > 0 ? Math.min(state.score, maxRedeemable) : 0;
  const finalTotal = subtotal - discount;
  return { subtotal, discount, finalTotal };
}

// Pay on delivery: switched on and priced by the owner on manage.html
const pod = { enabled: false, fee: 0, chosen: false };
fetchWithTimeout(`${BACKEND_URL}/api/settings`, {}, 45000)
  .then((r) => r.json())
  .then((s) => {
    pod.enabled = !!s.podEnabled;
    pod.fee = Number(s.parcelFee) || 0;
    renderBag();
  })
  .catch(() => {});

document.addEventListener("change", (e) => {
  if (e.target.name !== "pay-method") return;
  pod.chosen = e.target.value === "POD";
  if (pod.chosen) state.redeem = false;
  renderBag();
});

const NAIROBI_AREAS = ["CBD", "Buruburu", "Dagoretti", "Donholm", "Eastleigh", "Embakasi", "Gigiri", "Industrial Area", "Kahawa", "Kangemi", "Karen", "Kariobangi", "Kasarani", "Kawangware", "Kayole", "Kibera", "Kileleshwa", "Kilimani", "Lang'ata", "Lavington", "Madaraka", "Mathare", "Muthaiga", "Ngara", "Pangani", "Parklands", "Pipeline", "Roysambu", "Ruaraka", "Runda", "South B", "South C", "Umoja", "Upper Hill", "Uthiru", "Waithaka", "Westlands", "Zimmerman"];

// Area list and clearer labels, shown only for pay on delivery
function updateDeliveryFields(onDelivery) {
  const location = document.querySelector("#location");
  const phone = document.querySelector("#phone");
  if (!location || !phone) return;
  let wrap = document.querySelector("#area-wrap");
  if (!wrap) {
    wrap = document.createElement("label");
    wrap.id = "area-wrap";
    wrap.textContent = "Nairobi area (pay on delivery is within Nairobi only)";
    const select = document.createElement("select");
    select.id = "area";
    select.style.cssText = "width:100%;min-height:2.75rem;font:inherit;";
    select.add(new Option("Choose your area", ""));
    NAIROBI_AREAS.forEach((a) => select.add(new Option(a, a)));
    wrap.appendChild(select);
    location.closest("label").before(wrap);
  }
  wrap.hidden = !onDelivery;
  wrap.style.display = onDelivery ? "" : "none";
  location.closest("label").firstChild.textContent = onDelivery ? "Street, building or landmark" : "Delivery location (Nairobi)";
  phone.closest("label").firstChild.textContent = onDelivery ? "Your phone number (pays the fee, and we call it on delivery)" : "M-Pesa number";
}

function renderBag() {
  const countEl = document.querySelector("[data-bag-count]");
  const linesEl = document.querySelector("#lines");
  const totalQty = state.items.reduce((sum, item) => sum + Number(item.qty), 0);
  const { subtotal, discount, finalTotal } = getTotals();

  if (countEl) countEl.textContent = totalQty;
  if (!linesEl) return;

  if (state.items.length === 0) {
    linesEl.innerHTML = `<p class="muted bag-empty">Your bag is empty.</p>`;
    return;
  }

  const usableNow = Math.min(state.score, Math.max(0, subtotal - 1));
  const phoneInputVal = document.querySelector("#phone")?.value || state.phone;
  const hasPhone = isMpesa(phoneInputVal);

  let scoreSection = "";
  if (!hasPhone) {
    scoreSection = `<p class="muted" style="margin-top:0.75rem;font-size:0.85rem;">Enter your M-Pesa number below to see if you have scores to use.</p>`;
  } else if (state.score > 0) {
    scoreSection = `<div style="margin-top:0.85rem;padding:0.85rem;border-radius:0.9rem;background:#e7eef6;border:1px solid #0f4c92;color:#0c2340;">
      <p style="margin:0 0 0.5rem;font-size:0.9rem;font-weight:600;">
        You have ${state.score} verified scores (= ${kes(usableNow)} off)! Would you like to use them on this order?
      </p>
      <div style="display:flex;gap:0.45rem;">
        <button type="button" id="redeem-yes" style="flex:1;min-height:2.35rem;border-radius:999px;border:1px solid #0f4c92;font-weight:600;font-size:0.85rem;background:${state.redeem ? "#0f4c92" : "#ffffff"};color:${state.redeem ? "#ffffff" : "#0f4c92"};">
          ${state.redeem ? "✓ Using Scores" : "Yes, Use Scores"}
        </button>
        <button type="button" id="redeem-no" style="flex:1;min-height:2.35rem;border-radius:999px;border:1px solid #d5e2ef;font-weight:600;font-size:0.85rem;background:${!state.redeem ? "#0c2340" : "#ffffff"};color:${!state.redeem ? "#ffffff" : "#5c738a"};">
          ${!state.redeem ? "✓ Saving for Later" : "No, Save Them"}
        </button>
      </div>
    </div>`;
  }

  const discountLine = discount > 0
    ? `<p class="muted" style="color:#0f4c92;font-weight:600;margin-top:0.5rem;">Score Discount Applied: -${kes(discount)}</p>`
    : "";

  const onDelivery = pod.enabled && pod.chosen;
  const option = (value, label, checked) =>
    `<label style="display:flex;gap:0.5rem;align-items:center;margin-top:0.35rem;"><input type="radio" name="pay-method" value="${value}" ${checked ? "checked" : ""} style="width:auto;min-height:0;margin:0;" />${label}</label>`;
  const methodSection = pod.enabled
    ? `<fieldset style="margin-top:0.85rem;border:0;padding:0;font-size:0.9rem;">
        <legend style="font-weight:600;">How do you want to pay?</legend>
        ${option("FULL", "Pay in full now", !onDelivery)}
        ${option("POD", `Pay on delivery (${kes(pod.fee)} parcel fee now)`, onDelivery)}
      </fieldset>`
    : "";
  if (onDelivery) scoreSection = "";
  updateDeliveryFields(onDelivery);
  const payBtn = document.querySelector("#pay-form .pay");
  if (payBtn) payBtn.textContent = onDelivery ? "Pay parcel fee with M-Pesa" : "Pay with M-Pesa";

  linesEl.innerHTML =
    state.items
      .map(
        (item, idx) => `
      <div class="line">
        <div class="line-info">
          <strong>${esc(item.name)}</strong>
          <p class="muted">${item.color ? esc(item.color) + " · " : ""}Size ${esc(item.size)} · ${esc(kes(item.price))}</p>
        </div>
        <div class="line-actions">
          <button class="qty" type="button" data-qty-idx="${idx}" data-qty-delta="-1">-</button>
          <span class="qty-num">${Number(item.qty)}</span>
          <button class="qty" type="button" data-qty-idx="${idx}" data-qty-delta="1" ${Number(item.qty) >= MAX_QTY ? "disabled" : ""}>+</button>
        </div>
      </div>`
      )
      .join("") +
    methodSection +
    scoreSection +
    discountLine +
    (onDelivery
      ? `<p class="price bag-total"><span>Pay now (parcel fee)</span><span>${kes(pod.fee)}</span></p>
         <p class="price bag-total"><span>Pay on delivery</span><span>${kes(subtotal)}</span></p>`
      : `<p class="price bag-total"><span>Total to Pay</span><span>${kes(finalTotal)}</span></p>`);

  linesEl.querySelectorAll("[data-qty-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.qtyIdx);
      const delta = Number(btn.dataset.qtyDelta);
      if (!state.items[idx]) return;
      state.items[idx].qty = Math.min(MAX_QTY, state.items[idx].qty + delta);
      if (state.items[idx].qty <= 0) {
        state.items.splice(idx, 1);
      }
      saveBag();
    });
  });

  document.querySelector("#redeem-yes")?.addEventListener("click", () => {
    state.redeem = true;
    renderBag();
  });

  document.querySelector("#redeem-no")?.addEventListener("click", () => {
    state.redeem = false;
    renderBag();
  });
}

document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-add]");
  if (!btn || btn.disabled) return;
  const card = btn.closest(".card");
  if (!card) return;

  const id = card.dataset.id;
  const name = card.dataset.name;
  const price = Number(card.dataset.price);
  const color = card.querySelector(".color-select")?.value || "";
  const sizeSelect = card.querySelector("select:not(.color-select)");
  const size = sizeSelect ? sizeSelect.value : "40";

  const existing = state.items.find((i) => i.id === id && i.size === size && i.color === color);
  if (existing) {
    existing.qty = Math.min(MAX_QTY, existing.qty + 1);
  } else {
    state.items.push({ id, name, color, price, size, qty: 1 });
  }

  // A new shopping round: clear the old "payment confirmed" text (the receipt stays in the banner)
  const lastOrder = loadLastOrder();
  if (!lastOrder || lastOrder.status !== "PENDING") {
    const oldNote = document.querySelector("#pay-note");
    if (oldNote) oldNote.textContent = "";
  }

  saveBag();
  openBag();
});

function openBag() {
  document.querySelector("#backdrop")?.removeAttribute("hidden");
  document.querySelector("#drawer")?.removeAttribute("hidden");
  document.documentElement.classList.add("bag-open");
  if (state.phone) {
    fetchVerifiedScores(state.phone);
  }
}

function closeBag() {
  document.querySelector("#backdrop")?.setAttribute("hidden", "");
  document.querySelector("#drawer")?.setAttribute("hidden", "");
  document.documentElement.classList.remove("bag-open");
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeBag();
});

document.querySelectorAll("[data-open-bag]").forEach((b) => b.addEventListener("click", openBag));
document.querySelectorAll("[data-close-bag]").forEach((b) => b.addEventListener("click", closeBag));

document.querySelector("#phone")?.addEventListener("input", (e) => {
  const norm = normalizePhone(e.target.value);
  if (norm && norm !== state.phone) {
    fetchVerifiedScores(norm);
  } else {
    renderBag();
  }
});

// ===================== Last-order memory (survives page changes) =====================
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function loadLastOrder() {
  try {
    const o = JSON.parse(localStorage.getItem(ORDER_KEY) || "null");
    return o && typeof o === "object" && o.ref ? o : null;
  } catch (_e) {
    return null;
  }
}

function saveLastOrder(o) {
  try {
    if (o) localStorage.setItem(ORDER_KEY, JSON.stringify(o));
    else localStorage.removeItem(ORDER_KEY);
  } catch (_e) {}
}

function receiptUrl(ref) {
  return "receipt.html?ref=" + encodeURIComponent(ref);
}

function absoluteReceiptUrl(ref) {
  try {
    return new URL(receiptUrl(ref), location.href).href;
  } catch (_e) {
    return receiptUrl(ref);
  }
}

function whatsappReceiptUrl(o) {
  const lines = (o.items || [])
    .map((i) => `• ${i.qty}x ${i.name} (${i.color || "Standard"}, Size ${i.size})`)
    .join("\n");
  const text = encodeURIComponent(
    `NEVAXBAN ORDER RECEIPT\n` +
    `Order Ref: ${o.ref}\n` +
    `M-Pesa Paid By: ${o.phone}\n` +
    `Delivery Landmark: ${o.location}\n` +
    `Items:\n${lines}\n` +
    (o.redeemed > 0 ? `Scores Used: -KES ${o.redeemed}\n` : "") +
    (o.balanceDue > 0
      ? `Parcel Fee Paid: KES ${o.charged}\nTo Pay on Delivery: KES ${o.balanceDue}\n`
      : `Total Paid: KES ${o.charged}\n`) +
    `Verify receipt: ${absoluteReceiptUrl(o.ref)}`
  );
  return "https://" + "wa.me/254783499140?text=" + text;
}

const BTN_STYLE = "display:inline-block;margin-top:0.45rem;padding:0.6rem 1rem;border-radius:999px;font-weight:700;text-align:center;width:100%;color:#fff;border:0;font-size:0.9rem;";

function receiptButtonsHtml(o) {
  return `
    <a href="${receiptUrl(o.ref)}" target="_blank" rel="noopener" style="${BTN_STYLE}background:#0f4c92;">Open &amp; Tear Official Receipt 🧾</a>
    <a href="${whatsappReceiptUrl(o)}" target="_blank" rel="noopener" style="${BTN_STYLE}background:#25d366;">Send Receipt to WhatsApp (0783 499140)</a>`;
}

// Text shown inside the bag drawer for the current order state
function setPayNote(o) {
  const note = document.querySelector("#pay-note");
  if (!note) return;
  if (!o) {
    note.textContent = "";
    return;
  }
  if (o.status === "PENDING") {
    note.textContent = "Prompt sent! Enter your M-Pesa PIN... Waiting for confirmation.";
  } else if (o.status === "COMPLETED") {
    note.innerHTML = `<strong>Payment confirmed!</strong> View your official receipt or send it to our dispatcher:<br/>${receiptButtonsHtml(o)}`;
  } else if (o.status === "CANCELLED") {
    note.textContent = "Payment was canceled or failed. Your bag is saved—you can try again.";
  } else if (o.status === "REVIEW") {
    note.textContent = "Payment received with an amount mismatch. Please WhatsApp 0783 499140 with your M-Pesa SMS.";
  } else {
    note.textContent = "We could not confirm your payment yet. If money was deducted, please WhatsApp 0783 499140 with your M-Pesa SMS.";
  }
}

// The small bar at the bottom of EVERY page: payment progress, then the receipt
function renderOrderStatus() {
  const o = loadLastOrder();
  const age = o ? Date.now() - Number(o.startedAt || 0) : 0;
  const pending = !!o && o.status === "PENDING";

  // Block a second payment while the first is still being confirmed
  const payBtn = document.querySelector("#pay-form .pay");
  if (payBtn) payBtn.disabled = pending;

  let visible = !!o && !o.dismissed;
  if (visible && o.status === "COMPLETED") visible = age < 24 * 3600 * 1000;
  else if (visible && o.status !== "PENDING") visible = age < 2 * 3600 * 1000;

  let banner = document.getElementById("order-banner");

  if (!visible) {
    if (banner) banner.remove();
    document.body.style.paddingBottom = "";
    return;
  }

  if (!banner) {
    banner = document.createElement("div");
    banner.id = "order-banner";
    banner.setAttribute("role", "status");
    banner.style.cssText =
      "position:fixed;left:0.6rem;right:0.6rem;bottom:calc(0.6rem + env(safe-area-inset-bottom));z-index:35;" +
      "max-width:30rem;margin-inline:auto;padding:0.8rem 0.95rem;border-radius:1rem;background:#0c2340;color:#fff;" +
      "box-shadow:0 10px 30px rgba(12,35,64,0.35);font-size:0.88rem;line-height:1.4;";
    banner.addEventListener("click", (e) => {
      const el = e.target.closest ? e.target.closest("[data-act]") : null;
      const act = el && el.dataset ? el.dataset.act : "";
      const cur = loadLastOrder();
      if (!act || !cur) return;
      if (act === "dismiss") {
        cur.dismissed = true;
        saveLastOrder(cur);
        renderOrderStatus();
      } else if (act === "bag") {
        openBag();
      } else if (act === "check") {
        cur.status = "PENDING";
        saveLastOrder(cur);
        setPayNote(cur);
        renderOrderStatus();
        pollOrder(15);
      }
    });
    document.body.appendChild(banner);
  }

  const small = "padding:0.4rem 0.8rem;border-radius:999px;border:0;font-weight:700;font-size:0.82rem;cursor:pointer;text-decoration:none;display:inline-block;";
  const close = `<button type="button" data-act="dismiss" aria-label="Dismiss" style="${small}background:transparent;color:#d7e6f6;">✕</button>`;
  const wa = `<a href="https://wa.me/254783499140" target="_blank" rel="noopener" style="${small}background:#25d366;color:#fff;">WhatsApp us</a>`;
  let html = "";

  if (o.status === "PENDING") {
    html = `<div>⏳ <strong>Waiting for your M-Pesa payment</strong><br/><span style="color:#d7e6f6;">Enter your PIN on your phone. Order ${esc(o.ref)}</span></div>`;
  } else if (o.status === "COMPLETED") {
    html = `<div style="display:flex;justify-content:space-between;gap:0.5rem;align-items:flex-start;"><div>✅ <strong>Payment confirmed</strong><br/><span style="color:#d7e6f6;">Order ${esc(o.ref)}</span></div>${close}</div>
      <div style="display:flex;gap:0.45rem;margin-top:0.55rem;flex-wrap:wrap;">
        <a href="${receiptUrl(o.ref)}" target="_blank" rel="noopener" style="${small}background:#0f4c92;color:#fff;">View receipt 🧾</a>
        <a href="${whatsappReceiptUrl(o)}" target="_blank" rel="noopener" style="${small}background:#25d366;color:#fff;">Send to WhatsApp</a>
      </div>`;
  } else if (o.status === "CANCELLED") {
    html = `<div style="display:flex;justify-content:space-between;gap:0.5rem;align-items:flex-start;"><div>Payment was not completed. Your bag is saved.</div>${close}</div>
      <div style="margin-top:0.55rem;"><button type="button" data-act="bag" style="${small}background:#0f4c92;color:#fff;">Try again</button></div>`;
  } else if (o.status === "REVIEW") {
    html = `<div style="display:flex;justify-content:space-between;gap:0.5rem;align-items:flex-start;"><div>We received your payment but need to check it. Please WhatsApp us with your M-Pesa SMS.</div>${close}</div>
      <div style="margin-top:0.55rem;">${wa}</div>`;
  } else {
    html = `<div style="display:flex;justify-content:space-between;gap:0.5rem;align-items:flex-start;"><div>We could not confirm your payment yet. If M-Pesa charged you, tap <em>Check again</em> or WhatsApp us.</div>${close}</div>
      <div style="display:flex;gap:0.45rem;margin-top:0.55rem;flex-wrap:wrap;"><button type="button" data-act="check" style="${small}background:#0f4c92;color:#fff;">Check again</button>${wa}</div>`;
  }

  banner.innerHTML = html;
  document.body.style.paddingBottom = "6.5rem"; // so the bar never covers the footer
}

// Removes ONLY what was paid for, so shoes added while waiting stay in the bag
function removePaidItems(paid) {
  (paid || []).forEach((p) => {
    const idx = state.items.findIndex((i) => i.id === p.id && i.size === p.size && i.color === p.color);
    if (idx === -1) return;
    state.items[idx].qty -= Number(p.qty);
    if (state.items[idx].qty <= 0) state.items.splice(idx, 1);
  });
  saveBag();
}

async function fetchOrderStatus(ref) {
  try {
    const res = await fetchWithTimeout(`${BACKEND_URL}/api/order-status/${encodeURIComponent(ref)}`, {}, 20000);
    if (!res.ok) return null;
    const data = await res.json();
    return data && data.status ? String(data.status) : null;
  } catch (_err) {
    return null;
  }
}

function finishOrder(status) {
  const o = loadLastOrder();
  if (!o) return;
  o.status = status;

  if (status === "COMPLETED" && !o.bagCleared) {
    removePaidItems(o.items);
    o.bagCleared = true;
    state.redeem = false;
    fetchVerifiedScores(o.phone); // the Score pill refreshes on every page
  }

  saveLastOrder(o);
  setPayNote(o);
  renderOrderStatus();
}

async function pollOrder(maxAttempts = 40) {
  if (state.polling) return;
  state.polling = true;
  try {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const o = loadLastOrder();
      if (!o || o.status !== "PENDING") return;

      await sleep(attempt === 0 ? 2500 : 3000);

      const status = await fetchOrderStatus(o.ref);
      if (status === "COMPLETED" || status === "CANCELLED" || status === "REVIEW") {
        finishOrder(status);
        return;
      }
    }

    const o = loadLastOrder();
    if (o && o.status === "PENDING") {
      o.status = "TIMEOUT";
      saveLastOrder(o);
      setPayNote(o);
    }
  } finally {
    state.polling = false;
    renderOrderStatus();
  }
}

document.querySelector("#pay-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();

  const note = document.querySelector("#pay-note");
  const phoneInput = document.querySelector("#phone");
  const locInput = document.querySelector("#location");
  const payBtn = event.target.querySelector(".pay");

  const lastOrder = loadLastOrder();
  if (state.polling || (lastOrder && lastOrder.status === "PENDING")) {
    if (note) note.textContent = "Your last payment is still being confirmed. Please wait a moment before paying again.";
    return;
  }

  const phone = normalizePhone(phoneInput instanceof HTMLInputElement ? phoneInput.value : "");
  const deliveryLocation = locInput instanceof HTMLInputElement ? locInput.value.trim() : "";

  if (!deliveryLocation) {
    if (note) note.textContent = "Enter your Nairobi delivery landmark (e.g., Uthiru 87 Stage, Westlands).";
    return;
  }
  if (!phone) {
    if (note) note.textContent = "Use a Safaricom number, like 0712 345 678.";
    return;
  }
  const area = document.querySelector("#area")?.value || "";
  if (pod.enabled && pod.chosen && !area) {
    if (note) note.textContent = "Choose your Nairobi area.";
    return;
  }
  if (state.items.length === 0) {
    if (note) note.textContent = "Add a shoe to your bag first.";
    return;
  }

  const totals = getTotals();
  const onDelivery = pod.enabled && pod.chosen;
  const discount = onDelivery ? 0 : totals.discount;
  const finalTotal = onDelivery ? pod.fee : totals.finalTotal;
  const snapshotItems = state.items.map((item) => ({ ...item }));

  if (payBtn) payBtn.disabled = true;
  if (note) note.textContent = "Sending M-Pesa prompt to your phone... (can take up to 30 seconds)";

  try {
    // If the server was asleep, wake it first so the M-Pesa prompt is not lost to a timeout
    if (note) note.textContent = "Connecting to the payment server...";
    await fetchWithTimeout(`${BACKEND_URL}/api/health`, {}, 45000).catch(() => {});
    if (note) note.textContent = "Sending M-Pesa prompt to your phone... (can take up to 30 seconds)";
    const response = await fetchWithTimeout(
      `${BACKEND_URL}/api/checkout`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone,
          deliveryLocation,
          items: snapshotItems,
          redeemScores: discount,
          paymentMethod: onDelivery ? "POD" : "FULL",
          area
        })
      },
      60000
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      if (note) note.textContent = data.error || "Could not send M-Pesa prompt.";
      if (payBtn) payBtn.disabled = false;
      return;
    }

    localStorage.setItem("nvx_phone", phone);
    state.phone = phone;

    // Remember this payment, so it is still tracked if the customer leaves this page
    const order = {
      ref: data.orderRef,
      phone,
      location: onDelivery ? `${area}, ${deliveryLocation}` : deliveryLocation,
      items: snapshotItems,
      charged: data.chargedAmount,
      balanceDue: data.balanceDue || 0,
      redeemed: data.redeemedScores || 0,
      startedAt: Date.now(),
      status: "PENDING",
      bagCleared: false,
      dismissed: false
    };
    saveLastOrder(order);
    setPayNote(order);

    // The server always charges the current price: tell the customer if it differs from what they saw
    if (note && Number(data.chargedAmount) !== finalTotal) {
      note.textContent = `Prompt sent for ${kes(data.chargedAmount)} (prices were updated). Enter your M-Pesa PIN... Waiting for confirmation.`;
    }

    renderOrderStatus();
    pollOrder();
  } catch (err) {
    if (note) {
      note.textContent = err && err.name === "AbortError"
        ? "The payment server is slow to respond. Please wait a minute and try again."
        : "Could not reach the payment server. Check your internet and tap Pay again in a few seconds.";
    }
    if (payBtn) payBtn.disabled = false;
  }
});

document.querySelector("#check-score-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const lookupInput = document.querySelector("#lookup-phone");
  fetchVerifiedScores(lookupInput ? lookupInput.value : "", true);
});

setupShoeColorsAndStock();
renderBag();
if (state.phone) {
  const phoneInput = document.querySelector("#phone");
  if (phoneInput) phoneInput.value = state.phone;
  updateScoreUI(loadCachedScore(state.phone)); // instant, then refreshed below
  fetchVerifiedScores(state.phone);
}

loadDynamicProducts().then(() => {
  setupShoeColorsAndStock();
  syncBagPrices();
});

// Customer paid and came back (or opened another page): pick up exactly where we left off
(async function resumeLastOrder() {
  const o = loadLastOrder();
  if (!o) return;

  const age = Date.now() - Number(o.startedAt || 0);
  if (age > 24 * 3600 * 1000) {
    saveLastOrder(null);
    return;
  }

  if (o.status === "COMPLETED" && !o.bagCleared) {
    finishOrder("COMPLETED"); // completed in another tab before the bag was cleared
    return;
  }

  if (o.status === "PENDING" || o.status === "TIMEOUT") {
    const status = await fetchOrderStatus(o.ref);
    if (status === "COMPLETED" || status === "CANCELLED" || status === "REVIEW") {
      finishOrder(status);
      return;
    }
    if (o.status === "PENDING" && age < 30 * 60 * 1000) {
      setPayNote(o);
      renderOrderStatus();
      pollOrder();
      return;
    }
    if (o.status === "PENDING") {
      o.status = "TIMEOUT";
      saveLastOrder(o);
    }
  }

  setPayNote(loadLastOrder());
  renderOrderStatus();
})();

// ===================== Faster page changes =====================
// While the customer reads this page, quietly fetch the other pages; also on the first touch of a link.
(function warmPages() {
  try {
    const conn = navigator.connection;
    if (conn && conn.saveData) return;
    const done = new Set();
    const warm = (href) => {
      if (!href || done.has(href)) return;
      done.add(href);
      const l = document.createElement("link");
      l.rel = "prefetch";
      l.href = href;
      document.head.appendChild(l);
    };
    const local = (a) =>
      a && a.getAttribute("href") && !a.target && /^[\w-]+\.html([?#].*)?$/.test(a.getAttribute("href")) &&
      !a.hasAttribute("aria-current") && !a.getAttribute("href").startsWith("manage");
    const onTouch = (e) => {
      const a = e.target.closest ? e.target.closest("a[href]") : null;
      if (local(a)) warm(a.getAttribute("href").split("#")[0]);
    };
    document.addEventListener("touchstart", onTouch, { passive: true });
    document.addEventListener("mouseover", onTouch, { passive: true });
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1500));
    idle(() => {
      document.querySelectorAll(".nav a[href]").forEach((a) => {
        if (local(a)) warm(a.getAttribute("href"));
      });
    });
  } catch (_e) {}
})();


// "Know about Nevaxban" button + popup (added on every page)
(function () {
  try {
    const actions = document.querySelector(".header .actions");
    if (!actions || document.getElementById("about-modal")) return;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ghost about-btn";
    btn.innerHTML = '<span class="long">Know about Nevaxban</span><span class="short">About</span>';
    btn.setAttribute("aria-label", "Know about Nevaxban");
    actions.insertBefore(btn, actions.firstChild);

    const backdrop = document.createElement("div");
    backdrop.className = "about-backdrop";
    backdrop.hidden = true;

    const modal = document.createElement("div");
    modal.className = "about-modal";
    modal.id = "about-modal";
    modal.hidden = true;
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", "About Nevaxban");
    modal.innerHTML =
      '<p class="about-lede">Nevar means snow. Urban is the city. Nevaxban is the two together.</p>' +
      '<p class="about-body">The name is inspired by the way snow looks: bright, clean, and untouched. Every pair starts like fresh snow, and the city does the rest. You pick your pair, pay with M-Pesa, and we bring it to you.</p>' +
      '<p class="about-body">We are only getting started. Every pair we send out and every happy customer adds another footprint. Come walk with us.</p>' +
      '<button type="button" class="ghost" data-about-close>Close</button>';

    document.body.appendChild(backdrop);
    document.body.appendChild(modal);

    function open() { backdrop.hidden = false; modal.hidden = false; }
    function close() { backdrop.hidden = true; modal.hidden = true; btn.focus(); }
    btn.addEventListener("click", open);
    backdrop.addEventListener("click", close);
    modal.querySelector("[data-about-close]").addEventListener("click", close);
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !modal.hidden) close(); });
  } catch (_e) {}
})();