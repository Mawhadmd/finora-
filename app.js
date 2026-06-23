/* ============================================================
   Finora — local-first money & crypto tracker (PWA)
   All data lives in localStorage on this device.
   ============================================================ */

let STORE_KEY = "finora.v1"; // namespaced per Google account once signed in

// Called by auth.js after a successful Google sign-in.
function setActiveUser(user) {
  STORE_KEY = "finora.v1." + user.sub;
  state = loadState();
}

const COINS = {
  bitcoin:  { sym: "BTC", name: "Bitcoin", emoji: "₿" },
  ethereum: { sym: "ETH", name: "Ethereum", emoji: "Ξ" },
  solana:   { sym: "SOL", name: "Solana", emoji: "◎" },
};

const CURRENCIES = {
  USD: "$", EUR: "€", GBP: "£", JPY: "¥", AUD: "$", CAD: "$",
};

/* ---------- State ---------- */
const defaultState = () => ({
  bank: { balance: 0, updatedAt: null },
  spending: [],      // {id, date(YYYY-MM-DD), amount, category, note}
  investments: [],   // {id, coin, invested, qty, date}
  assets: [],        // {id, name, price, date(YYYY-MM-DD), rate}
  settings: {
    currency: "USD",
    reminderOn: false,
    reminderTime: "20:00",
    lastReminderDismissed: null, // YYYY-MM-DD
    lastAdvice: "",
    lastAdviceAt: null,
  },
});

let state = loadState();
let appStarted = false;
let prices = {};        // { bitcoin: {price, change24h}, ... }
let pricesLoadedAt = 0;

// --- Bridge for firebase.js (cloud sync) ---
// Read current state when seeding a fresh cloud account.
window.getState = () => state;
// Apply state pushed from the cloud (this or another device).
window.applyRemoteState = (remote) => {
  if (remote && typeof remote === "object") state = { ...defaultState(), ...remote };
  if (appStarted) renderAll();
};

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return defaultState();
    return { ...defaultState(), ...JSON.parse(raw) };
  } catch {
    return defaultState();
  }
}
function save() {
  localStorage.setItem(STORE_KEY, JSON.stringify(state)); // instant local cache + offline
  if (window.Backend && window.Backend.mode === "cloud") {
    window.Backend.save(state); // sync to Firestore (debounced)
  }
}

/* ---------- Helpers ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const todayStr = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD local

function curSymbol() { return CURRENCIES[state.settings.currency] || "$"; }

function fmtMoney(n, opts = {}) {
  const v = Number(n) || 0;
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: state.settings.currency,
      maximumFractionDigits: opts.precise ? 2 : (Math.abs(v) >= 1000 ? 0 : 2),
    }).format(v);
  } catch {
    return curSymbol() + v.toFixed(2);
  }
}
function fmtPct(n) {
  const v = Number(n) || 0;
  return (v >= 0 ? "+" : "") + v.toFixed(2) + "%";
}
function yearsSince(dateStr) {
  if (!dateStr) return 0;
  const ms = Date.now() - new Date(dateStr + "T00:00:00").getTime();
  return Math.max(0, ms / (365.25 * 24 * 3600 * 1000));
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add("hidden"), 2200);
}

/* ---------- Computed totals ---------- */
function investmentValue(inv) {
  const p = prices[inv.coin]?.price;
  if (!p) return null;
  return inv.qty * p;
}
function portfolioTotals() {
  let invested = 0, current = 0, hasPrices = false;
  for (const inv of state.investments) {
    invested += inv.invested;
    const val = investmentValue(inv);
    if (val != null) { current += val; hasPrices = true; }
    else current += inv.invested; // fall back so net worth isn't blank
  }
  return { invested, current, hasPrices, profit: current - invested };
}
function assetValue(a) {
  // Prefer Grok's cached resale estimate when present; else depreciation curve.
  if (typeof a.aiValue === "number" && isFinite(a.aiValue)) return a.aiValue;
  return a.price * Math.pow(1 - a.rate, yearsSince(a.date));
}
function assetsTotal() {
  return state.assets.reduce((s, a) => s + assetValue(a), 0);
}
function spentOn(dateStr) {
  return state.spending.filter(s => s.date === dateStr).reduce((s, x) => s + x.amount, 0);
}
function spentThisMonth() {
  const m = todayStr().slice(0, 7);
  return state.spending.filter(s => s.date.startsWith(m)).reduce((s, x) => s + x.amount, 0);
}

