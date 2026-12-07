/* Ждём дембеля — Telegram Mini App
 * Без бэкенда: данные лежат в Telegram CloudStorage (синхронизируются между устройствами)
 * и дублируются в localStorage. Вне Telegram работает как обычный сайт.
 */
(() => {
  "use strict";

  const tg = window.Telegram && window.Telegram.WebApp;
  const CFG = window.APP_CONFIG || {};
  const DAY = 86400000;
  const $ = (id) => document.getElementById(id);
  const botConfigured = CFG.BOT_USERNAME && CFG.BOT_USERNAME !== "YOUR_BOT_USERNAME";

  // ============ УТИЛИТЫ ============
  const pad = (n) => String(n).padStart(2, "0");
  const plural = (n, f) => {
    n = Math.abs(Math.floor(n));
    const n10 = n % 10, n100 = n % 100;
    if (n10 === 1 && n100 !== 11) return f[0];
    if (n10 >= 2 && n10 <= 4 && (n100 < 10 || n100 >= 20)) return f[1];
    return f[2];
  };
  const DAYS_F = ["день", "дня", "дней"];
  const fmtNum = (n) => Math.floor(n).toLocaleString("ru-RU");
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const parseDate = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const toISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const addMonths = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, d.getDate());
  const dayDiff = (a, b) => Math.round((midnight(b) - midnight(a)) / DAY);
  const fmtDate = (d, withYear = true) =>
    d.toLocaleDateString("ru-RU", withYear ? { day: "numeric", month: "long", year: "numeric" } : { day: "numeric", month: "long" });
  const weekday = (d) => d.toLocaleDateString("ru-RU", { weekday: "long" });
  const uid = () => Math.random().toString(36).slice(2, 10);

  const b64urlEncode = (str) => {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    bytes.forEach((b) => (bin += String.fromCharCode(b)));
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  const b64urlDecode = (s) => {
    s = s.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    const bin = atob(s);
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  };

  const haptic = (type = "light") => {
    try {
      if (!tg || !tg.HapticFeedback) return;
      if (type === "success" || type === "error" || type === "warning") tg.HapticFeedback.notificationOccurred(type);
      else if (type === "select") tg.HapticFeedback.selectionChanged();
      else tg.HapticFeedback.impactOccurred(type);
    } catch (_) {}
  };

  let toastTimer;
  const toast = (text, ms = 2600) => {
    const t = $("toast");
    t.textContent = text;
    t.hidden = false;
    t.style.animation = "none"; void t.offsetWidth; t.style.animation = "";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), ms);
  };

  // ============ ХРАНИЛИЩЕ ============
  const cloudOK = !!(tg && tg.CloudStorage && tg.isVersionAtLeast && tg.isVersionAtLeast("6.9"));
  const cloud = {
    get: (keys) => new Promise((res) => {
      if (!cloudOK) return res({});
      try { tg.CloudStorage.getItems(keys, (err, vals) => res(err ? {} : vals || {})); } catch (_) { res({}); }
    }),
    set: (k, v) => new Promise((res) => {
      if (!cloudOK) return res();
      try { tg.CloudStorage.setItem(k, v, () => res()); } catch (_) { res(); }
    }),
    remove: (keys) => new Promise((res) => {
      if (!cloudOK || !keys.length) return res();
      try { tg.CloudStorage.removeItems(keys, () => res()); } catch (_) { res(); }
    }),
  };
  const ls = {
    get: (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} },
    del: (k) => { try { localStorage.removeItem(k); } catch (_) {} },
  };

  let state = { profiles: [], current: null, updatedAt: 0 };
  const photos = {}; // id -> dataURL

  function loadLocal() {
    try {
      const s = JSON.parse(ls.get("dembel_state") || "null");
      if (s && Array.isArray(s.profiles)) state = s;
    } catch (_) {}
  }
  async function loadCloud() {
    const v = await cloud.get(["dembel_state"]);
    if (!v.dembel_state) return false;
    try {
      const s = JSON.parse(v.dembel_state);
      if (s && Array.isArray(s.profiles) && (s.updatedAt || 0) > (state.updatedAt || 0)) {
        state = s;
        ls.set("dembel_state", v.dembel_state);
        return true;
      }
    } catch (_) {}
    return false;
  }
  function save() {
    state.updatedAt = Date.now();
    const json = JSON.stringify(state);
    ls.set("dembel_state", json);
    cloud.set("dembel_state", json);
  }

  const CHUNK = 4000;
  async function savePhoto(id, dataURL) {
    photos[id] = dataURL;
    ls.set("photo_" + id, dataURL);
    if (!cloudOK) return;
    const old = await cloud.get(["ph_" + id + "_n"]);
    const oldN = parseInt(old["ph_" + id + "_n"] || "0", 10);
    const n = Math.ceil(dataURL.length / CHUNK);
    for (let i = 0; i < n; i++) await cloud.set(`ph_${id}_${i}`, dataURL.slice(i * CHUNK, (i + 1) * CHUNK));
    await cloud.set("ph_" + id + "_n", String(n));
    const extra = [];
    for (let i = n; i < oldN; i++) extra.push(`ph_${id}_${i}`);
    await cloud.remove(extra);
  }
  async function deletePhoto(id) {
    delete photos[id];
    ls.del("photo_" + id);
    if (!cloudOK) return;
    const old = await cloud.get(["ph_" + id + "_n"]);
    const n = parseInt(old["ph_" + id + "_n"] || "0", 10);
    const keys = ["ph_" + id + "_n"];
    for (let i = 0; i < n; i++) keys.push(`ph_${id}_${i}`);
    await cloud.remove(keys);
  }
  async function loadPhoto(id) {
    if (photos[id]) return photos[id];
    const local = ls.get("photo_" + id);
    if (local) return (photos[id] = local);
    if (!cloudOK) return null;
    const meta = await cloud.get(["ph_" + id + "_n"]);
    const n = parseInt(meta["ph_" + id + "_n"] || "0", 10);
    if (!n) return null;
    const keys = Array.from({ length: n }, (_, i) => `ph_${id}_${i}`);
    const vals = await cloud.get(keys);
    const data = keys.map((k) => vals[k] || "").join("");
    if (!data.startsWith("data:image")) return null;
    ls.set("photo_" + id, data);
    return (photos[id] = data);
  }

  const currentProfile = () => state.profiles.find((p) => p.id === state.current) || state.profiles[0] || null;

  // ============ РАСЧЁТЫ ============
  function compute(p, now = new Date()) {
    const s = parseDate(p.start), e = parseDate(p.end);
    const total = e - s;
    const elapsed = Math.min(Math.max(now - s, 0), total);
    const phase = now < s ? "before" : now >= e ? "after" : "during";
    const daysTotal = dayDiff(s, e);
    const dayIndex = dayDiff(s, now); // 0 = день ухода
    const daysPassed = Math.min(Math.max(dayIndex, 0), daysTotal);
    const daysLeft = Math.max(dayDiff(now, e), 0);
    return { s, e, total, elapsed, pct: total > 0 ? (elapsed / total) * 100 : 0, phase, daysTotal, dayIndex, daysPassed, daysLeft, now };
  }

  function weekendsLeft(now, e) {
    let n = 0;
    for (let d = addDays(now, 1); d < e; d = addDays(d, 1)) { const w = d.getDay(); if (w === 0 || w === 6) n++; }
    return n;
  }

  function achievements(c) {
    const { s, e, total } = c;
    const atDays = (n) => addDays(s, n);
    const atPct = (p) => new Date(s.getTime() + total * p);
    const beforeEnd = (n) => addDays(e, -n);
    const list = [
      { k: "start", e: "🎒", t: "Проводы", date: s },
      { k: "w1", e: "🥾", t: "Первая неделя", date: atDays(7) },
      { k: "m1", e: "🗓️", t: "Первый месяц", date: addMonths(s, 1) },
      { k: "d100", e: "💯", t: "100 дней службы", date: atDays(100) },
      { k: "q1", e: "🍰", t: "Четверть пути", date: atPct(0.25) },
      { k: "half", e: "⚖️", t: "Экватор", date: atPct(0.5) },
      { k: "q3", e: "🔥", t: "Три четверти", date: atPct(0.75) },
      { k: "l100", e: "⏳", t: "100 дней до дома", date: beforeEnd(100) },
      { k: "l30", e: "🌙", t: "Последний месяц", date: beforeEnd(30) },
      { k: "l7", e: "📦", t: "Последняя неделя", date: beforeEnd(7) },
      { k: "l1", e: "🚂", t: "Завтра домой", date: beforeEnd(1) },
      { k: "end", e: "🎖️", t: "ДЕМБЕЛЬ!", date: e },
    ].filter((a) => a.date >= s && a.date <= e);
    list.sort((a, b) => a.date - b.date);
    list.forEach((a) => (a.done = c.now >= a.date));
    return list;
  }

  const QUOTES = [
    "Каждый прожитый день — это на один день ближе к встрече. Сегодняшний тоже засчитан ✅",
    "{name} сейчас, скорее всего, думает о доме. А дом — это вы 🏡",
    "Ждать — это тоже служба. И вы несёте её достойно 🫡",
    "Пиши письма почаще: в армии они на вес золота ✉️",
    "Солдат спит — служба идёт. А у нас время идёт 😴",
    "Отличный день, чтобы отправить ему фото, где ты улыбаешься 📸",
    "Расстояние — просто проверка того, как далеко может зайти любовь.",
    "Однажды ты откроешь это приложение, а тут будет 100%. Этот день точно наступит 🎉",
    "{name} становится сильнее с каждым днём. И ты тоже 💪",
    "Обнимашки копятся. При встрече выдадим все сразу 🤗",
    "Не считай дни — пусть их считает приложение. А ты живи и радуйся 💛",
    "Вспомни ваше самое смешное совместное воспоминание. Улыбнулась? Вот и отлично 😄",
    "Дембель неизбежен, как утро после ночи 🌅",
    "Начинай список мест, куда вы пойдёте в первую неделю после возвращения 📝",
    "Тяжело в учении — легко в обнимашках.",
    "Где-то там {name} драит пол и мечтает о маминых пирожках 🥟",
    "Ещё немного — и самое долгое ожидание станет самой красивой историей.",
    "Даже у самого длинного марш-броска есть финиш 🏁",
    "Сильные люди ждут. Самые сильные — ждут с улыбкой 😊",
    "Запиши голосовое: родной голос лечит лучше всего 🎙️",
    "{name}, держись! Тебя очень ждут дома ❤️",
    "Каша, строевая, отбой… А дома — шаурма, кровать и любимые люди 🌯",
    "Любовь, которая выдержала армию, выдержит всё 💍",
    "Каждая секунда на этом таймере уже позади. Красиво, правда?",
    "Время — лучший союзник тех, кто ждёт: оно идёт только вперёд ⏩",
    "Напомни ему сегодня, что он самый лучший 🏆",
    "Портянки уйдут в прошлое, а впереди — только хорошее 😎",
    "Скоро фото на аватарке сменится на фото с вокзала 🚉",
    "Пока {name} учится стрелять, ты учишься ждать. Оба справляетесь на отлично 🎯",
    "Посылка с конфетами — лучший способ сказать «я скучаю» 📦",
  ];
  const quoteFor = (p, c, idx) => {
    if (c.phase === "after") return `${p.name} дома! Ожидание закончилось — теперь только обниматься 🎉`;
    const q = QUOTES[((idx % QUOTES.length) + QUOTES.length) % QUOTES.length];
    return q.replace(/\{name\}/g, p.name);
  };

  // ============ ЭФФЕКТЫ ============
  const fx = $("fx"), ctx = fx.getContext("2d");
  let parts = [], fxRunning = false;
  function fxResize() {
    const dpr = window.devicePixelRatio || 1;
    fx.width = innerWidth * dpr; fx.height = innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  addEventListener("resize", fxResize); fxResize();
  function fxLoop() {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    parts = parts.filter((p) => p.life > 0);
    for (const p of parts) {
      p.vy += p.g; p.vx *= 0.99; p.x += p.vx + Math.sin(p.life / 10 + p.sway) * p.swayAmp; p.y += p.vy;
      p.rot += p.vr; p.life--;
      ctx.save();
      ctx.globalAlpha = Math.min(1, p.life / 30);
      ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      if (p.emoji) { ctx.font = `${p.size}px serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(p.emoji, 0, 0); }
      else { ctx.fillStyle = p.color; ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2); }
      ctx.restore();
    }
    if (parts.length) requestAnimationFrame(fxLoop); else { fxRunning = false; ctx.clearRect(0, 0, innerWidth, innerHeight); }
  }
  const fxStart = () => { if (!fxRunning) { fxRunning = true; requestAnimationFrame(fxLoop); } };
  const rnd = (a, b) => a + Math.random() * (b - a);
  function hearts(x, y, n = 16) {
    const em = ["❤️", "💖", "💗", "💕", "😘", "🫶"];
    for (let i = 0; i < n; i++)
      parts.push({ x, y, vx: rnd(-4, 4), vy: rnd(-10, -4), g: 0.28, rot: rnd(-0.4, 0.4), vr: rnd(-0.05, 0.05), life: rnd(60, 90), size: rnd(18, 32), emoji: em[(Math.random() * em.length) | 0], sway: rnd(0, 6), swayAmp: 0.4 });
    fxStart();
  }
  function confetti(n = 160) {
    const css = getComputedStyle(document.body);
    const colors = [css.getPropertyValue("--a").trim(), css.getPropertyValue("--b").trim(), "#ffffff", "#ffd166", "#ff6b9a", "#6be3ff"];
    for (let i = 0; i < n; i++)
      parts.push({ x: rnd(0, innerWidth), y: rnd(-innerHeight * 0.6, -10), vx: rnd(-1, 1), vy: rnd(2, 5), g: 0.04, rot: rnd(0, 6), vr: rnd(-0.2, 0.2), life: rnd(180, 260), size: rnd(8, 14), color: colors[(Math.random() * colors.length) | 0], sway: rnd(0, 6), swayAmp: 1.2 });
    for (let i = 0; i < 14; i++)
      parts.push({ x: rnd(0, innerWidth), y: rnd(-innerHeight * 0.5, -10), vx: 0, vy: rnd(2, 4), g: 0.03, rot: 0, vr: rnd(-0.03, 0.03), life: 240, size: rnd(22, 32), emoji: ["🎉", "🎖️", "⭐", "❤️"][i % 4], sway: rnd(0, 6), swayAmp: 1 });
    fxStart();
  }

  // ============ ШТОРКА ============
  function openSheet(html, bind) {
    $("sheet-body").innerHTML = html;
    $("sheet").hidden = false;
    bind && bind($("sheet-body"));
  }
  const closeSheet = () => ($("sheet").hidden = true);
  $("sheet").addEventListener("click", (e) => { if (e.target.id === "sheet") closeSheet(); });

  // ============ ТЕМА ============
  function applyTheme(theme) {
    document.body.dataset.theme = theme || "khaki";
    const bg = getComputedStyle(document.body).getPropertyValue("--bg").trim();
    try {
      if (tg && tg.isVersionAtLeast("6.1")) { tg.setHeaderColor(bg); tg.setBackgroundColor(bg); }
      if (tg && tg.isVersionAtLeast("7.10")) tg.setBottomBarColor(bg);
    } catch (_) {}
  }

  // ============ ЭКРАН НАСТРОЙКИ ============
  let editingId = null; // null = новый профиль
  let pendingPhoto; // undefined = не трогали, null = удалить, string = новое
  let setupTheme = "khaki";

  function showSetup(mode) {
    const p = mode === "edit" ? currentProfile() : null;
    editingId = p ? p.id : null;
    pendingPhoto = undefined;
    $("setup-title").textContent = p ? "Настройки" : state.profiles.length ? "Кого ещё ждём?" : "Кого ждём?";
    $("setup-sub").textContent = p ? "Поменяй что нужно — всё сохранится в облаке Telegram" : "Заполни пару полей — и у тебя будет свой дембельский счётчик";
    $("f-name").value = p ? p.name : "";
    const today = toISO(new Date());
    $("f-start").value = p ? p.start : today;
    $("f-end").value = p ? p.end : toISO(addMonths(new Date(), 12));
    setupTheme = p ? p.theme || "khaki" : state.profiles.length ? currentProfile().theme || "khaki" : "khaki";
    markTheme();
    applyTheme(setupTheme);
    syncTermChip();
    setPhotoPreview(p ? photos[p.id] : null);
    $("form-error").hidden = true;
    $("cancel-btn").hidden = !state.profiles.length;
    $("delete-btn").hidden = !p;
    $("save-btn").textContent = p ? "Сохранить ✅" : "Поехали 🚀";
    $("screen-main").hidden = true;
    $("screen-setup").hidden = false;
    scrollTo(0, 0);
    if (tg && tg.BackButton) state.profiles.length ? tg.BackButton.show() : tg.BackButton.hide();
  }

  function markTheme() {
    document.querySelectorAll("#theme-chips .chip").forEach((c) => c.classList.toggle("active", c.dataset.theme === setupTheme));
  }
  function syncTermChip() {
    const s = $("f-start").value, e = $("f-end").value;
    let match = "0";
    if (s && e) for (const m of ["12", "6", "24"]) if (toISO(addMonths(parseDate(s), +m)) === e) match = m;
    document.querySelectorAll("#term-chips .chip").forEach((c) => c.classList.toggle("active", c.dataset.months === match));
  }
  function setPhotoPreview(data) {
    const el = $("photo-preview");
    el.style.backgroundImage = data ? `url(${data})` : "";
    el.classList.toggle("has", !!data);
    $("photo-clear").hidden = !data;
  }

  $("term-chips").addEventListener("click", (e) => {
    const b = e.target.closest(".chip"); if (!b) return;
    haptic("select");
    const m = +b.dataset.months;
    document.querySelectorAll("#term-chips .chip").forEach((c) => c.classList.toggle("active", c === b));
    if (m && $("f-start").value) $("f-end").value = toISO(addMonths(parseDate($("f-start").value), m));
    else if (!m) $("f-end").focus();
  });
  $("f-start").addEventListener("change", () => {
    const active = document.querySelector("#term-chips .chip.active");
    const m = active ? +active.dataset.months : 0;
    if (m && $("f-start").value) $("f-end").value = toISO(addMonths(parseDate($("f-start").value), m));
    syncTermChip();
  });
  $("f-end").addEventListener("change", syncTermChip);
  $("theme-chips").addEventListener("click", (e) => {
    const b = e.target.closest(".chip"); if (!b) return;
    haptic("select");
    setupTheme = b.dataset.theme; markTheme(); applyTheme(setupTheme);
  });

  $("f-photo").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      pendingPhoto = await compressImage(file, 320);
      setPhotoPreview(pendingPhoto);
      haptic("light");
    } catch (_) { toast("Не получилось открыть фото 😕"); }
    e.target.value = "";
  });
  $("photo-clear").addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); pendingPhoto = null; setPhotoPreview(null); });

  function compressImage(file, size) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const s = Math.min(img.width, img.height);
        const c = document.createElement("canvas"); c.width = c.height = size;
        c.getContext("2d").drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
        URL.revokeObjectURL(url);
        res(c.toDataURL("image/jpeg", 0.78));
      };
      img.onerror = () => { URL.revokeObjectURL(url); rej(); };
      img.src = url;
    });
  }

  $("setup-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("f-name").value.trim();
    const start = $("f-start").value, end = $("f-end").value;
    const err = (t) => { $("form-error").textContent = t; $("form-error").hidden = false; haptic("error"); };
    if (!name) return err("Напиши имя 🙂");
    if (!start || !end) return err("Укажи обе даты");
    if (parseDate(end) <= parseDate(start)) return err("Дата возвращения должна быть позже даты ухода");
    if (dayDiff(parseDate(start), parseDate(end)) > 366 * 5) return err("Больше 5 лет? Давай проверим даты 🤔");

    let p;
    if (editingId) {
      p = state.profiles.find((x) => x.id === editingId);
      if (p.start !== start || p.end !== end) ls.del("seen_" + p.id);
      Object.assign(p, { name, start, end, theme: setupTheme });
    } else {
      p = { id: uid(), name, start, end, theme: setupTheme };
      state.profiles.push(p);
    }
    state.current = p.id;
    if (pendingPhoto) await savePhoto(p.id, pendingPhoto);
    else if (pendingPhoto === null) await deletePhoto(p.id);
    p.hasPhoto = !!photos[p.id];
    save();
    haptic("success");
    showMain();
    if (!editingId) setTimeout(() => confetti(90), 300);
  });
  $("cancel-btn").addEventListener("click", () => showMain());
  $("delete-btn").addEventListener("click", () => {
    const p = currentProfile(); if (!p) return;
    openSheet(
      `<h2>Удалить отсчёт «${esc(p.name)}»?</h2><p class="muted">Это нельзя отменить.</p>
       <button class="btn" style="color:#ff7b7b" data-act="yes">Удалить</button>
       <button class="btn ghost" data-act="no">Не надо</button>`,
      (b) => b.addEventListener("click", async (ev) => {
        const act = ev.target.closest("[data-act]")?.dataset.act;
        if (act === "no") return closeSheet();
        if (act !== "yes") return;
        state.profiles = state.profiles.filter((x) => x.id !== p.id);
        state.current = state.profiles[0] ? state.profiles[0].id : null;
        ls.del("seen_" + p.id);
        await deletePhoto(p.id);
        save(); closeSheet(); haptic("warning");
        state.profiles.length ? showMain() : showSetup("new");
      })
    );
  });

  // ============ ГЛАВНЫЙ ЭКРАН ============
  let quoteIdx = 0;
  let lastDayKey = "";
  const RING_C = 2 * Math.PI * 96;

  async function showMain() {
    const p = currentProfile();
    if (!p) return showSetup("new");
    $("screen-setup").hidden = true;
    $("screen-main").hidden = false;
    if (tg && tg.BackButton) tg.BackButton.hide();
    applyTheme(p.theme);
    renderAll(true);
    const ph = await loadPhoto(p.id);
    if (currentProfile() === p) renderAvatar(p, ph);
  }

  function renderAvatar(p, ph) {
    const img = $("avatar-img");
    if (ph) { img.src = ph; img.hidden = false; $("avatar-emoji").hidden = true; }
    else { img.hidden = true; $("avatar-emoji").hidden = false; }
  }

  function renderAll(animateRing) {
    const p = currentProfile(); if (!p) return;
    const c = compute(p);
    lastDayKey = toISO(c.now);
    document.body.classList.toggle("finished", c.phase === "after");

    // профили
    const prof = $("profiles");
    prof.innerHTML = state.profiles.length > 1
      ? state.profiles.map((x) => `<button class="chip ${x.id === p.id ? "active" : ""}" data-id="${x.id}">${esc(x.name)}</button>`).join("")
      : "";

    // герой
    renderAvatar(p, photos[p.id]);
    $("hero-name").textContent = p.name;
    $("hero-sub").textContent =
      c.phase === "before" ? `уходит ${fmtDate(c.s)}` :
      c.phase === "after" ? `вернулся ${fmtDate(c.e)} 🎉` :
      `служит с ${fmtDate(c.s)} · ${c.daysPassed + 1}-й день`;

    // кольцо
    if (animateRing) {
      $("ring-bar").style.strokeDashoffset = RING_C; $("ring-dot").style.transform = "rotate(0deg)";
      void $("ring-bar").getBoundingClientRect();
    }
    $("ring-bar").style.strokeDasharray = RING_C;
    tick(true);

    // цитата
    quoteIdx = c.dayIndex;
    $("quote-text").textContent = quoteFor(p, c, quoteIdx);
    $("quote-next").hidden = c.phase === "after";

    renderStats(p, c);
    renderTrack(c);
    renderAchievements(p, c);
    renderCalendar(c);

    $("notify-btn").hidden = c.phase === "after";
  }

  function tick(force) {
    const p = currentProfile(); if (!p || $("screen-main").hidden) return;
    const c = compute(p);
    if (!force && toISO(c.now) !== lastDayKey) return renderAll(false);

    // кольцо и проценты
    const frac = c.pct / 100;
    $("ring-bar").style.strokeDashoffset = RING_C * (1 - frac);
    $("ring-dot").style.transform = `rotate(${frac * 360}deg)`;
    const pctStr = c.pct.toFixed(5).split(".");
    $("pct-int").textContent = pctStr[0];
    $("pct-frac").textContent = c.phase === "during" ? "," + pctStr[1] : "";
    $("pct-label").textContent = c.phase === "before" ? "ещё не начали" : c.phase === "after" ? "ДЕМБЕЛЬ!" : "уже позади";

    // таймер
    let ms, title;
    if (c.phase === "before") { ms = c.s - c.now; title = "До проводов"; }
    else if (c.phase === "during") { ms = c.e - c.now; title = "До возвращения"; }
    else { ms = c.now - c.e; title = "Уже дома"; }
    const d = Math.floor(ms / DAY), h = Math.floor(ms / 3600000) % 24, m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
    $("cd-title").textContent = title;
    $("cd-d").textContent = d;
    $("cd-d-l").textContent = plural(d, DAYS_F);
    $("cd-h").textContent = pad(h);
    $("cd-m").textContent = pad(m);
    $("cd-s").textContent = pad(s);
    $("cd-h-l").textContent = plural(h, ["час", "часа", "часов"]);
    $("cd-m-l").textContent = plural(m, ["минута", "минуты", "минут"]);
    $("cd-s-l").textContent = plural(s, ["секунда", "секунды", "секунд"]);
    $("cd-date").textContent =
      c.phase === "after" ? `Вернулся ${fmtDate(c.e)}` : `🏠 ${fmtDate(c.e)}, ${weekday(c.e)}`;

    // живой счётчик сердца
    const hb = $("st-heart");
    if (hb) hb.textContent = fmtNum(Math.max(c.e - c.now, 0) / 1000 * 1.25);
  }

  function renderStats(p, c) {
    const left = Math.max(c.e - c.now, 0);
    let items;
    if (c.phase === "after") {
      items = [
        ["🎖️", c.daysTotal, `${plural(c.daysTotal, DAYS_F)} отслужил`],
        ["🏡", dayDiff(c.e, c.now), `${plural(dayDiff(c.e, c.now), DAYS_F)} уже дома`],
        ["🍲", fmtNum(c.daysTotal * 3), "раз поел в столовой"],
        ["✉️", "∞", "любви, которая всё выдержала"],
      ];
    } else {
      const wk = weekendsLeft(c.now, c.e);
      items = [
        ["✅", `${c.daysPassed}<small class="muted" style="font-size:13px"> / ${c.daysTotal}</small>`, "дней уже позади"],
        ["🗓️", (left / (30.44 * DAY)).toFixed(1).replace(".", ","), "месяцев осталось"],
        ["📆", (left / (7 * DAY)).toFixed(1).replace(".", ","), "недель осталось"],
        ["🛋️", wk, `${plural(wk, ["выходной", "выходных", "выходных"])} до встречи`],
        ["🍲", fmtNum(c.daysLeft * 3), "раз ещё поест в столовке"],
        ["🌅", c.daysLeft, `${plural(c.daysLeft, ["рассвет", "рассвета", "рассветов"])} до дома`],
      ];
    }
    let html = items.map(([i, v, l]) => `<div class="stat"><div class="ico">${i}</div><b>${v}</b><span>${l}</span></div>`).join("");
    if (c.phase !== "after")
      html += `<div class="stat" style="grid-column:1/-1"><div class="ico">💓</div><b id="st-heart">0</b><span>столько раз твоё сердце ударится до встречи</span></div>`;
    $("stats").innerHTML = html;
  }

  function renderTrack(c) {
    const pct = Math.min(Math.max(c.pct, 0), 100);
    $("track-fill").style.width = pct + "%";
    $("track-soldier").style.left = `calc(${pct}% * 0.92)`;
    $("track-soldier").textContent = c.phase === "after" ? "🥳" : "🚶‍♂️";
    $("track").querySelectorAll(".mark").forEach((m) => m.remove());
    for (const q of [25, 50, 75]) {
      const m = document.createElement("div"); m.className = "mark"; m.style.left = q + "%"; $("track").appendChild(m);
    }
    $("path-caption").textContent =
      c.phase === "after" ? "дошёл! 🎉" : c.phase === "before" ? "скоро в путь" : `${c.daysLeft} ${plural(c.daysLeft, DAYS_F)} пути`;
  }

  function renderAchievements(p, c) {
    const list = achievements(c);
    const nextI = list.findIndex((a) => !a.done);
    $("ach-count").textContent = `${list.filter((a) => a.done).length} из ${list.length}`;
    $("achievements").innerHTML = list.map((a, i) => {
      const when = a.done ? fmtDate(a.date, false) : (() => { const n = dayDiff(c.now, a.date); return n <= 0 ? "сегодня" : `через ${n} ${plural(n, DAYS_F)}`; })();
      return `<div class="ach ${a.done ? "done" : ""} ${i === nextI ? "next" : ""}" data-k="${a.k}" style="animation-delay:${i * 40}ms">
        <div class="e">${a.e}</div><b>${a.t}</b><span>${when}</span></div>`;
    }).join("");

    // новое достижение с прошлого визита → праздник
    const doneKeys = list.filter((a) => a.done).map((a) => a.k);
    const seenRaw = ls.get("seen_" + p.id);
    const seen = seenRaw ? JSON.parse(seenRaw) : null;
    ls.set("seen_" + p.id, JSON.stringify(doneKeys));
    if (c.phase === "after" && (!seen || !seen.includes("end") || !sessionCelebrated)) {
      sessionCelebrated = true;
      setTimeout(() => { confetti(220); haptic("success"); }, 500);
    } else if (seen) {
      const fresh = list.filter((a) => a.done && !seen.includes(a.k));
      if (fresh.length) {
        const a = fresh[fresh.length - 1];
        setTimeout(() => {
          confetti(160); haptic("success");
          openSheet(`<div style="text-align:center"><div style="font-size:64px">${a.e}</div><h2>Новое достижение!</h2>
            <p><b>${a.t}</b></p><p class="muted">${esc(p.name)} стал ещё на шаг ближе к дому. Так держать!</p>
            <button class="btn primary" data-close>Ура! 🎉</button></div>`,
            (b) => b.querySelector("[data-close]").addEventListener("click", closeSheet));
        }, 600);
      }
    }
  }
  let sessionCelebrated = false;

  function renderCalendar(c) {
    const { s, e } = c;
    const today = midnight(c.now);
    const months = [];
    for (let m = new Date(s.getFullYear(), s.getMonth(), 1); m <= e; m = new Date(m.getFullYear(), m.getMonth() + 1, 1)) months.push(m);
    $("calendar").innerHTML = months.map((m) => {
      const first = (m.getDay() + 6) % 7; // понедельник = 0
      const dim = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
      let cells = "", passed = 0, inRange = 0;
      for (let i = 0; i < first; i++) cells += `<div class="d out"></div>`;
      for (let day = 1; day <= dim; day++) {
        const d = new Date(m.getFullYear(), m.getMonth(), day);
        const iso = toISO(d);
        if (d < s || d > e) { cells += `<div class="d out" style="opacity:.25">${day}</div>`; continue; }
        inRange++;
        let cls = "d";
        if (+d === +e) cls += " end";
        else if (+d === +today) cls += " today";
        else if (d < today) { cls += " past"; passed++; }
        cells += `<div class="${cls}" data-iso="${iso}">${+d === +e ? "❤" : day}</div>`;
      }
      const label = m.toLocaleDateString("ru-RU", { month: "long" }) + " ’" + String(m.getFullYear()).slice(2);
      return `<div class="month"><h3><span>${label}</span><span>${passed}/${inRange}</span></h3><div class="month-grid">${cells}</div></div>`;
    }).join("");
  }

  $("calendar").addEventListener("click", (ev) => {
    const el = ev.target.closest("[data-iso]"); if (!el) return;
    const p = currentProfile(), c = compute(p);
    const d = parseDate(el.dataset.iso);
    const idx = dayDiff(c.s, d);
    const pct = ((d - c.s) / c.total * 100).toFixed(1).replace(".", ",");
    const rel = dayDiff(c.now, d);
    const relTxt = rel === 0 ? "сегодня" : rel > 0 ? `через ${rel} ${plural(rel, DAYS_F)}` : `${-rel} ${plural(rel, DAYS_F)} назад`;
    haptic("select");
    if (+d === +c.e) toast(`❤️ ${fmtDate(d)} — ДЕМБЕЛЬ! (${relTxt})`);
    else toast(`${fmtDate(d, false)}, ${weekday(d)} — ${idx + 1}-й день, ${pct}% · ${relTxt}`, 3200);
  });

  $("profiles").addEventListener("click", (e) => {
    const b = e.target.closest("[data-id]"); if (!b) return;
    haptic("select");
    state.current = b.dataset.id; save(); showMain();
  });

  $("avatar").addEventListener("click", () => {
    const r = $("avatar").getBoundingClientRect();
    hearts(r.left + r.width / 2, r.top + r.height / 2, 18);
    haptic("medium");
    const a = $("avatar"); a.classList.remove("beat"); void a.offsetWidth; a.classList.add("beat");
  });

  $("quote-next").addEventListener("click", () => {
    const p = currentProfile(), c = compute(p);
    quoteIdx += 1 + Math.floor(Math.random() * (QUOTES.length - 1));
    const el = $("quote-text");
    el.textContent = quoteFor(p, c, quoteIdx);
    el.classList.remove("swap"); void el.offsetWidth; el.classList.add("swap");
    haptic("light");
  });

  $("edit-btn").addEventListener("click", () => { haptic("light"); showSetup("edit"); });
  $("add-btn").addEventListener("click", () => { haptic("light"); showSetup("new"); });

  // ============ ПОДЕЛИТЬСЯ ============
  function shareText(p, c) {
    if (c.phase === "after") return `🎉 ${p.name} вернулся из армии!\n🎖️ Отслужил ${c.daysTotal} ${plural(c.daysTotal, DAYS_F)}`;
    if (c.phase === "before") return `🪖 ${p.name} уходит в армию ${fmtDate(c.s)}\n🏠 Вернётся ${fmtDate(c.e)}`;
    return `🪖 ${p.name} в армии\n✅ Прошло: ${c.pct.toFixed(1).replace(".", ",")}% (${c.daysPassed} из ${c.daysTotal} ${plural(c.daysTotal, DAYS_F)})\n⏳ Осталось: ${c.daysLeft} ${plural(c.daysLeft, DAYS_F)}\n🏠 Вернётся: ${fmtDate(c.e)}`;
  }
  const sharePayload = (p) => b64urlEncode(JSON.stringify({ n: p.name, s: p.start, e: p.end, t: p.theme }));
  const appLink = (p) => (botConfigured ? `https://t.me/${CFG.BOT_USERNAME}/${CFG.APP_SHORT_NAME}?startapp=${sharePayload(p)}` : "");

  $("share-btn").addEventListener("click", () => {
    haptic("light");
    const p = currentProfile(), c = compute(p);
    const link = appLink(p);
    const text = shareText(p, c) + (link ? "\n\nСледи за отсчётом вместе с нами 👇" : "");
    openSheet(
      `<h2>Поделиться</h2><p class="muted">Друзья и родные откроют такой же счётчик у себя</p>
       <div class="share-preview">${esc(text)}${link ? `\n<span style="color:var(--a)">${esc(link.slice(0, 48))}…</span>` : ""}</div>
       <button class="btn primary" data-act="tg">✈️ Отправить в Telegram</button>
       <button class="btn" data-act="copy">📋 Скопировать</button>`,
      (b) => b.addEventListener("click", async (ev) => {
        const act = ev.target.closest("[data-act]")?.dataset.act;
        const full = link ? `${text}\n${link}` : text;
        if (act === "tg") {
          const url = `https://t.me/share/url?url=${encodeURIComponent(link || " ")}&text=${encodeURIComponent(text)}`;
          if (tg && tg.openTelegramLink) tg.openTelegramLink(url);
          else if (navigator.share) navigator.share({ text: full }).catch(() => {});
          else window.open(url, "_blank");
          closeSheet();
        } else if (act === "copy") {
          try { await navigator.clipboard.writeText(full); toast("Скопировано 👌"); }
          catch (_) { toast("Не удалось скопировать"); }
          haptic("success"); closeSheet();
        }
      })
    );
  });

  // ============ УВЕДОМЛЕНИЯ ЧЕРЕЗ БОТА ============
  function botStartPayload(p) {
    // формат: YYYYMMDDYYYYMMDD + base64url(имя), всего ≤ 64 символов
    const base = p.start.replace(/-/g, "") + p.end.replace(/-/g, "");
    let name = "";
    for (const ch of p.name) {
      if (b64urlEncode(name + ch).length > 64 - base.length) break;
      name += ch;
    }
    return base + b64urlEncode(name);
  }
  $("notify-btn").addEventListener("click", () => {
    haptic("light");
    const p = currentProfile();
    if (!botConfigured) return toast("Сначала впиши имя бота в config.js 🙂");
    openSheet(
      `<h2>🔔 Каждый день — новости</h2>
       <p class="muted">Бот будет каждое утро присылать, сколько осталось до возвращения ${esc(p.name)}, и поздравлять с достижениями.</p>
       <button class="btn primary" data-act="go">Включить в боте</button>
       <button class="btn ghost" data-act="no">Потом</button>`,
      (b) => b.addEventListener("click", (ev) => {
        const act = ev.target.closest("[data-act]")?.dataset.act;
        if (act === "go") {
          const url = `https://t.me/${CFG.BOT_USERNAME}?start=${botStartPayload(p)}`;
          if (tg && tg.openTelegramLink) { tg.openTelegramLink(url); try { tg.close(); } catch (_) {} }
          else window.open(url, "_blank");
        }
        closeSheet();
      })
    );
  });

  // ============ ВХОД ПО ССЫЛКЕ ОТ ДРУГА ============
  function readStartParam() {
    let sp = tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param;
    if (!sp) sp = new URLSearchParams(location.search).get("tgWebAppStartParam") || new URLSearchParams(location.search).get("startapp");
    if (!sp) return null;
    try {
      const o = JSON.parse(b64urlDecode(sp));
      if (!o.n || !/^\d{4}-\d{2}-\d{2}$/.test(o.s) || !/^\d{4}-\d{2}-\d{2}$/.test(o.e)) return null;
      return { name: String(o.n).slice(0, 24), start: o.s, end: o.e, theme: ["khaki", "love", "night", "sunset"].includes(o.t) ? o.t : "khaki" };
    } catch (_) { return null; }
  }
  let sharedHandled = false;
  function handleShared(shared) {
    if (!shared || sharedHandled) return;
    sharedHandled = true;
    const exists = state.profiles.find((p) => p.name === shared.name && p.start === shared.start && p.end === shared.end);
    if (exists) { state.current = exists.id; return; }
    const add = () => { const p = { id: uid(), ...shared }; state.profiles.push(p); state.current = p.id; save(); };
    if (!state.profiles.length) { add(); return; }
    setTimeout(() => openSheet(
      `<h2>Тебе прислали отсчёт 🪖</h2><p><b>${esc(shared.name)}</b>: ${fmtDate(parseDate(shared.start))} → ${fmtDate(parseDate(shared.end))}</p>
       <button class="btn primary" data-act="add">Добавить себе</button><button class="btn ghost" data-act="no">Не надо</button>`,
      (b) => b.addEventListener("click", (ev) => {
        const act = ev.target.closest("[data-act]")?.dataset.act;
        if (act === "add") { add(); haptic("success"); showMain(); }
        if (act) closeSheet();
      })
    ), 400);
  }

  // ============ СТАРТ ============
  async function init() {
    if (tg) {
      try {
        tg.ready(); tg.expand();
        if (tg.isVersionAtLeast("7.7")) tg.disableVerticalSwipes();
        tg.BackButton.onClick(() => { if (!$("sheet").hidden) return closeSheet(); if (state.profiles.length) showMain(); });
      } catch (_) {}
    }
    loadLocal();
    const shared = readStartParam();
    if (state.profiles.length || !cloudOK) {
      handleShared(shared);
      state.profiles.length ? showMain() : showSetup("new");
    }
    // подтягиваем облако (другие устройства)
    const updated = await loadCloud();
    if (updated || (!state.profiles.length && cloudOK)) {
      handleShared(shared);
      state.profiles.length ? showMain() : showSetup("new");
    } else if (!state.profiles.length && $("screen-setup").hidden) showSetup("new");
    setInterval(() => tick(false), 1000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden && !$("screen-main").hidden) renderAll(false); });
  }
  init();
})();
