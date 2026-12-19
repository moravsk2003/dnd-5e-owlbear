import OBR from "./obr-sdk.js";
import { rollFormula } from "./dice.js";
import { store, uid } from "./store.js";
import { ICON_EYE, ICON_TRASH, ICON_DICE, ICON_COPY } from "./icons.js";

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const RULES_SECTIONS = [
  {
    id: "conditions",
    title: "Стани (14 стандартних)",
    items: [
      { name: "Без свідомості", desc: "Недієздатний, не може рухатись/говорити, падає ниць. Авто-провал СИЛ/СПР. Атаки мають перевагу; удари з 5 фт — автоматичний крит." },
      { name: "Глухий", desc: "Нічого не чує, автоматично провалює перевірки на слух." },
      { name: "Захоплений (Grappled)", desc: "Швидкість стає 0. Закінчується, якщо нападник недієздатний або відсунутий." },
      { name: "Збитий з ніг (Prone)", desc: "Може лише повзти (подвійна ціна руху) або встати за ½ швидкості. Має перешкоду на атаки. Атаки з 5 фт по ньому з перевагою, здалеку — з перешкодою." },
      { name: "Зляканий (Frightened)", desc: "Перешкода на перевірки характеристик та атаки, поки бачить джерело страху. Не може наближатись до нього." },
      { name: "Невидимий", desc: "Неможливо побачити без спец. чуттів. Атаки невидимого з перевагою, по ньому — з перешкодою." },
      { name: "Недієздатний (Incapacitated)", desc: "Не може виконувати дії та реакції." },
      { name: "Окам'янілий", desc: "Недієздатний, вага ×10, не старіє. Авто-провал СИЛ/СПР, атаки з перевагою, опір усій шкоді, імунітет до отрути/хвороб." },
      { name: "Отруєний", desc: "Перешкода на всі кидки атаки та перевірки характеристик." },
      { name: "Очарований (Charmed)", desc: "Не може атакувати чарівника чи обирати його ціллю шкідливих здібностей. Чарівник має перевагу на соц. перевірки." },
      { name: "Паралізований", desc: "Недієздатний, не може рухатись/говорити. Авто-провал СИЛ/СПР, атаки з перевагою, удари з 5 фт — крит." },
      { name: "Приголомшений (Stunned)", desc: "Недієздатний, не може рухатись, ледь говорить. Авто-провал СИЛ/СПР, атаки по ньому з перевагою." },
      { name: "Скований (Restrained)", desc: "Швидкість 0. Атаки по ньому з перевагою, його атаки та спасброски СПР — з перешкодою." },
      { name: "Сліпий", desc: "Не бачить, авто-провал перевірок на зір. Його атаки з перешкодою, атаки по ньому — з перевагою." },
    ],
  },
  {
    id: "actions",
    title: "Дії в бою",
    items: [
      { name: "Атака", desc: "Рукопашний або далекобійний удар (або Захват / Штовхання замість однієї атаки)." },
      { name: "Ривок (Dash)", desc: "Додає +100% базової швидкості руху на цей хід." },
      { name: "Відхід (Disengage)", desc: "Ваш рух не провокує атак можливості до кінця ходу." },
      { name: "Ухилення (Dodge)", desc: "До початку наступного ходу атаки по вас мають перешкоду, а спасброски СПР — перевагу." },
      { name: "Допомога (Help)", desc: "Даєте союзнику перевагу на наступну перевірку навички або першу атаку по цілі в 5 фт від вас." },
      { name: "Ховання (Hide)", desc: "Перевірка Спритності (Скритність) проти пасивного Сприйняття ворогів." },
      { name: "Підготовка (Ready)", desc: "Готуєте дію на тригер (використовує Дію зараз і Реакцію, коли тригер спрацює)." },
      { name: "Захват / Штовхання", desc: "Змагання вашої Атлетики проти Атлетики або Акробатики цілі. Успішне штовхання збиває з ніг або відкидає на 5 фт." },
    ],
  },
  {
    id: "cover",
    title: "Укриття, Світло та Виснаження",
    items: [
      { name: "Укриття 1/2 (+2)", desc: "+2 до КБ і спасбросків СПР (низька стіна, меблі, інша істота)." },
      { name: "Укриття 3/4 (+5)", desc: "+5 до КБ і спасбросків СПР (бійниця, товстий стовбур, решітка)." },
      { name: "Повне укриття", desc: "Не можна обрати ціллю безпосередньо атакою чи заклинанням." },
      { name: "Слабке світло / Темрява", desc: "Слабке світло = перешкода на Сприйняття (зір). Темрява = стан Сліпий (якщо немає темного зору)." },
      { name: "Виснаження (1–6)", desc: "1: перешкода на перевірки; 2: швидкість ÷2; 3: перешкода на атаки й спаси; 4: макс ХП ÷2; 5: швидкість 0; 6: смерть." },
      { name: "Відпочинок", desc: "Короткий (1 год): трата кісток хітів. Довгий (8 год): повні ХП, комірки заклинань, ½ кісток хітів, -1 рівень виснаження." },
    ],
  },
];

