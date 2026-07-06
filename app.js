const app = document.querySelector("#app");
const money = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 0 });
let state = { role: null, password: "", data: null, tab: "panel" };

const enc = new TextEncoder();
const dec = new TextDecoder();

function normPassword(value) {
  return String(value || "").trim().replace(/\s+/g, "").toLowerCase();
}

function b64ToBytes(value) {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}

function bytesToB64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

async function keyFromPassword(password, salt) {
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(normPassword(password)), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: b64ToBytes(salt), iterations: 250000, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function decryptPayload(payload, password) {
  const key = await keyFromPassword(password, payload.salt);
  const raw = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(payload.iv) }, key, b64ToBytes(payload.data));
  return JSON.parse(dec.decode(raw));
}

async function encryptPayload(data, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(normPassword(password)), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 250000, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(data)));
  return { salt: bytesToB64(salt), iv: bytesToB64(iv), data: bytesToB64(encrypted) };
}

function adjustedMonths(data) {
  const entries = data.entries || [];
  let cash = 0;
  let fund = data.settings?.loanNetFund || 0;
  return data.months.map((month) => {
    const monthEntries = entries.filter((entry) => entry.month === month.key);
    const extraIncome = monthEntries.filter((e) => e.type === "income").reduce((sum, e) => sum + Number(e.amount || 0), 0);
    const extraExpense = monthEntries.filter((e) => e.type !== "income").reduce((sum, e) => sum + Number(e.amount || 0), 0);
    const result = Number(month.income || 0) + extraIncome - Number(month.expenses || 0) - extraExpense;
    let used = 0;
    if (result < 0 && fund > 0) {
      used = Math.min(Math.abs(result), fund);
      fund -= used;
    }
    cash = Math.max(0, cash + result + used);
    return { ...month, extraIncome, extraExpense, adjustedResult: result, adjustedFundUsed: used, adjustedCash: cash, adjustedFundRemaining: fund };
  });
}

function summary(data) {
  const months = adjustedMonths(data);
  const last = months.at(-1);
  const critical = months.reduce((acc, item) => item.adjustedCash < acc.adjustedCash ? item : acc, months[0]);
  return { months, last, critical };
}

function nav() {
  const tabs = state.role === "owner"
    ? [["panel", "Panel"], ["months", "Mes a mes"], ["expenses", "Gastos"], ["spouse", "Esposa"], ["entries", "Registro"], ["context", "Contexto"]]
    : [["spouse", "Mi aporte"], ["context", "Contexto"]];
  return `<nav class="tabs">${tabs.map(([key, label]) => `<button class="${state.tab === key ? "active" : ""}" data-tab="${key}">${label}</button>`).join("")}<button data-logout>Salir</button></nav>`;
}

function layout(content) {
  return `
    <header class="top">
      <div>
        <p class="eyebrow">Finanzas personales</p>
        <h1>${state.role === "owner" ? "Panel completo" : "Aporte mensual"}</h1>
      </div>
      <div class="status">Datos cifrados en GitHub Pages</div>
    </header>
    ${nav()}
    ${content}
  `;
}

function renderLogin(error = "") {
  app.innerHTML = `
    <section class="login">
      <div>
        <p class="eyebrow">Acceso privado</p>
        <h1>Finanzas personales</h1>
        <p>La informacion financiera esta cifrada. Elegi tu vista e ingresa la clave.</p>
      </div>
      <form id="loginForm" class="panel">
        <label>Vista
          <select name="role">
            <option value="owner">Completa</option>
            <option value="spouse">Esposa</option>
          </select>
        </label>
        <label>Clave
          <input name="password" type="password" autocomplete="current-password" required />
        </label>
        ${error ? `<p class="error">${error}</p>` : ""}
        <button type="submit">Entrar</button>
      </form>
    </section>
  `;
  document.querySelector("#loginForm").addEventListener("submit", login);
}

async function login(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const role = form.get("role");
  const password = String(form.get("password") || "");
  try {
    const encrypted = await fetch("./encrypted-data.json", { cache: "no-store" }).then((r) => r.json());
    const base = await decryptPayload(encrypted[role], password);
    const localRaw = localStorage.getItem(`finanzas:${role}`);
    const data = localRaw ? await decryptPayload(JSON.parse(localRaw), password) : base;
    state = { role, password, data, tab: role === "owner" ? "panel" : "spouse" };
    render();
  } catch {
    renderLogin("Clave incorrecta o datos no disponibles.");
  }
}

