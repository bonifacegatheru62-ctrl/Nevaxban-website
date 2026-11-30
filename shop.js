 // Live Render backend URL
const BACKEND_URL = "https://nevaxban.onrender.com";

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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const state = {
  items: loadSavedBag(),
  phone: normalizePhone(localStorage.getItem("nvx_phone") || ""),
  score: 0,
  redeem: false,
  polling: false
};

function kes(n) {
  return "KES " + Number(n).toLocaleString("en-KE");
}

function saveBag() {
  localStorage.setItem("nvx_bag", JSON.stringify(state.items));
  renderBag();
}

function updateScoreUI(score) {
  state.score = Number(score) || 0;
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
      15000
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

async function loadDynamicProducts() {
  const rail = document.querySelector(".rail");
  if (!rail) return;

  try {
    const res = await fetchWithTimeout(`${BACKEND_URL}/api/products`, {}, 8000);
    if (!res.ok) return;
    const data = await res.json();
    const products = Array.isArray(data.products) ? data.products : new Array();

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
        <div class="plate tone-court"><img src="${esc(p.image_url)}" alt="${esc(name)}" /></div>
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
  } catch (_err) {
    // Fallback to hardcoded cards with default colors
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

    row.querySelector(".color-label")?.remove();

    const sizeSelect = row.querySelector("select:not(.color-select)");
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
      const firstAvailSize = Array.from(sizeSelect.options).find((opt) => !opt.disabled);
      if (firstAvailSize) sizeSelect.value = firstAvailSize.value;
    }

    const firstAvailableColor = Array.from(colorSelect.options).find((opt) => !opt.disabled);
    if (firstAvailableColor) {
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

function getTotals() {
  const subtotal = state.items.reduce((sum, item) => sum + Number(item.price) * Number(item.qty), 0);
  const maxRedeemable = Math.max(0, subtotal - 1);
  const discount = state.redeem && state.score > 0 ? Math.min(state.score, maxRedeemable) : 0;
  const finalTotal = subtotal - discount;
  return { subtotal, discount, finalTotal };
}

function renderBag() {
  const countEl = document.querySelector("[data-bag-count]");
  const linesEl = document.querySelector("#lines");
  const totalQty = state.items.reduce((sum, item) => sum + Number(item.qty), 0);
  const { subtotal, discount, finalTotal } = getTotals();

  if (countEl) countEl.textContent = totalQty;
  if (!linesEl) return;

  if (state.items.length === 0) {
    linesEl.innerHTML = `<p class="muted">Your bag is empty.</p>`;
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

  linesEl.innerHTML =
    state.items
      .map(
        (item, idx) => `
      <div class="line">
        <div>
          <strong>${esc(item.name)}</strong>
          <p class="muted">${item.color ? esc(item.color) + " · " : ""}Size ${esc(item.size)} · ${esc(kes(item.price))}</p>
        </div>
        <div class="line-actions">
          <button class="qty" type="button" data-qty-idx="${idx}" data-qty-delta="-1">-</button>
          <span>${Number(item.qty)}</span>
          <button class="qty" type="button" data-qty-idx="${idx}" data-qty-delta="1">+</button>
        </div>
      </div>`
      )
      .join("") +
    scoreSection +
    discountLine +
    `<p class="price" style="margin-top: 0.75rem;">Total to Pay: ${kes(finalTotal)}</p>`;

  linesEl.querySelectorAll("[data-qty-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.qtyIdx);
      const delta = Number(btn.dataset.qtyDelta);
      state.items[idx].qty += delta;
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
    existing.qty += 1;
  } else {
    state.items.push({ id, name, color, price, size, qty: 1 });
  }
  saveBag();
  openBag();
});

function openBag() {
  document.querySelector("#backdrop")?.removeAttribute("hidden");
  document.querySelector("#drawer")?.removeAttribute("hidden");
  if (state.phone) {
    fetchVerifiedScores(state.phone);
  }
}

function closeBag() {
  document.querySelector("#backdrop")?.setAttribute("hidden", "");
  document.querySelector("#drawer")?.setAttribute("hidden", "");
}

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

async function pollOrderConfirmation({ orderRef, phone, deliveryLocation, snapshotItems, chargedAmount, redeemedScores, note, payBtn }) {
  state.polling = true;
  const maxAttempts = 24;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    await new Promise((r) => setTimeout(r, 3000));

    try {
      const res = await fetchWithTimeout(
        `${BACKEND_URL}/api/order-status/${encodeURIComponent(orderRef)}`,
        {},
        8000
      );
      if (!res.ok) continue;
      const data = await res.json();

      if (data.status === "COMPLETED") {
        state.polling = false;
        state.items = new Array();
        state.redeem = false;
        saveBag();
        fetchVerifiedScores(phone);

        const itemsSummary = snapshotItems
          .map((i) => `• ${i.qty}x ${i.name} (${i.color || "Standard"}, Size ${i.size})`)
          .join("\n");

        const waText = encodeURIComponent(
          `NEVAXBAN ORDER RECEIPT\n` +
          `Order Ref: ${orderRef}\n` +
          `M-Pesa Paid By: ${phone}\n` +
          `Delivery Landmark: ${deliveryLocation}\n` +
          `Items:\n${itemsSummary}\n` +
          (redeemedScores > 0 ? `Scores Used: -KES ${redeemedScores}\n` : "") +
          `Total Paid: KES ${chargedAmount}`
        );

        const waUrl = "https://" + "wa.me/254783499140?text=" + waText;

        if (note) {
          note.innerHTML = `
            <strong>Payment confirmed!</strong> View your official receipt or send it to our rider:<br/>
            <a href="receipt.html?ref=${encodeURIComponent(orderRef)}" target="_blank" rel="noopener"
               style="display:inline-block;margin-top:0.6rem;padding:0.6rem 1rem;border-radius:999px;background:#0f4c92;color:#fff;font-weight:700;text-align:center;width:100%;">
              Open &amp; Tear Official Receipt 🧾
            </a>
            <a href="${waUrl}" target="_blank" rel="noopener"
               style="display:inline-block;margin-top:0.45rem;padding:0.6rem 1rem;border-radius:999px;background:#25d366;color:#fff;font-weight:700;text-align:center;width:100%;">
              Send Receipt to WhatsApp (0783 499140)
            </a>`;
        }
        if (payBtn) payBtn.disabled = false;
        return;
      }

      if (data.status === "CANCELLED") {
        state.polling = false;
        if (note) note.textContent = "Payment was canceled or failed. Your bag is saved—you can try again.";
        if (payBtn) payBtn.disabled = false;
        return;
      }

      if (data.status === "REVIEW") {
        state.polling = false;
        if (note) {
          note.textContent = "Payment received with an amount mismatch. Please WhatsApp 0783 499140 with your M-Pesa SMS.";
        }
        if (payBtn) payBtn.disabled = false;
        return;
      }
    } catch (_err) {
      // Keep polling on transient network errors
    }
  }

  state.polling = false;
  if (note) {
    note.textContent = "Confirmation timed out. If money was deducted, please WhatsApp 0783 499140 with your M-Pesa SMS.";
  }
  if (payBtn) payBtn.disabled = false;
}

document.querySelector("#pay-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (state.polling) return;

  const note = document.querySelector("#pay-note");
  const phoneInput = document.querySelector("#phone");
  const locInput = document.querySelector("#location");
  const payBtn = event.target.querySelector(".pay");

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
  if (state.items.length === 0) {
    if (note) note.textContent = "Add a shoe to your bag first.";
    return;
  }

  const { discount } = getTotals();
  const snapshotItems = state.items.map((item) => ({ ...item }));

  if (payBtn) payBtn.disabled = true;
  if (note) note.textContent = "Sending M-Pesa prompt to your phone...";

  try {
    const response = await fetchWithTimeout(
      `${BACKEND_URL}/api/checkout`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone,
          deliveryLocation,
          items: snapshotItems,
          redeemScores: discount
        })
      },
      40000
    );

    const data = await response.json();

    if (!response.ok) {
      if (note) note.textContent = data.error || "Could not send M-Pesa prompt.";
      if (payBtn) payBtn.disabled = false;
      return;
    }

    localStorage.setItem("nvx_phone", phone);
    state.phone = phone;

    if (note) {
      note.textContent = "Prompt sent! Enter your M-Pesa PIN... Waiting for confirmation.";
    }

    await pollOrderConfirmation({
      orderRef: data.orderRef,
      phone,
      deliveryLocation,
      snapshotItems,
      chargedAmount: data.chargedAmount,
      redeemedScores: data.redeemedScores,
      note,
      payBtn
    });
  } catch (_err) {
    if (note) note.textContent = "Network error or server waking up. Please try again.";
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
  fetchVerifiedScores(state.phone);
}

loadDynamicProducts().then(() => {
  setupShoeColorsAndStock();
});