const NAME_POOLS = {
  humans: ["Богдан", "Ярослав", "Мілена", "Радомир", "Дарина", "Остромир", "Зоряна", "Вітовт", "Калина", "Любомир", "Іванна", "Гаррет", "Аларік", "Селіна"],
  elves: ["Аелара", "Таліон", "Еленділ", "Ліраель", "Сільван", "Фенріс", "Міріель", "Келеборн", "Аріадна", "Ерідан", "Веліана", "Лоран"],
  dwarves: ["Торін", "Брунор", "Хельга", "Дурґар", "Бофур", "Ґрімлі", "Сіґрід", "Балдр", "Дорін", "Караґ", "Морґін", "Фрея"],
  orcs: ["Ґром", "Урґак", "Шарка", "Зуґ-Зуґ", "Кроґ", "Морґа", "Сніґ", "Блізґ", "Драк", "Ґоббо", "Ріппер", "Скрітч"],
  taverns: ["Кам’яний Флірт", "П’яний Василиск", "Срібна Сова", "У Старого Бочки", "Притулок Мандрівника", "Золотий Гриф", "Тінь Дракона", "Кухоль і Меч"],
};

const LOOT_ITEMS = {
  low: [
    "Зілля лікування (2d4+2)",
    "Смолоскип вічного вогню",
    "Срібний перстень (15 зм)",
    "Флакон з кислотою",
    "Запечатаний лист із сургучем",
    "Набір злодійських відмичок",
    "Шовкова мотузка 50 фт",
    "Амулет удачі (+1 до 1 кидка)",
    "Бочонок алхімічного вогню (кидок 20 фт, 1d4/хід)",
    "Порохова хлопавка «Привіт із Чернигера» (2d6 вогнем, радіус 10 фт)",
    "Імперський знак пошани (20 зм, пропускає через варту)",
    "Підзорна труба з пошкодженою лінзою (25 зм)",
    "Позолочений кубок з фальшивим дном (18 зм)",
    "Флакон святої води (2d6 променистою по нежиті)",
    "Сумка димного порошку (хмара 15 фт на 1 раунд)",
    "Кістяна люлька дивного скелета (іноді сама димить)",
    "Чорнильниця з невидимим чорнилом (20 зм)",
    "Кишеньковий годинник із тріснутим склом (30 зм)",
    "Пляшка міцного чернигерського самогону (+1 до ряткидків від страху на 1 год)",
    "Пошкоджений ельфійський компас (іноді показує на найближчого ельфа)",
    "Зола фенікса у пробірці (25 зм, яскравий спалах на 1 раунд)",
    "Кайдани колектора з ключиком (СЛ 15 Сили, щоб розірвати)",
    "Запальничка-кресало гномів (запалює фітіль за бонусну дію)",
    "Бронзова маска імперського писаря (15 зм, +1 до Залякування)",
    "Жменька скляних кульок (розсипати на 10×10 фт, СЛ 10 СПР або падає ниць)",
    "Стара гральна колода з крапленими тузами (10 зм)",
    "Отруйна голка-булавка (1d4 колючої + 1d4 отрутою, 1 заряд)",
    "Квитанція на невідомий пакунок у таверні (15 зм або сюрприз)",
    "Пір’яний плащ-маскування (+1 до Скритності в сутінках)",
    "Кишеньковий ліхтарик із лінзою (конус світла 30 фт)",
    "Фляга протиотрути (перевага на ряткидки від отрути на 1 год)",
    "Мідний дзвіночок на нитці (сигнальна пастка для табору)",
    "Записка із шифром Чорного Крука (цінна для торговців інфою)",
    "Зламаний срібний годинник-компас (15 зм, приємно цокає)",
    "Гілочка сушеного чебрецю (відволікає вовків і собак)",
    "Пластина імперської сталі (матеріал для винахідника, 20 зм)",
    "Кремнієвий свисток-приманка (імітує крик крука або сови)",
    "Шкіряний гаманець із 3 щасливими мідяками (15 зм на удачу)",
  ],
  mid: ["Велике зілля лікування (4d4+4)", "Зброя +1 (руна на вибір)", "Сувій заклинання 3-го рівня", "Плащ захисту (+1 КБ і спаси)", "Самоцвіт рубін (150 зм)", "Сумка зберігання (Bag of Holding)", "Зілля невидимості"],
  high: ["Найвище зілля лікування (8d4+8)", "Обладунок +2", "Сувій заклинання 6-го рівня", "Діамант (500 зм)", "Кільце опору стихії", "Чоботи крилатого польоту", "Жезл вогняних куль"],
};

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function renderToolsTab(container, snap, uiState, callbacks) {
  const isGM = snap.role === "GM";
  const sub = uiState.toolsSubTab || "handouts";
  if (!isGM && (sub === "notes" || sub === "gen")) {
    uiState.toolsSubTab = "handouts";
  }
  const activeSub = uiState.toolsSubTab || "handouts";

  const subTabsHtml = `
    <div class="sub-tabs">
      <button class="sub-tab-btn ${activeSub === "handouts" ? "active" : ""}" data-sub="handouts">Хендаути</button>
      <button class="sub-tab-btn ${activeSub === "rules" ? "active" : ""}" data-sub="rules">Правила</button>
      ${isGM ? `<button class="sub-tab-btn ${activeSub === "notes" ? "active" : ""}" data-sub="notes">Нотатки</button>` : ""}
      ${isGM ? `<button class="sub-tab-btn ${activeSub === "gen" ? "active" : ""}" data-sub="gen">Генератор</button>` : ""}
    </div>
    <div id="tools-body" class="tools-body"></div>
  `;
  container.innerHTML = subTabsHtml;

  container.querySelectorAll("[data-sub]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.toolsSubTab = btn.dataset.sub;
      callbacks.rerender();
    });
  });

  const body = container.querySelector("#tools-body");
  if (activeSub === "handouts") {
    renderHandoutsSub(body, snap, uiState, callbacks);
  } else if (activeSub === "rules") {
    renderRulesSub(body, uiState);
  } else if (activeSub === "notes" && isGM) {
    renderNotesSub(body, snap);
  } else if (activeSub === "gen" && isGM) {
    renderGeneratorSub(body, snap, uiState, callbacks);
  }
}