async function saveLocal() {
  if (state.role !== "owner") return;
  const encrypted = await encryptPayload(state.data, state.password);
  localStorage.setItem("finanzas:owner", JSON.stringify(encrypted));
}

function panel() {
  const { months, last, critical } = summary(state.data);
  const totalIncome = months.reduce((sum, m) => sum + Number(m.income || 0) + m.extraIncome, 0);
  const totalExpense = months.reduce((sum, m) => sum + Number(m.expenses || 0) + m.extraExpense, 0);
  return `
    <section class="grid metrics">
      <article><span>Prestamo</span><strong>${money.format(state.data.settings.loanAmount)}</strong><small>Cuota ${money.format(state.data.settings.loanInstallment)} hasta julio 2027</small></article>
      <article><span>Fondo neto inicial</span><strong>${money.format(state.data.settings.loanNetFund)}</strong><small>Luego de cancelar deuda</small></article>
      <article><span>Caja final proyectada</span><strong>${money.format(last.adjustedCash)}</strong><small>${last.label}</small></article>
      <article><span>Mes mas justo</span><strong>${critical.label}</strong><small>${money.format(critical.adjustedCash)} de caja</small></article>
    </section>
    <section class="panel">
      <h2>Totales 2026/2027</h2>
      <div class="split"><span>Ingresos</span><strong>${money.format(totalIncome)}</strong></div>
      <div class="split"><span>Egresos</span><strong>${money.format(totalExpense)}</strong></div>
      <div class="split"><span>Resultado operativo</span><strong>${money.format(totalIncome - totalExpense)}</strong></div>
    </section>
  `;
}

function monthsView() {
  const months = adjustedMonths(state.data);
  return `
    <section class="table-wrap">
      <table>
        <thead><tr><th>Mes</th><th>Ingresos</th><th>Egresos</th><th>Resultado</th><th>Fondo usado</th><th>Caja</th><th>Aporte esposa</th></tr></thead>
        <tbody>${months.map((m) => `
          <tr>
            <td>${m.label}</td>
            <td>${money.format(m.income + m.extraIncome)}</td>
            <td>${money.format(m.expenses + m.extraExpense)}</td>
            <td class="${m.adjustedResult < 0 ? "bad" : "good"}">${money.format(m.adjustedResult)}</td>
            <td>${money.format(m.adjustedFundUsed)}</td>
            <td>${money.format(m.adjustedCash)}</td>
            <td>${money.format(m.spousePayment)}</td>
          </tr>`).join("")}</tbody>
      </table>
    </section>
    ${state.role === "owner" ? editMonths() : ""}
  `;
}

function editMonths() {
  return `
    <section class="panel">
      <h2>Editar mes</h2>
      <form id="monthForm" class="form-grid">
        <label>Mes<select name="key">${state.data.months.map((m) => `<option value="${m.key}">${m.label}</option>`).join("")}</select></label>
        <label>Ingresos<input name="income" type="number" /></label>
        <label>Egresos<input name="expenses" type="number" /></label>
        <label>Alquiler<input name="rent" type="number" /></label>
        <label>Aporte esposa<input name="spousePayment" type="number" /></label>
        <button>Guardar mes</button>
      </form>
    </section>
  `;
}

function expensesView() {
  return `<section class="cards">${state.data.expenseCatalog.map((item) => `
    <article class="panel">
      <p class="eyebrow">${item.category}</p>
      <h3>${item.item}</h3>
      <p>${item.period || ""}</p>
      <strong>${item.amount ? money.format(item.amount) : ""}</strong>
      <small>${item.note || ""}</small>
    </article>
  `).join("")}</section>`;
}