/* ============================================================
   Crypto prices (CoinGecko public API)
   ============================================================ */
async function fetchPrices(force = false) {
  if (!force && Date.now() - pricesLoadedAt < 60_000 && Object.keys(prices).length) return;
  const vs = state.settings.currency.toLowerCase();
  const ids = Object.keys(COINS).join(",");
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=${vs}&include_24hr_change=true`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error("bad status " + res.status);
    const data = await res.json();
    const next = {};
    for (const id of Object.keys(COINS)) {
      if (data[id]) {
        next[id] = { price: data[id][vs], change24h: data[id][vs + "_24h_change"] ?? 0 };
      }
    }
    prices = next;
    pricesLoadedAt = Date.now();
  } catch (err) {
    console.warn("price fetch failed", err);
    if (!Object.keys(prices).length) toast("Couldn't load live prices (offline?)");
  }
}

/* ============================================================
   Rendering
   ============================================================ */
function renderAll() {
  $$("[data-cur-symbol]").forEach(el => el.textContent = curSymbol());
  renderDashboard();
  renderBank();
  renderSpending();
  renderInvestments();
  renderAssets();
  renderReminderBanner();
}

function renderDashboard() {
  $("#dash-date").textContent = new Date().toLocaleDateString(undefined, {
    weekday: "long", month: "long", day: "numeric",
  });

  const port = portfolioTotals();
  const assets = assetsTotal();
  const liquid = state.bank.balance + port.current; // assets excluded — liquid only
  $("#net-worth").textContent = fmtMoney(liquid);
  $("#net-break").textContent =
    `${fmtMoney(state.bank.balance)} cash · ${fmtMoney(port.current)} crypto`;

  $("#dash-bank").textContent = fmtMoney(state.bank.balance);
  $("#dash-spent-today").textContent = fmtMoney(spentOn(todayStr()));
  $("#dash-invest").textContent = fmtMoney(port.current);

  const deltaEl = $("#dash-invest-delta");
  if (port.invested > 0 && port.hasPrices) {
    const pct = (port.profit / port.invested) * 100;
    deltaEl.textContent = `${port.profit >= 0 ? "▲" : "▼"} ${fmtMoney(Math.abs(port.profit))} (${fmtPct(pct)})`;
    deltaEl.className = "delta " + (port.profit >= 0 ? "up" : "down");
  } else {
    deltaEl.textContent = "";
  }

  $("#dash-assets").textContent = fmtMoney(assets);

  // Prices
  const pr = $("#dash-prices");
  pr.innerHTML = "";
  for (const [id, meta] of Object.entries(COINS)) {
    const p = prices[id];
    const chg = p?.change24h ?? 0;
    pr.insertAdjacentHTML("beforeend", `
      <div class="price-chip">
        <div class="sym">${meta.emoji} ${meta.sym}</div>
        <div class="val">${p ? fmtMoney(p.price) : "…"}</div>
        <div class="chg ${chg >= 0 ? "up" : "down"}">${p ? fmtPct(chg) : ""}</div>
      </div>`);
  }

  // Stored AI advice
  if (state.settings.lastAdvice) {
    $("#advice-output").innerHTML = adviceToHtml(state.settings.lastAdvice);
    $("#advice-meta").textContent = state.settings.lastAdviceAt
      ? "Updated " + new Date(state.settings.lastAdviceAt).toLocaleString()
      : "";
  }

  // Recent spending
  const recent = [...state.spending].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id)).slice(0, 5);
  const ul = $("#dash-recent");
  ul.innerHTML = recent.length ? "" : `<li class="empty">No spending logged yet.</li>`;
  for (const s of recent) {
    ul.insertAdjacentHTML("beforeend", `
      <li>
        <div class="li-main"><span class="t">${esc(s.note || s.category)}</span>
        <span class="s">${s.category} · ${s.date}</span></div>
        <span class="li-amt down">−${fmtMoney(s.amount)}</span>
      </li>`);
  }
}

function renderBank() {
  $("#bank-balance").value = state.bank.balance || "";
  $("#bank-updated").textContent = state.bank.updatedAt
    ? "Last updated " + new Date(state.bank.updatedAt).toLocaleString()
    : "Not set yet.";
}

function renderSpending() {
  $("#spend-month-total").textContent = fmtMoney(spentThisMonth());
  const list = [...state.spending].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
  const ul = $("#spend-list");
  ul.innerHTML = list.length ? "" : `<li class="empty">Nothing logged yet.</li>`;
  for (const s of list) {
    ul.insertAdjacentHTML("beforeend", `
      <li>
        <div class="li-main"><span class="t">${esc(s.note || s.category)}</span>
        <span class="s">${s.category} · ${s.date}</span></div>
        <div class="li-right">
          <span class="li-amt down">−${fmtMoney(s.amount)}</span>
          <button class="del-btn" data-del-spend="${s.id}" aria-label="Delete">🗑</button>
        </div>
      </li>`);
  }
}

function renderInvestments() {
  const port = portfolioTotals();
  const deltaEl = $("#inv-total-delta");
  if (port.invested > 0 && port.hasPrices) {
    const pct = (port.profit / port.invested) * 100;
    deltaEl.textContent = `${fmtMoney(port.profit)} (${fmtPct(pct)})`;
    deltaEl.style.color = port.profit >= 0 ? "var(--green)" : "var(--red)";
  } else {
    deltaEl.textContent = port.hasPrices ? "—" : "loading…";
    deltaEl.style.color = "";
  }

  const ul = $("#inv-list");
  ul.innerHTML = state.investments.length ? "" : `<li class="empty">No holdings yet.</li>`;
  for (const inv of state.investments) {
    const meta = COINS[inv.coin];
    const val = investmentValue(inv);
    const profit = val != null ? val - inv.invested : null;
    const pct = profit != null && inv.invested > 0 ? (profit / inv.invested) * 100 : null;
    const cls = profit == null ? "" : (profit >= 0 ? "up" : "down");
    ul.insertAdjacentHTML("beforeend", `
      <li>
        <div class="li-main">
          <span class="t">${meta.emoji} ${meta.name}</span>
          <span class="s">${inv.qty.toLocaleString(undefined,{maximumFractionDigits:8})} ${meta.sym} · invested ${fmtMoney(inv.invested)}</span>
        </div>
        <div class="li-right">
          <div>
            <div class="li-amt">${val != null ? fmtMoney(val) : "…"}</div>
            <div class="delta ${cls}">${pct != null ? fmtPct(pct) : ""}</div>
          </div>
          <button class="del-btn" data-del-inv="${inv.id}" aria-label="Delete">🗑</button>
        </div>
      </li>`);
  }
}

function renderAssets() {
  $("#asset-total").textContent = fmtMoney(assetsTotal());
  const ul = $("#asset-list");
  ul.innerHTML = state.assets.length ? "" : `<li class="empty">No items yet.</li>`;
  for (const a of state.assets) {
    const now = assetValue(a);
    const lost = a.price - now;
    const pct = a.price > 0 ? (lost / a.price) * 100 : 0;
    const isAi = typeof a.aiValue === "number" && isFinite(a.aiValue);
    const sub = isAi
      ? `Paid ${fmtMoney(a.price)} · ${esc(a.aiNote || "AI resale estimate")}`
      : `Paid ${fmtMoney(a.price)} · −${(a.rate*100).toFixed(0)}%/yr · ${a.date}`;
    ul.insertAdjacentHTML("beforeend", `
      <li>
        <div class="li-main">
          <span class="t">${esc(a.name)}${isAi ? '<span class="ai-badge">AI</span>' : ''}</span>
          <span class="s">${sub}</span>
        </div>
        <div class="li-right">
          <div>
            <div class="li-amt">${fmtMoney(now)}</div>
            <div class="delta ${lost >= 0 ? "down" : "up"}">${lost >= 0 ? "−" : "+"}${fmtPct(Math.abs(pct)).replace("+","")}</div>
          </div>
          <button class="del-btn" data-del-asset="${a.id}" aria-label="Delete">🗑</button>
        </div>
      </li>`);
  }
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
}

// Snapshot of finances sent to the AI advisor.
function buildSnapshot() {
  const port = portfolioTotals();
  return {
    currency: state.settings.currency,
    bankBalance: round2(state.bank.balance),
    crypto: { invested: round2(port.invested), currentValue: round2(port.current), profit: round2(port.profit) },
    holdings: state.investments.map(i => ({ coin: i.coin, invested: round2(i.invested), qty: i.qty })),
    assets: state.assets.map(a => ({ name: a.name, estValue: round2(assetValue(a)) })),
    spendingThisMonth: round2(spentThisMonth()),
    recentSpending: state.spending.slice(-12).map(s => ({ date: s.date, amount: s.amount, category: s.category })),
    livePrices: prices,
  };
}
function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

function grokError(e) {
  console.warn("Grok error:", e);
  if (e && e.message) return e.message;
  return "AI request failed. Try again.";
}

// Minimal + safe markdown -> HTML for advice bullets.
function adviceToHtml(md) {
  const lines = String(md).split(/\r?\n/);
  let html = "", inList = false;
  const inline = (t) => esc(t)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`(.+?)`/g, "<code>$1</code>");
  for (const raw of lines) {
    const line = raw.trim();
    if (/^[-*]\s+/.test(line)) {
      if (!inList) { html += "<ul>"; inList = true; }
      html += `<li>${inline(line.replace(/^[-*]\s+/, ""))}</li>`;
    } else {
      if (inList) { html += "</ul>"; inList = false; }
      if (line) html += `<p>${inline(line)}</p>`;
    }
  }
  if (inList) html += "</ul>";
  return html || `<p>${inline(md)}</p>`;
}

/* ============================================================
   Reminder logic
   ============================================================ */
function renderReminderBanner() {
  const banner = $("#reminder-banner");
  const today = todayStr();
  const shouldRemind =
    state.settings.reminderOn &&
    spentOn(today) === 0 &&
    state.settings.lastReminderDismissed !== today &&
    nowPastReminderTime();
  banner.classList.toggle("hidden", !shouldRemind);
}
function nowPastReminderTime() {
  const [h, m] = (state.settings.reminderTime || "20:00").split(":").map(Number);
  const now = new Date();
  return now.getHours() > h || (now.getHours() === h && now.getMinutes() >= m);
}
function maybeNotify() {
  if (!state.settings.reminderOn) return;
  if (Notification?.permission !== "granted") return;
  if (spentOn(todayStr()) > 0) return;
  if (!nowPastReminderTime()) return;
  if (state.settings.lastReminderDismissed === todayStr()) return;
  const lastShown = sessionStorage.getItem("notifShown");
  if (lastShown === todayStr()) return;
  sessionStorage.setItem("notifShown", todayStr());
  new Notification("Finora", { body: "Don't forget to log today's spending 💸", icon: "icons/icon-192.png" });
}

/* ============================================================
   Navigation
   ============================================================ */
function goto(view) {
  $$(".view").forEach(v => v.classList.toggle("hidden", v.dataset.view !== view));
  $$(".tab").forEach(t => t.classList.toggle("active", t.dataset.goto === view));
  window.scrollTo(0, 0);
}

/* ============================================================
   Event wiring
   ============================================================ */
function bind() {
  // Nav + any [data-goto]
  document.body.addEventListener("click", (e) => {
    const navBtn = e.target.closest("[data-goto]");
    if (navBtn) goto(navBtn.dataset.goto);
  });

  // Reminder dismiss
  $("#dismiss-reminder").addEventListener("click", () => {
    state.settings.lastReminderDismissed = todayStr();
    save(); renderReminderBanner();
  });

  /* ---- Bank ---- */
  $("#save-bank").addEventListener("click", () => {
    const v = parseFloat($("#bank-balance").value);
    state.bank.balance = isFinite(v) ? v : 0;
    state.bank.updatedAt = Date.now();
    save(); renderAll(); toast("Balance saved");
  });
  $("#bank-withdraw").addEventListener("click", () => adjustBank(-1));
  $("#bank-deposit").addEventListener("click", () => adjustBank(1));
  function adjustBank(sign) {
    const v = parseFloat($("#bank-adjust").value);
    if (!isFinite(v) || v <= 0) return toast("Enter an amount");
    state.bank.balance += sign * v;
    state.bank.updatedAt = Date.now();
    $("#bank-adjust").value = "";
    save(); renderAll();
    toast(sign > 0 ? "Deposited" : "Withdrawn");
  }

  /* ---- Spending ---- */
  $("#spend-date").value = todayStr();
  $("#add-spend").addEventListener("click", () => {
    const amount = parseFloat($("#spend-amount").value);
    if (!isFinite(amount) || amount <= 0) return toast("Enter an amount");
    const entry = {
      id: uid(),
      date: $("#spend-date").value || todayStr(),
      amount,
      category: $("#spend-category").value,
      note: $("#spend-note").value.trim(),
    };
    state.spending.push(entry);
    if ($("#spend-from-bank").checked) state.bank.balance -= amount;
    save(); renderAll();
    $("#spend-amount").value = ""; $("#spend-note").value = "";
    toast("Spending logged");
  });
  $("#spend-list").addEventListener("click", (e) => {
    const id = e.target.closest("[data-del-spend]")?.dataset.delSpend;
    if (id) { state.spending = state.spending.filter(s => s.id !== id); save(); renderAll(); }
  });

  /* ---- Investments ---- */
  $("#add-inv").addEventListener("click", async () => {
    const coin = $("#inv-coin").value;
    let invested = parseFloat($("#inv-amount").value);
    let qty = parseFloat($("#inv-qty").value);
    const hasInvested = isFinite(invested) && invested > 0;
    const hasQty = isFinite(qty) && qty > 0;

    if (!hasInvested && !hasQty) return toast("Enter amount invested or coins held");

    // Fill in whichever field is blank using the live price.
    if (!hasInvested || !hasQty) {
      await fetchPrices();
      const p = prices[coin]?.price;
      if (!p) return toast("Price unavailable — fill in both fields");
      if (!hasQty) qty = invested / p;          // amount → coins
      else invested = qty * p;                   // coins → amount
    }

    state.investments.push({ id: uid(), coin, invested, qty, date: todayStr() });
    save(); renderAll();
    $("#inv-amount").value = ""; $("#inv-qty").value = "";
    toast("Holding added");
  });
  $("#inv-list").addEventListener("click", (e) => {
    const id = e.target.closest("[data-del-inv]")?.dataset.delInv;
    if (id) { state.investments = state.investments.filter(i => i.id !== id); save(); renderAll(); }
  });
  $("#refresh-prices").addEventListener("click", async () => {
    toast("Refreshing…");
    await fetchPrices(true);
    renderAll();
  });

  /* ---- Assets ---- */
  $("#asset-date").value = todayStr();
  $("#asset-rate").addEventListener("change", () => {
    $("#asset-custom-wrap").classList.toggle("hidden", $("#asset-rate").value !== "custom");
  });
  $("#add-asset").addEventListener("click", () => {
    const name = $("#asset-name").value.trim();
    const price = parseFloat($("#asset-price").value);
    if (!name) return toast("Enter a name");
    if (!isFinite(price) || price <= 0) return toast("Enter purchase price");
    let rate = $("#asset-rate").value === "custom"
      ? (parseFloat($("#asset-custom").value) || 0) / 100
      : parseFloat($("#asset-rate").value);
    rate = Math.min(Math.max(rate, 0), 0.99);
    state.assets.push({ id: uid(), name, price, date: $("#asset-date").value || todayStr(), rate });
    save(); renderAll();
    $("#asset-name").value = ""; $("#asset-price").value = "";
    toast("Item added");
  });
  $("#asset-list").addEventListener("click", (e) => {
    const id = e.target.closest("[data-del-asset]")?.dataset.delAsset;
    if (id) { state.assets = state.assets.filter(a => a.id !== id); save(); renderAll(); }
  });

  /* ---- AI: financial advice ---- */
  $("#get-advice").addEventListener("click", async () => {
    if (!window.Grok) return toast("AI needs Google sign-in");
    const btn = $("#get-advice"), out = $("#advice-output");
    btn.disabled = true;
    out.innerHTML = '<p class="hint"><span class="spinner"></span> Asking Grok…</p>';
    try {
      const advice = await window.Grok.advise(buildSnapshot());
      state.settings.lastAdvice = advice;
      state.settings.lastAdviceAt = Date.now();
      save();
      out.innerHTML = adviceToHtml(advice);
      $("#advice-meta").textContent = "Updated " + new Date().toLocaleString();
    } catch (e) {
      out.innerHTML = `<p class="hint">${esc(grokError(e))}</p>`;
    } finally {
      btn.disabled = false;
    }
  });

  /* ---- AI: asset resale valuation (cached) ---- */
  $("#valuate-assets").addEventListener("click", async () => {
    if (!window.Grok) return toast("AI needs Google sign-in");
    if (!state.assets.length) return toast("Add some items first");
    const btn = $("#valuate-assets");
    const orig = btn.textContent;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Valuing…';
    try {
      const items = state.assets.map(a => ({ name: a.name, price: a.price }));
      const values = await window.Grok.valuate(items, state.settings.currency);
      const byName = {};
      for (const v of values) byName[String(v.name).toLowerCase()] = v;
      let n = 0;
      for (const a of state.assets) {
        const v = byName[a.name.toLowerCase()];
        if (v && isFinite(Number(v.value))) {
          a.aiValue = Number(v.value);
          a.aiNote = v.note || "AI resale estimate";
          a.aiValuedAt = Date.now();
          n++;
        }
      }
      save(); renderAll();
      toast(n ? `Updated ${n} item${n > 1 ? "s" : ""}` : "No values returned");
    } catch (e) {
      toast(grokError(e));
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });

  /* ---- Settings ---- */
  $("#set-currency").value = state.settings.currency;
  $("#set-currency").addEventListener("change", async () => {
    state.settings.currency = $("#set-currency").value;
    save();
    await fetchPrices(true);
    renderAll();
  });
  $("#set-reminder-on").checked = state.settings.reminderOn;
  $("#set-reminder-on").addEventListener("change", () => {
    state.settings.reminderOn = $("#set-reminder-on").checked;
    save(); renderReminderBanner();
  });
  $("#set-reminder-time").value = state.settings.reminderTime;
  $("#set-reminder-time").addEventListener("change", () => {
    state.settings.reminderTime = $("#set-reminder-time").value;
    save(); renderReminderBanner();
  });
  $("#enable-notifs").addEventListener("click", async () => {
    if (!("Notification" in window)) return toast("Notifications not supported");
    const perm = await Notification.requestPermission();
    updateNotifStatus();
    if (perm === "granted") toast("Notifications enabled");
  });

  // Sign out
  $("#sign-out")?.addEventListener("click", () => window.Auth?.signOut());

  // Data export / import / reset
  $("#export-data").addEventListener("click", exportData);
  $("#import-data").addEventListener("click", () => $("#import-file").click());
  $("#import-file").addEventListener("change", importData);
  $("#reset-data").addEventListener("click", () => {
    if (confirm("Erase ALL data on this device? This can't be undone.")) {
      localStorage.removeItem(STORE_KEY);
      state = defaultState();
      save(); renderAll(); toast("All data reset");
    }
  });
}

function updateNotifStatus() {
  const el = $("#notif-status");
  if (!("Notification" in window)) { el.textContent = "Not supported in this browser."; return; }
  el.textContent = "Permission: " + Notification.permission +
    (Notification.permission === "granted" ? " ✓" : "");
}

async function exportData() {
  const json = JSON.stringify(state, null, 2);
  const filename = `finora-backup-${todayStr()}.json`;

  // On iPhone/iPad, use the native share sheet so you can AirDrop the
  // backup to another phone or "Save to Files" (iCloud Drive) directly.
  try {
    const file = new File([json], filename, { type: "application/json" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: "Finora backup" });
      return;
    }
  } catch (err) {
    if (err && err.name === "AbortError") return; // user cancelled the share sheet
    // otherwise fall through to download
  }

  // Desktop / unsupported: normal file download.
  const blob = new Blob([json], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
function importData(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      state = { ...defaultState(), ...data };
      save(); renderAll(); toast("Data imported");
    } catch { toast("Invalid file"); }
  };
  reader.readAsText(file);
  e.target.value = "";
}

/* ============================================================
   Boot
   ============================================================ */
async function init() {
  appStarted = true;
  bind();
  updateNotifStatus();
  renderAll();
  await fetchPrices();
  renderAll();
  maybeNotify();

  // Refresh prices + reminder check periodically while open
  setInterval(async () => { await fetchPrices(); renderAll(); maybeNotify(); }, 60_000);

  // Re-check when app regains focus (common on iPhone PWA)
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) { fetchPrices().then(renderAll); maybeNotify(); }
  });

  renderAccount();
}

// Register the service worker once, regardless of auth state.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

// Show the signed-in account in Settings + wire sign-out.
function renderAccount() {
  const user = window.Auth?.currentUser;
  if (!user) return;
  const box = $("#account-box");
  if (box) {
    box.innerHTML = `
      <img class="avatar" src="${esc(user.picture || "")}" alt="" referrerpolicy="no-referrer" />
      <div class="li-main">
        <span class="t">${esc(user.name || "Signed in")}</span>
        <span class="s">${esc(user.email || "")}</span>
      </div>`;
  }
}

// auth.js calls this after a successful sign-in.
window.startApp = function () {
  const overlay = document.getElementById("login");
  if (overlay) overlay.classList.add("hidden");
  document.getElementById("app").classList.remove("hidden");
  init();
};