function renderHandoutsSub(body, snap, uiState, callbacks) {
  const isGM = snap.role === "GM";
  const all = Object.values(snap.handouts || {}).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const visible = isGM ? all : all.filter((h) => h.shared);
  const editing = uiState.editingHandoutId ? snap.handouts?.[uiState.editingHandoutId] : null;

  if (isGM && editing) {
    body.innerHTML = `
      <div class="sheet-top">
        <button class="btn btn-sm" data-act="h-back">← Список</button>
        <div class="btn-row">
          <button class="btn btn-xs btn-gold" data-act="h-show">📢 Показати гравцям</button>
          <button class="btn btn-xs btn-danger" data-act="h-del">${ICON_TRASH}</button>
        </div>
      </div>
      <div class="card">
        <label class="field"><span>Заголовок записки / хендауту</span><input class="input" data-hk="title" value="${esc(editing.title)}" /></label>
        <label class="field" style="margin-top:6px"><span>URL картинки (необов'язково)</span><input class="input" data-hk="imageUrl" value="${esc(editing.imageUrl || "")}" placeholder="https://..." /></label>
        <label class="field" style="margin-top:6px"><span>Текст записки або опису</span><textarea class="textarea text-long" data-autogrow rows="6" data-hk="body" placeholder="Текст листа, загадки чи записки...">${esc(editing.body || "")}</textarea></label>
        <label class="toggle-inline" style="margin-top:6px">
          <input type="checkbox" data-hk-cb="shared" ${editing.shared ? "checked" : ""} />
          <span>Видимий гравцям у списку</span>
        </label>
      </div>
    `;

    const saveH = (patch) => store.upsertHandout({ id: editing.id, ...patch });

    body.querySelector('[data-act="h-back"]')?.addEventListener("click", () => {
      uiState.editingHandoutId = null;
      callbacks.rerender();
    });
    body.querySelector('[data-act="h-show"]')?.addEventListener("click", async () => {
      await store.broadcastHandout(editing.id);
    });
    body.querySelector('[data-act="h-del"]')?.addEventListener("click", async () => {
      if (!confirm(`Видалити хендаут «${editing.title}»?`)) return;
      await store.deleteHandout(editing.id);
      uiState.editingHandoutId = null;
      callbacks.rerender();
    });
    body.querySelectorAll("[data-hk]").forEach((el) => {
      el.addEventListener("change", () => saveH({ [el.dataset.hk]: el.value }));
    });
    body.querySelector('[data-hk-cb="shared"]')?.addEventListener("change", (e) => {
      saveH({ shared: e.target.checked });
    });
    return;
  }

  body.innerHTML = `
    <div class="section-bar">
      <span class="section-title">Хендаути та Записки (${visible.length})</span>
      ${isGM ? `<button class="btn btn-sm btn-primary" data-act="h-new">+ Створити</button>` : ""}
    </div>
    <div class="entity-list">
      ${
        visible.length === 0
          ? `<div class="empty-state">${
              isGM
                ? "Немає хендаутів. Створіть записку, лист або портрет і натисніть «Показати гравцям»."
                : "Майстер ще не відкрив жодної записки."
            }</div>`
          : visible
              .map(
                (h) => `
              <div class="handout-card" data-open-h="${esc(h.id)}">
                <div class="entity-card-main">
                  <div class="entity-name">
                    ${esc(h.title || "Без назви")}
                    ${isGM && h.shared ? `<span class="tag tag-gold">Видимий</span>` : ""}
                  </div>
                  <div class="entity-sub">${esc((h.body || "").slice(0, 75))}${(h.body || "").length > 75 ? "..." : ""}</div>
                </div>
                <div class="btn-row">
                  <button class="btn btn-xs" data-h-preview="${esc(h.id)}" title="Відкрити вікно">${ICON_EYE}</button>
                  ${isGM && h.shared ? `<button class="btn btn-xs" data-h-unshare="${esc(h.id)}" title="Приховати від гравців (звільнить місце в кімнаті)">🚫</button>` : ""}
                  ${isGM ? `<button class="btn btn-xs btn-gold" data-h-broadcast="${esc(h.id)}" title="Показати всім гравцям на екрані">📢</button>` : ""}
                </div>
              </div>
            `
              )
              .join("")
      }
    </div>
  `;

  body.querySelector('[data-act="h-new"]')?.addEventListener("click", async () => {
    const created = await store.upsertHandout({
      id: uid("hnd"),
      title: "Нова записка",
      body: "",
      imageUrl: "",
      shared: false,
    });
    uiState.editingHandoutId = created.id;
    callbacks.rerender();
  });

  body.querySelectorAll("[data-h-preview]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const h = snap.handouts?.[btn.dataset.hPreview];
      if (h) callbacks.openHandoutModal(h);
    });
  });

  body.querySelectorAll("[data-h-unshare]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const id = btn.dataset.hUnshare;
      if (id) await store.upsertHandout({ id, shared: false });
    });
  });

  body.querySelectorAll("[data-h-broadcast]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const h = snap.handouts?.[btn.dataset.hBroadcast];
      if (h) await store.broadcastHandout(h.id);
    });
  });

  body.querySelectorAll("[data-open-h]").forEach((card) => {
    card.addEventListener("click", () => {
      const h = snap.handouts?.[card.dataset.openH];
      if (!h) return;
      if (isGM) {
        uiState.editingHandoutId = h.id;
        callbacks.rerender();
      } else {
        callbacks.openHandoutModal(h);
      }
    });
  });
}