function spouseView() {
  const months = state.data.months;
  const nextMonth = months.find((m) => m.key >= "2026-08") || months[0];
  return `
    <section class="grid metrics">
      <article>
        <span>Proximo pago</span>
        <strong>${money.format(nextMonth.spousePayment)}</strong>
        <small>${nextMonth.label} · ${nextMonth.spouseScheme}</small>
      </article>
      <article>
        <span>Incluye cuota propia</span>
        <strong>${nextMonth.spouseExtra ? money.format(nextMonth.spouseExtra) : "No"}</strong>
        <small>Solo cuando corresponda</small>
      </article>
      <article>
        <span>Base compartida</span>
        <strong>${money.format(nextMonth.sharedBase)}</strong>
        <small>Alquiler, servicios, expensas y streams</small>
      </article>
    </section>
    <section class="table-wrap">
      <table>
        <thead><tr><th>Mes</th><th>Monto a pagar</th><th>Regla aplicada</th><th>Base compartida</th><th>Cuota propia</th></tr></thead>
        <tbody>${months.map((m) => `
          <tr>
            <td>${m.label}</td>
            <td><strong>${money.format(m.spousePayment)}</strong></td>
            <td>${m.spouseScheme}</td>
            <td>${money.format(m.sharedBase)}</td>
            <td>${m.spouseExtra ? money.format(m.spouseExtra) : "-"}</td>
          </tr>`).join("")}</tbody>
      </table>
    </section>
    <section class="cards">${state.data.sharedItems.map((item) => `
      <article class="panel"><p class="eyebrow">${item.category}</p><h3>${item.item}</h3><strong>${item.amount ? money.format(item.amount) : "Variable"}</strong><small>${item.mode}</small></article>
    `).join("")}</section>
  `;
}

function entriesView() {
  return `
    <section class="panel">
      <h2>Agregar movimiento</h2>
      <form id="entryForm" class="form-grid">
        <label>Mes<select name="month">${state.data.months.map((m) => `<option value="${m.key}">${m.label}</option>`).join("")}</select></label>
        <label>Tipo<select name="type"><option value="expense">Gasto</option><option value="income">Ingreso</option><option value="shared">Compartido</option></select></label>
        <label>Descripcion<input name="description" required /></label>
        <label>Monto<input name="amount" type="number" required /></label>
        <button>Agregar</button>
      </form>
    </section>
    <section class="table-wrap">
      <table>
        <thead><tr><th>Mes</th><th>Tipo</th><th>Descripcion</th><th>Monto</th><th></th></tr></thead>
        <tbody>${(state.data.entries || []).map((e, index) => `<tr><td>${e.month}</td><td>${e.type}</td><td>${e.description}</td><td>${money.format(e.amount)}</td><td><button data-delete="${index}">Borrar</button></td></tr>`).join("")}</tbody>
      </table>
    </section>
  `;
}

function contextView() {
  const text = state.role === "owner" ? state.data.context.owner : state.data.context.spouse;
  return `<section class="panel"><h2>Contexto</h2><p>${text}</p><p>Esta version funciona en GitHub Pages con datos cifrados. Los cambios locales se guardan en este navegador.</p></section>`;
}

function render() {
  if (!state.data) return renderLogin();
  const views = { panel, months: monthsView, expenses: expensesView, spouse: spouseView, entries: entriesView, context: contextView };
  app.innerHTML = layout(views[state.tab]());
  app.querySelectorAll("[data-tab]").forEach((btn) => btn.addEventListener("click", () => { state.tab = btn.dataset.tab; render(); }));
  app.querySelector("[data-logout]")?.addEventListener("click", () => { state = { role: null, password: "", data: null, tab: "panel" }; renderLogin(); });
  app.querySelector("#entryForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    state.data.entries = state.data.entries || [];
    state.data.entries.push({ month: form.get("month"), type: form.get("type"), description: form.get("description"), amount: Number(form.get("amount")) });
    await saveLocal();
    render();
  });
  app.querySelectorAll("[data-delete]").forEach((btn) => btn.addEventListener("click", async () => {
    state.data.entries.splice(Number(btn.dataset.delete), 1);
    await saveLocal();
    render();
  }));
  app.querySelector("#monthForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const month = state.data.months.find((m) => m.key === form.get("key"));
    ["income", "expenses", "rent", "spousePayment"].forEach((key) => {
      if (form.get(key) !== "") month[key] = Number(form.get(key));
    });
    await saveLocal();
    render();
  });
}

renderLogin();