function renderRulesSub(body, uiState) {
  const q = (uiState.rulesQuery || "").trim().toLowerCase();
  body.innerHTML = `
    <input id="rules-search" class="input" placeholder="Пошук правил або станів (напр. Отруєний, Укриття)..." value="${esc(uiState.rulesQuery || "")}" />
    <div class="rules-list">
      ${RULES_SECTIONS.map((sec) => {
        const filtered = q
          ? sec.items.filter(
              (it) => it.name.toLowerCase().includes(q) || it.desc.toLowerCase().includes(q)
            )
          : sec.items;
        if (filtered.length === 0) return "";
        return `
          <details class="card accordion" ${q || sec.id === "conditions" ? "open" : ""}>
            <summary>${esc(sec.title)} (${filtered.length})</summary>
            <div class="rule-items">
              ${filtered
                .map(
                  (it) => `
                <div class="rule-item">
                  <strong>${esc(it.name)}:</strong> <span>${esc(it.desc)}</span>
                </div>
              `
                )
                .join("")}
            </div>
          </details>
        `;
      }).join("")}
    </div>
  `;

  body.querySelector("#rules-search")?.addEventListener("input", (e) => {
    uiState.rulesQuery = e.target.value;
    const pos = e.target.selectionStart;
    renderRulesSub(body, uiState);
    const inp = body.querySelector("#rules-search");
    if (inp) {
      inp.focus();
      inp.setSelectionRange(pos, pos);
    }
  });
}

function renderNotesSub(body, snap) {
  body.innerHTML = `
    <div class="section-bar">
      <span class="section-title">Таємні нотатки сесії (тільки ГМ)</span>
      <button class="btn btn-xs" id="notes-add-date">+ Заголовок</button>
    </div>
    <textarea id="gm-notes-area" class="textarea text-long" data-autogrow rows="18" placeholder="План сесії, ключові NPC, секрети, зачіпки для гравців...">${esc(snap.gmNotes || "")}</textarea>
    <p class="settings-hint">Зберігається автоматично на вашому комп'ютері. Гравці цього не бачать.</p>
  `;

  const area = body.querySelector("#gm-notes-area");
  area?.addEventListener("change", () => {
    store.setGmNotes(area.value);
  });

  body.querySelector("#notes-add-date")?.addEventListener("click", () => {
    if (!area) return;
    const stamp = new Date().toLocaleDateString("uk-UA");
    const prefix = area.value ? `${area.value.trimEnd()}\n\n` : "";
    area.value = `${prefix}=== Сесія (${stamp}) ===\n`;
    store.setGmNotes(area.value);
    area.focus();
  });
}

function renderGeneratorSub(body, snap, uiState, callbacks) {
  const cat = uiState.genNameCat || "humans";
  const tier = uiState.genLootTier || "low";
  const names = uiState.genNames || [];
  const loot = uiState.genLoot || null;

  body.innerHTML = `
    <div class="card">
      <div class="section-subtitle">Генератор імен та назв</div>
      <div class="form-row">
        <select id="gen-name-cat" class="select select-sm">
          <option value="humans" ${cat === "humans" ? "selected" : ""}>Люди</option>
          <option value="elves" ${cat === "elves" ? "selected" : ""}>Ельфи</option>
          <option value="dwarves" ${cat === "dwarves" ? "selected" : ""}>Дворфи</option>
          <option value="orcs" ${cat === "orcs" ? "selected" : ""}>Орки / Гобліни</option>
          <option value="taverns" ${cat === "taverns" ? "selected" : ""}>Таверни / Локації</option>
        </select>
        <button class="btn btn-sm btn-primary" id="gen-names-btn">${ICON_DICE} 5 імен</button>
      </div>
      ${
        names.length > 0
          ? `<div class="gen-list">
              ${names
                .map(
                  (nm) => `<button class="gen-chip" data-copy-name="${esc(nm)}" title="Натисніть, щоб скопіювати">${ICON_COPY} ${esc(nm)}</button>`
                )
                .join("")}
            </div>`
          : ""
      }
    </div>

    <div class="card">
      <div class="section-subtitle">Генератор скарбів та луту</div>
      <div class="form-row">
        <select id="gen-loot-tier" class="select select-sm">
          <option value="low" ${tier === "low" ? "selected" : ""}>Звичайний (CR 0–4)</option>
          <option value="mid" ${tier === "mid" ? "selected" : ""}>Середній (CR 5–10)</option>
          <option value="high" ${tier === "high" ? "selected" : ""}>Високий (CR 11–16)</option>
        </select>
        <button class="btn btn-sm btn-gold" id="gen-loot-btn">💰 Скарб</button>
      </div>
      ${
        loot
          ? `<div class="loot-result">
              <div><b>Монети:</b> ${esc(loot.coins)}</div>
              <div><b>Знахідка:</b> ${esc(loot.item)}</div>
              <div class="btn-row" style="margin-top:6px">
                <button class="btn btn-xs" id="loot-to-notes">+ В нотатки</button>
                <button class="btn btn-xs btn-primary" id="loot-to-log">📢 Показати гравцям</button>
              </div>
            </div>`
          : ""
      }
    </div>
  `;

  body.querySelector("#gen-name-cat")?.addEventListener("change", (e) => {
    uiState.genNameCat = e.target.value;
  });

  body.querySelector("#gen-names-btn")?.addEventListener("click", () => {
    const pool = [...(NAME_POOLS[uiState.genNameCat || "humans"] || NAME_POOLS.humans)];
    const picked = [];
    while (picked.length < 5 && pool.length > 0) {
      const idx = Math.floor(Math.random() * pool.length);
      picked.push(pool.splice(idx, 1)[0]);
    }
    uiState.genNames = picked;
    callbacks.rerender();
  });

  body.querySelectorAll("[data-copy-name]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copyName);
        if (OBR.isAvailable) {
          await OBR.notification.show(`Скопійовано: ${btn.dataset.copyName}`, "INFO");
        }
      } catch {
        // ignore clipboard failure
      }
    });
  });

  body.querySelector("#gen-loot-tier")?.addEventListener("change", (e) => {
    uiState.genLootTier = e.target.value;
  });

  body.querySelector("#gen-loot-btn")?.addEventListener("click", () => {
    const t = uiState.genLootTier || "low";
    let gp = 0;
    let sp = 0;
    if (t === "low") {
      gp = rollFormula("3d6").total;
      sp = rollFormula("4d10").total;
    } else if (t === "mid") {
      gp = rollFormula("6d10").total * 5;
      sp = rollFormula("3d10").total * 10;
    } else {
      gp = rollFormula("4d10").total * 50;
    }
    uiState.genLoot = {
      coins: `${gp} ЗМ${sp > 0 ? `, ${sp} СМ` : ""}`,
      item: pickRandom(LOOT_ITEMS[t]),
    };
    callbacks.rerender();
  });

  body.querySelector("#loot-to-notes")?.addEventListener("click", async () => {
    if (!loot) return;
    const line = `Скарб: ${loot.coins} + ${loot.item}`;
    const prev = store.getSnapshot().gmNotes.trimEnd();
    await store.setGmNotes(prev ? `${prev}\n${line}` : line);
    if (OBR.isAvailable) {
      await OBR.notification.show("Додано в нотатки ГМ.", "SUCCESS");
    }
  });

  body.querySelector("#loot-to-log")?.addEventListener("click", async () => {
    if (!loot) return;
    await store.recordRoll({
      id: uid("loot"),
      timestamp: Date.now(),
      roller: "Скарбниця",
      label: `Здобич: ${loot.item}`,
      formula: loot.coins,
      mode: "normal",
      secret: false,
      total: "💰",
      breakdown: `${loot.coins} + ${loot.item}`,
      isCrit: false,
      isFumble: false,
    });
  });
}
