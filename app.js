import { initializeApp } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, setPersistence, browserLocalPersistence,
  signOut, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.11.0/firebase-auth.js";
import {
  getFirestore, collection, addDoc, onSnapshot,
  doc, updateDoc, deleteDoc, serverTimestamp, query, orderBy, setDoc, getDoc
} from "https://www.gstatic.com/firebasejs/10.11.0/firebase-firestore.js";
import firebaseConfig from "./firebase-config.js";

const ALLOWED_DOMAIN = "nomaddhaus.com";
const ADMIN_EMAILS   = ["nomaddhaus@gmail.com"];

function isAllowed(email) {
  if (!email) return false;
  const e = email.toLowerCase().trim();
  return e.endsWith("@" + ALLOWED_DOMAIN) || ADMIN_EMAILS.map(x => x.toLowerCase()).includes(e);
}
function isAdmin(email) {
  if (!email) return false;
  return ADMIN_EMAILS.map(x => x.toLowerCase()).includes(email.toLowerCase().trim());
}

const app  = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db   = getFirestore(app);

setPersistence(auth, browserLocalPersistence).catch(showLoginError);

let currentUser    = null;
let currentDept    = "全部";
let currentMode    = "list";
let newTaskPinned  = false;
let currentMonth   = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let allTasks       = [];
let allMembers     = [];
let allCrmLeads    = [];
let unsubscribeCrm = null;
let calendarMember = "全部";
let selectedDate   = null;
let handledAuthUid = null;
let loginInProgress = false;

const LIST_LIMIT = 20;

const DAY_NAMES = ["週日","週一","週二","週三","週四","週五","週六"];

const TYPE_HINTS = {
  "每週重複": "🔁 每週重複：進入新的一週後，會自動取消完成勾選",
  "每月重複": "📆 每月重複：進入新的月份後，會自動取消完成勾選",
  "單次截止": "📌 單次截止：只有一個截止日期，完成後不會自動重置"
};

window.onTypeChange = () => {
  const type = document.getElementById("task-type").value;
  document.getElementById("type-hint").textContent              = TYPE_HINTS[type] || "";
  document.getElementById("task-repeat-day").style.display  = type === "每週重複" ? "block" : "none";
  document.getElementById("task-repeat-date").style.display = type === "每月重複" ? "block" : "none";
  document.getElementById("task-date").style.display        = type === "單次截止" ? "block" : "none";
};

window.onAssigneeChange = () => {
  const sel = document.getElementById("task-assignee");
  const selected = sel.options[sel.selectedIndex];
  document.getElementById("task-assignee-email").value = selected?.dataset.email || "";
};

function keepDatePickerInView(input) {
  if (!input) return;
  const bringIntoView = () => {
    input.scrollIntoView({ behavior: "auto", block: "center", inline: "nearest" });
  };
  input.addEventListener("pointerdown", bringIntoView);
  input.addEventListener("focus", bringIntoView);
}

const newTaskDateInput = document.getElementById("task-date");
keepDatePickerInView(newTaskDateInput);
newTaskDateInput.addEventListener("focus", () => {
  newTaskDateInput.type = "date";
});
newTaskDateInput.addEventListener("blur", () => {
  if (!newTaskDateInput.value) newTaskDateInput.type = "text";
});

function createGoogleProvider() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ hd: ALLOWED_DOMAIN, prompt: "select_account" });
  return provider;
}

function showLoginError(error) {
  if (error?.code === "auth/cancelled-popup-request") {
    alert("登入視窗已被取消，請再按一次「使用 Google 登入」。");
    return;
  }
  if (error?.code === "auth/popup-blocked") {
    alert("瀏覽器阻擋了登入視窗，請允許彈出視窗後再試一次。");
    return;
  }
  alert("登入失敗：" + (error?.message || "請稍後再試"));
}

getRedirectResult(auth)
  .then(result => {
    if (result?.user) handleSignedInUser(result.user);
  })
  .catch(showLoginError);

document.getElementById("google-login-btn").addEventListener("click", async () => {
  if (loginInProgress) return;
  loginInProgress = true;
  const loginBtn = document.getElementById("google-login-btn");
  const originalText = loginBtn.textContent;
  loginBtn.disabled = true;
  loginBtn.textContent = "登入中...";

  const provider = createGoogleProvider();
  try {
    const result = await signInWithPopup(auth, provider);
    if (result?.user) await handleSignedInUser(result.user);
  } catch (e) {
    if (e?.code === "auth/cancelled-popup-request" || e?.code === "auth/popup-blocked") {
      await signInWithRedirect(auth, provider);
      return;
    }
    showLoginError(e);
  } finally {
    loginInProgress = false;
    loginBtn.disabled = false;
    loginBtn.textContent = originalText;
  }
});

document.getElementById("logout-btn").addEventListener("click", () => signOut(auth));

async function handleSignedInUser(user) {
  if (!user) return;
  if (handledAuthUid === user.uid) return;
  handledAuthUid = user.uid;
  if (!isAllowed(user.email)) {
    alert("此帳號沒有存取權限，請使用公司帳號登入。");
    await signOut(auth);
    return;
  }
  currentUser = user;
  document.getElementById("login-screen").style.display = "none";
  document.getElementById("main-app").style.display     = "block";
  document.getElementById("user-name").textContent      = user.displayName || user.email;

  const userRef = doc(db, "users", user.uid);
  const snap    = await getDoc(userRef);
  if (!snap.exists()) {
    await setDoc(userRef, {
      name: user.displayName || "", email: user.email,
      role: isAdmin(user.email) ? "admin" : "staff",
      createdAt: serverTimestamp()
    });
  }

  const adminCheck = isAdmin(user.email);
  document.getElementById("add-task-form").style.display = adminCheck ? "block" : "none";
  document.getElementById("add-crm-form").style.display = adminCheck ? "grid" : "none";
  // 初始化欄位顯示
  onTypeChange();
  loadMembers();
  loadTasks();
  loadCrmLeads();
}

onAuthStateChanged(auth, async user => {
  if (user) {
    await handleSignedInUser(user);
  } else {
    currentUser = null;
    if (unsubscribeCrm) unsubscribeCrm();
    unsubscribeCrm = null;
    allCrmLeads = [];
    handledAuthUid = null;
    document.getElementById("login-screen").style.display = "flex";
    document.getElementById("main-app").style.display     = "none";
  }
});

function loadMembers() {
  const q = query(collection(db, "members"), orderBy("name"));
  onSnapshot(q, snapshot => {
    allMembers = snapshot.docs.map(d => d.data()).filter(m => m.name && m.email);

    const sel = document.getElementById("task-assignee");
    const cur = sel.value;
    sel.innerHTML = '<option value="">選擇負責人</option>' +
      allMembers.map(m => `<option value="${m.name}" data-email="${m.email}">${m.name}</option>`).join("");
    if (cur) sel.value = cur;

    const crmAssignee = document.getElementById("crm-assignee");
    const crmFilter = document.getElementById("crm-assignee-filter");
    const selectedAssignee = crmAssignee.value;
    const selectedFilter = crmFilter.value;
    crmAssignee.replaceChildren(new Option("選擇負責人", ""));
    crmFilter.replaceChildren(new Option("全部負責人", ""));
    allMembers.forEach(m => {
      crmAssignee.add(new Option(m.name, m.email));
      crmFilter.add(new Option(m.name, m.email));
    });
    crmAssignee.value = selectedAssignee;
    crmFilter.value = selectedFilter;
    renderCalendarMemberTabs();
  });
}

function renderCalendarMemberTabs() {
  const wrap = document.getElementById("cal-member-tabs");
  wrap.innerHTML = '<button class="cal-tab-btn active" data-member="全部">全部</button>' +
    allMembers.map(m =>
      `<button class="cal-tab-btn" data-member="${m.name}">${m.name}</button>`
    ).join("");

  wrap.querySelectorAll(".cal-tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      wrap.querySelectorAll(".cal-tab-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      calendarMember = btn.dataset.member;
      selectedDate   = null;
      hideDayDetail();
      renderCalendar();
    });
  });
}

async function autoReset(tasks) {
  const today    = new Date();
  const todayStr = fmtDate(today);
  const currentWeekKey = getWeekKey(today);
  const currentMonthKey = getMonthKey(today);

  for (const task of tasks) {
    if (!task.done) continue;

    if (task.taskType === "每週重複") {
      if (task.lastResetCycle === currentWeekKey) continue;
      const completedDate = getTaskCompletedDate(task);
      if (completedDate && getWeekKey(completedDate) !== currentWeekKey) {
        await updateDoc(doc(db, "tasks", task.id), {
          done: false,
          completedAt: null,
          lastResetDate: todayStr,
          lastResetCycle: currentWeekKey,
          updatedAt: serverTimestamp()
        });
      }
    }

    if (task.taskType === "每月重複") {
      if (task.lastResetCycle === currentMonthKey) continue;
      const completedDate = getTaskCompletedDate(task);
      if (completedDate && getMonthKey(completedDate) !== currentMonthKey) {
        await updateDoc(doc(db, "tasks", task.id), {
          done: false,
          completedAt: null,
          lastResetDate: todayStr,
          lastResetCycle: currentMonthKey,
          updatedAt: serverTimestamp()
        });
      }
    }
  }
}

function getTaskCompletedDate(task) {
  return toDate(task.completedAt) || toDate(task.updatedAt) || toDate(task.createdAt);
}

function toDate(value) {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate();
  if (typeof value.seconds === "number") return new Date(value.seconds * 1000);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function loadTasks() {
  const q = query(collection(db, "tasks"), orderBy("createdAt", "desc"));
  onSnapshot(q, async snapshot => {
    allTasks = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    await autoReset(allTasks);
    populateAssigneeFilter();
    renderAll();
  });
}

document.getElementById("add-task-btn").addEventListener("click", async () => {
  const title         = document.getElementById("task-title").value.trim();
  const dept          = document.getElementById("task-dept").value;
  const taskType      = document.getElementById("task-type").value;
  const assignee      = document.getElementById("task-assignee").value.trim();
  const assigneeEmail = document.getElementById("task-assignee-email").value.trim();
  const dueDate       = document.getElementById("task-date").value;
  const repeatDay     = parseInt(document.getElementById("task-repeat-day").value);
  const repeatDate    = parseInt(document.getElementById("task-repeat-date").value);
  const remindDailyUntilDue = document.getElementById("task-daily-reminder").checked;

  if (!title)    return alert("請輸入待辦事項名稱");
  if (!assignee) return alert("請選擇負責人");
  if (taskType === "單次截止" && !dueDate) return alert("單次截止任務請先填入截止日期");

  await addDoc(collection(db, "tasks"), {
    title, dept, taskType,
    assignee, assigneeEmail,
    dueDate:       dueDate || "",
    repeatDay:     taskType === "每週重複" ? repeatDay  : null,
    repeatDate:    taskType === "每月重複" ? repeatDate : null,
    remindDailyUntilDue,
    pinned:        newTaskPinned,
    done:          false,
    lastResetDate: "",
    createdBy:     currentUser.uid,
    createdAt:     serverTimestamp(),
    updatedAt:     serverTimestamp()
  });

  document.getElementById("task-title").value          = "";
  document.getElementById("task-assignee").value       = "";
  document.getElementById("task-assignee-email").value = "";
  document.getElementById("task-daily-reminder").checked = false;
  const dateEl = document.getElementById("task-date");
  dateEl.value = "";
  dateEl.type  = "text";
  setPinBtn(false);
});

document.getElementById("new-pin-btn").addEventListener("click", () => setPinBtn(!newTaskPinned));
function setPinBtn(state) {
  newTaskPinned = state;
  const btn = document.getElementById("new-pin-btn");
  btn.textContent       = state ? "📌 已置頂" : "📌 未置頂";
  btn.style.background  = state ? "#FFF3E8"   : "white";
  btn.style.borderColor = state ? "#f0cda3"   : "#E7DDD0";
  btn.style.color       = state ? "#C96F16"   : "#4B443D";
}

document.querySelectorAll(".tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    currentDept = btn.dataset.dept;
    document.getElementById("dept-filter").value = currentDept;
    renderAll();
  });
});

document.getElementById("dept-filter").addEventListener("change", e => {
  currentDept = e.target.value;
  document.querySelectorAll(".tab-btn").forEach(b =>
    b.classList.toggle("active", b.dataset.dept === currentDept)
  );
  renderAll();
});

["assignee-filter","pin-filter","type-filter"].forEach(id =>
  document.getElementById(id).addEventListener("change", renderAll)
);

window.switchMode = mode => {
  currentMode = mode;
  document.getElementById("main-app").classList.toggle("crm-mode", mode === "crm");
  document.getElementById("main-app").classList.toggle("calendar-mode", mode === "calendar");
  document.getElementById("crm-view").style.display = mode === "crm" ? "block" : "none";
  document.getElementById("crmModeBtn").classList.toggle("active", mode === "crm");
  if (mode === "crm") renderCrmList();
  document.getElementById("list-view").style.display     = mode === "list" ? "block" : "none";
  document.getElementById("calendar-view").style.display = mode === "calendar" ? "block" : "none";
  document.getElementById("listModeBtn").classList.toggle("active",     mode === "list");
  document.getElementById("calendarModeBtn").classList.toggle("active", mode === "calendar");
  if (mode === "calendar") renderCalendar();
};

window.changeMonth = offset => {
  currentMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + offset, 1);
  selectedDate = null;
  hideDayDetail();
  renderCalendar();
};

function getFiltered() {
  const assignee   = document.getElementById("assignee-filter").value;
  const pinFilter  = document.getElementById("pin-filter").value;
  const typeFilter = document.getElementById("type-filter").value;
  let list = [...allTasks];
  if (currentDept  !== "全部") list = list.filter(t => t.dept === currentDept);
  if (assignee     !== "全部") list = list.filter(t => t.assignee === assignee);
  if (typeFilter   !== "全部") list = list.filter(t => t.taskType === typeFilter);
  if (pinFilter === "onlyPinned")   list = list.filter(t => t.pinned);
  if (pinFilter === "onlyUnpinned") list = list.filter(t => !t.pinned);
  list.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.done   !== b.done)   return a.done   ?  1 : -1;
    return (a.dueDate || "9999").localeCompare(b.dueDate || "9999");
  });
  return list;
}

// ─── 動態計算下一次截止日 ────────────────────────
function getNextDueDate(task, referenceDate) {
  const base = new Date(referenceDate || new Date());
  base.setHours(0, 0, 0, 0);

  if (task.taskType === "每週重複") {
    const targetDay = task.repeatDay ?? 1;
    const day  = base.getDay();
    const diff = day === targetDay ? 0 : (targetDay - day + 7) % 7;
    const next = new Date(base);
    next.setDate(base.getDate() + diff);
    return fmtDate(next);
  }

  if (task.taskType === "每月重複") {
    const targetDate = task.repeatDate ?? 1;
    let next;
    if (base.getDate() === targetDate) {
      next = new Date(base);
    } else if (base.getDate() < targetDate) {
      next = new Date(base.getFullYear(), base.getMonth(), targetDate);
    } else {
      next = new Date(base.getFullYear(), base.getMonth() + 1, targetDate);
    }
    return fmtDate(next);
  }

  return task.dueDate || "";
}

function getCalendarFiltered() {
  let list = [...allTasks];
  if (calendarMember !== "全部") list = list.filter(t => t.assignee === calendarMember);
  return list;
}

function populateAssigneeFilter() {
  const sel = document.getElementById("assignee-filter");
  const cur = sel.value || "全部";
  const people = [...new Set(allTasks.map(t => t.assignee).filter(Boolean))].sort((a,b) => a.localeCompare(b,"zh-Hant"));
  sel.innerHTML = '<option value="全部">全部人員</option>' + people.map(p => `<option value="${p}">${p}</option>`).join("");
  if (people.includes(cur)) sel.value = cur;
}

function renderAll() {
  renderPinned();
  if (currentMode === "list") renderList();
  else if (currentMode === "calendar") renderCalendar();
}

function renderPinned() {
  const wrap   = document.getElementById("pinned-list");
  const pinned = getFiltered().filter(t => t.pinned);
  if (!pinned.length) { wrap.innerHTML = '<div class="empty">目前沒有置頂事項</div>'; return; }
  wrap.innerHTML = pinned.map(t => `
    <div class="pin-item">
      <div class="pin-top">
        <span class="pin-badge">置頂</span>
        <span class="muted">${repeatLabel(t)}</span>
      </div>
      <div style="font-weight:800;font-size:.92rem;margin-bottom:4px">${t.title}</div>
      <div class="muted">${t.dept}｜${t.assignee}｜${t.taskType}</div>
    </div>
  `).join("");
}

function repeatLabel(task) {
  if (task.taskType === "每週重複") return DAY_NAMES[task.repeatDay ?? 1];
  if (task.taskType === "每月重複") return `每月 ${task.repeatDate ?? 1} 號`;
  return task.dueDate || "未設定";
}

function renderList() {
  const wl = document.getElementById("weekly-list");
  const ml = document.getElementById("monthly-list");
  const ol = document.getElementById("once-list");
  wl.innerHTML = ml.innerHTML = ol.innerHTML = "";

  const filtered = getFiltered();
  const weekly  = filtered.filter(t => t.taskType === "每週重複");
  const monthly = filtered.filter(t => t.taskType === "每月重複");
  const once    = filtered.filter(t => t.taskType === "單次截止" || !t.taskType);

  renderTaskGroup(wl, weekly,  "目前沒有每週重複待辦");
  renderTaskGroup(ml, monthly, "目前沒有每月重複待辦");
  renderTaskGroup(ol, once,    "目前沒有單次截止待辦");
}

function renderTaskGroup(ul, tasks, emptyMsg) {
  const todo = tasks.filter(t => !t.done);
  const done = tasks.filter(t =>  t.done);

  if (!tasks.length) {
    ul.innerHTML = `<div class="empty">${emptyMsg}</div>`;
    return;
  }

  if (!todo.length) {
    ul.insertAdjacentHTML("beforeend", `<div class="empty">全部已完成 ✅</div>`);
  }
  todo.slice(0, LIST_LIMIT).forEach(t => ul.appendChild(createItem(t)));
  if (todo.length > LIST_LIMIT) {
    ul.insertAdjacentHTML("beforeend",
      `<div class="list-more">還有 ${todo.length - LIST_LIMIT} 項，請使用篩選器縮小範圍</div>`);
  }

  if (done.length) {
    const toggleId = `done-${Math.random().toString(36).slice(2)}`;
    const toggle = document.createElement("div");
    toggle.className = "done-toggle";
    toggle.innerHTML = `<span>✅ 已完成 ${done.length} 項</span><span class="done-arrow">▶</span>`;
    toggle.addEventListener("click", () => {
      const box   = document.getElementById(toggleId);
      const arrow = toggle.querySelector(".done-arrow");
      const open  = box.style.display !== "none";
      box.style.display = open ? "none" : "block";
      arrow.textContent = open ? "▶" : "▼";
    });
    ul.appendChild(toggle);

    const doneBox = document.createElement("div");
    doneBox.id            = toggleId;
    doneBox.style.display = "none";
    done.slice(0, LIST_LIMIT).forEach(t => doneBox.appendChild(createItem(t)));
    if (done.length > LIST_LIMIT) {
      doneBox.insertAdjacentHTML("beforeend",
        `<div class="list-more">還有 ${done.length - LIST_LIMIT} 項已完成</div>`);
    }
    ul.appendChild(doneBox);
  }
}

function createItem(task) {
  const admin = isAdmin(currentUser?.email);
  const li = document.createElement("li");
  li.className = "task-item" + (task.done ? " done" : "");
  const typeTag = task.taskType === "單次截止" ? '<span class="tag tag-once">單次</span>' : "";
  const repeatInfo = task.taskType === "每週重複"
    ? `<span class="tag tag-repeat">${DAY_NAMES[task.repeatDay ?? 1]}</span>`
    : task.taskType === "每月重複"
    ? `<span class="tag tag-repeat">每月 ${task.repeatDate ?? 1} 號</span>`
    : "";
  li.innerHTML = `
    <input type="checkbox" ${task.done ? "checked" : ""} />
    <div class="task-content">
      <div class="task-title-row">
        <span class="task-title">${task.title}</span>
        ${task.pinned ? '<span class="tag tag-pin">📌 緊急</span>' : ""}
        ${typeTag}
      </div>
      <div class="task-meta">
        <span class="tag tag-dept">${task.dept}</span>
        <span>👤 ${task.assignee}</span>
        ${repeatInfo}
        ${task.dueDate ? `<span class="tag tag-date">${task.dueDate}</span>` : ""}
        ${task.remindDailyUntilDue ? '<span class="tag tag-reminder">每日提醒</span>' : ""}
      </div>
    </div>
    <div class="row-actions">
      ${admin ? `<button class="icon-btn" data-action="edit">✏️</button>` : ""}
      ${admin ? `<button class="icon-btn ${task.pinned ? "pin-on" : ""}" data-action="pin">📌</button>` : ""}
      ${admin ? `<button class="icon-btn" data-action="delete">🗑</button>` : ""}
    </div>
  `;
  li.querySelector("input[type=checkbox]").addEventListener("change", e =>
    updateDoc(doc(db, "tasks", task.id), {
      done: e.target.checked,
      completedAt: e.target.checked ? serverTimestamp() : null,
      updatedAt: serverTimestamp()
    })
  );
  if (admin) {
    li.querySelector("[data-action=pin]")?.addEventListener("click", () =>
      updateDoc(doc(db, "tasks", task.id), { pinned: !task.pinned, updatedAt: serverTimestamp() })
    );
    li.querySelector("[data-action=delete]")?.addEventListener("click", () => {
      if (confirm("確定刪除此待辦？")) deleteDoc(doc(db, "tasks", task.id));
    });
    li.querySelector("[data-action=edit]")?.addEventListener("click", () => {
      enterEditMode(li, task);
    });
  }
  return li;
}

function enterEditMode(li, task) {
  const memberOptions = allMembers.map(m =>
    `<option value="${m.name}" data-email="${m.email}" ${m.name === task.assignee ? "selected" : ""}>${m.name}</option>`
  ).join("");

  const weekOptions = ["週一","週二","週三","週四","週五","週六","週日"].map((d, i) => {
    const val = i === 6 ? 0 : i + 1;
    return `<option value="${val}" ${(task.repeatDay ?? 1) === val ? "selected" : ""}>${d}</option>`;
  }).join("");

  const dateOptions = Array.from({length:28}, (_,i) =>
    `<option value="${i+1}" ${(task.repeatDate ?? 1) === i+1 ? "selected" : ""}>${i+1} 號</option>`
  ).join("");

  li.innerHTML = `
    <div class="edit-form">
      <input class="edit-title" type="text" value="${task.title}" placeholder="待辦事項名稱" />
      <select class="edit-dept">
        ${["行政","會計","PT","文宣","場地","行銷"].map(d =>
          `<option ${d === task.dept ? "selected" : ""}>${d}</option>`
        ).join("")}
      </select>
      <select class="edit-type">
        ${["每週重複","每月重複","單次截止"].map(t =>
          `<option ${t === task.taskType ? "selected" : ""}>${t}</option>`
        ).join("")}
      </select>
      <select class="edit-repeat-day" style="${task.taskType === "每週重複" ? "" : "display:none"}">
        ${weekOptions}
      </select>
      <select class="edit-repeat-date" style="${task.taskType === "每月重複" ? "" : "display:none"}">
        ${dateOptions}
      </select>
      <select class="edit-assignee">
        <option value="">選擇負責人</option>
        ${memberOptions}
      </select>
      <input class="edit-date" type="date" value="${task.dueDate || ""}"
        style="${task.taskType === "單次截止" ? "" : "display:none"}" />
      <label class="check-option edit-reminder-option">
        <input class="edit-daily-reminder" type="checkbox" ${task.remindDailyUntilDue ? "checked" : ""} />
        <span>每日提醒到執行日</span>
      </label>
      <div class="edit-actions">
        <button class="primary-btn edit-save">✅ 儲存</button>
        <button class="ghost-btn edit-cancel">✖ 取消</button>
      </div>
    </div>
  `;

  li.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
  keepDatePickerInView(li.querySelector(".edit-date"));

  // 編輯模式 type 切換
  li.querySelector(".edit-type").addEventListener("change", e => {
    const t = e.target.value;
    li.querySelector(".edit-repeat-day").style.display  = t === "每週重複" ? "block" : "none";
    li.querySelector(".edit-repeat-date").style.display = t === "每月重複" ? "block" : "none";
    li.querySelector(".edit-date").style.display        = t === "單次截止" ? "block" : "none";
  });

  li.querySelector(".edit-cancel").addEventListener("click", () => renderAll());
  li.querySelector(".edit-save").addEventListener("click", async () => {
    const newTitle     = li.querySelector(".edit-title").value.trim();
    const newDept      = li.querySelector(".edit-dept").value;
    const newType      = li.querySelector(".edit-type").value;
    const newAssignee  = li.querySelector(".edit-assignee").value;
    const newDate      = li.querySelector(".edit-date").value;
    const newRepeatDay  = parseInt(li.querySelector(".edit-repeat-day").value);
    const newRepeatDate = parseInt(li.querySelector(".edit-repeat-date").value);
    const newRemindDailyUntilDue = li.querySelector(".edit-daily-reminder").checked;
    const newEmail     = li.querySelector(".edit-assignee")
                           .options[li.querySelector(".edit-assignee").selectedIndex]
                           ?.dataset.email || "";
    if (!newTitle)    return alert("請輸入待辦事項名稱");
    if (!newAssignee) return alert("請選擇負責人");
    if (newType === "單次截止" && !newDate) return alert("單次截止任務請先填入截止日期");
    await updateDoc(doc(db, "tasks", task.id), {
      title: newTitle, dept: newDept, taskType: newType,
      assignee: newAssignee, assigneeEmail: newEmail,
      dueDate:     newDate || "",
      repeatDay:   newType === "每週重複" ? newRepeatDay  : null,
      repeatDate:  newType === "每月重複" ? newRepeatDate : null,
      remindDailyUntilDue: newRemindDailyUntilDue,
      updatedAt:   serverTimestamp()
    });
  });
}

// ─── 月曆 ───────────────────────────────────────────

function isMobile() {
  return window.innerWidth <= 640;
}

function renderCalendar() {
  const grid  = document.getElementById("calendar-grid");
  const title = document.getElementById("calendar-title");
  const year  = currentMonth.getFullYear();
  const month = currentMonth.getMonth();
  title.textContent = `${year} 年 ${month + 1} 月`;
  grid.innerHTML    = "";

  ["日","一","二","三","四","五","六"].forEach(d => {
    const el = document.createElement("div");
    el.className = "weekday"; el.textContent = d;
    grid.appendChild(el);
  });

  const firstDay    = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevDays    = new Date(year, month, 0).getDate();
  const filtered    = getCalendarFiltered();
  const mobile      = isMobile();
  let selectedDetailRendered = false;

  for (let i = 0; i < 42; i++) {
    let d, cur = true;
    if (i < firstDay)
      { d = new Date(year, month - 1, prevDays - firstDay + i + 1); cur = false; }
    else if (i >= firstDay + daysInMonth)
      { d = new Date(year, month + 1, i - (firstDay + daysInMonth) + 1); cur = false; }
    else
      { d = new Date(year, month, i - firstDay + 1); }

    const dateStr = fmtDate(d);
    const dayTasks = filtered.filter(t =>
      getNextDueDate(t, new Date(d.getFullYear(), d.getMonth(), d.getDate())) === dateStr
    ).map(task => ({ kind: "task", task }));
    const dayLeads = allCrmLeads.filter(lead =>
      !["已成交", "未成交"].includes(lead.stage) && lead.followUpDate === dateStr &&
      (calendarMember === "全部" || lead.assignee === calendarMember)
    ).map(lead => ({ kind: "crm", lead }));
    // 同一天有兩種項目時，先各顯示一筆。
    const events = [];
    for (let j = 0; j < Math.max(dayTasks.length, dayLeads.length); j++) {
      if (dayTasks[j]) events.push(dayTasks[j]);
      if (dayLeads[j]) events.push(dayLeads[j]);
    }

    const cell = document.createElement("div");
    cell.className = "day-cell" + (cur ? "" : " other-month") +
      (selectedDate === dateStr ? " selected" : "");
    cell.dataset.date = dateStr;
    const number = document.createElement("div");
    number.className = "day-num";
    number.textContent = d.getDate();
    cell.append(number);

    if (mobile && events.length) {
      const dots = document.createElement("div");
      dots.className = "day-dots";
      events.slice(0, 3).forEach(event => {
        const dot = document.createElement("span");
        dot.className = "day-dot" + (event.kind === "crm" ? " crm" : event.task.pinned ? " pin" : "");
        dots.append(dot);
      });
      if (events.length > 3) {
        const more = document.createElement("span");
        more.className = "day-dot-more";
        more.textContent = "+" + (events.length - 3);
        dots.append(more);
      }
      cell.append(dots);
    } else if (!mobile) {
      const wrap = document.createElement("div");
      wrap.className = "day-events";
      events.slice(0, 2).forEach(event => {
        const chip = document.createElement("div");
        chip.className = "event-chip" + (event.kind === "crm" ? " crm" : event.task.pinned ? " pin" : "");
        chip.textContent = calendarEventLabel(event);
        wrap.append(chip);
      });
      if (events.length > 2) {
        const more = document.createElement("div");
        more.className = "event-chip more";
        more.textContent = "+" + (events.length - 2) + " 項";
        wrap.append(more);
      }
      cell.append(wrap);
    }

    if (cur && events.length) {
      cell.classList.add("has-tasks");
      cell.style.cursor = "pointer";
      cell.addEventListener("click", () => {
        if (selectedDate === dateStr) {
          selectedDate = null;
          hideDayDetail();
          cell.classList.remove("selected");
        } else {
          selectedDate = dateStr;
          document.querySelectorAll(".day-cell.selected").forEach(c => c.classList.remove("selected"));
          cell.classList.add("selected");
          showDayDetail(dateStr, events, { scrollIntoView: !mobile });
        }
      });
      if (selectedDate === dateStr) {
        showDayDetail(dateStr, events);
        selectedDetailRendered = true;
      }
    }
    grid.appendChild(cell);
  }
  if (selectedDate && !selectedDetailRendered) {
    selectedDate = null;
    hideDayDetail();
  }
}

function calendarEventLabel(event) {
  if (event.kind === "crm") {
    const lead = event.lead;
    return "🎪 " + (lead.assignee || "未指派") + "｜" + (lead.lineDisplayName || lead.realName || "未命名客戶");
  }
  return (event.task.assignee || "未指派") + "｜" + event.task.title;
}

function showDayDetail(dateStr, events, options = {}) {
  const wrap = document.getElementById("cal-day-detail");
  const title = document.getElementById("cal-day-detail-title");
  const list = document.getElementById("cal-day-task-list");
  title.textContent = "📅 " + dateStr + "（" + events.length + " 項）";
  list.replaceChildren();
  events.forEach(event => {
    const item = document.createElement("li");
    item.className = "cal-day-task-item" + (event.kind === "crm" ? " crm" : event.task.done ? " done" : "");
    const heading = document.createElement("span");
    heading.className = "cal-day-task-title";
    const meta = document.createElement("span");
    meta.className = "cal-day-task-meta";
    if (event.kind === "crm") {
      heading.textContent = calendarEventLabel(event);
      meta.textContent = "客戶追蹤｜" + event.lead.stage;
    } else {
      heading.textContent = (event.task.done ? "✅ " : "⬜ ") + event.task.title;
      meta.textContent = [event.task.dept, "👤 " + event.task.assignee, repeatLabel(event.task)].join("｜");
    }
    item.append(heading, meta);
    list.append(item);
  });
  wrap.style.display = "block";
  if (options.scrollIntoView) wrap.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function hideDayDetail() {
  document.getElementById("cal-day-detail").style.display = "none";
  document.getElementById("cal-day-task-list").innerHTML  = "";
}

function fmtDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
}

function getWeekKey(date) {
  return fmtDate(getWeekStart(date));
}

function getWeekStart(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  const diffFromMonday = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - diffFromMonday);
  return d;
}

function getMonthKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}`;
}

// ─── 客戶追蹤 ──────────────────────────────────────
function loadCrmLeads() {
  if (unsubscribeCrm) unsubscribeCrm();
  const q = query(collection(db, "crm_leads"), orderBy("followUpDate", "asc"));
  unsubscribeCrm = onSnapshot(q, snapshot => {
    allCrmLeads = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    renderCrmList();
    if (currentMode === "calendar") renderCalendar();
  }, error => console.error("載入客戶追蹤失敗", error));
}

const CRM_STAGES = ["詢問中", "已報價", "預約場勘", "場勘後追蹤", "已成交", "未成交"];
const CRM_SEGMENTS = ["品牌商家", "社群個人", "應援策展"];
const CRM_ROOM_TYPES = [
  "展覽空間 Exhibition hall",
  "Room 01 ㄆㄩ（商務接待/會議）",
  "Room 02 ㄒㄌ（小型展示/多功能）",
  "Room 03 ㄈㄈ（品牌進駐/沙龍）",
  "Room 04 ㄅㄎ（錄音室/工作間）",
  "應援牆 Ad wall（展示版位）",
  "全館複合包場（Multi-space）"
];

const ROOM_REVENUE_WEIGHTS = Object.fromEntries(
  CRM_ROOM_TYPES.map((room, index) => [room, [3500, 2000, 1500, 2000, 3500, 1500, 12000][index]])
);

// 每列依序為時租、5 小時、日租、週租、雙週租、月租。
const ROOM_PRICE_LIST = [
  { room: 0, name: "Exhibition 展覽空間", prices: [600, null, 3500, 18000, 28000, 35000] },
  { room: 1, name: "Room 01 ㄆㄩ房 (4–6人)", prices: [300, null, 2000, null, null, null] },
  { room: 2, name: "Room 02 ㄒㄌ房 (2–4人)", prices: [250, null, 1500, null, null, null] },
  { room: 3, name: "Room 03 ㄈㄈ房 (2–4人)", prices: [400, null, 2000, 9000, 13000, 22000] },
  { room: 4, name: "Room 04 ㄅㄎ房 (4–8人)", prices: [600, null, 3500, null, null, null] },
  { room: 6, name: "全包場 (包含所有分區)", prices: [null, null, 12000, 60000, 80000, 100000] },
  { room: 6, name: "全包場 (不含ㄈㄈ房)", prices: [null, null, 10000, 45000, 60000, 80000] },
  { room: 6, name: "全包場 (不含ㄅㄎ房)", prices: [null, null, 9000, 52000, 65000, 90000] }
];
const ROOM_PRICE_LABELS = ["時租", "5H", "日租", "週租", "雙週租", "月租"];
const ROOM_PRICE_HINTS = Object.fromEntries(CRM_ROOM_TYPES.map((room, index) => [
  room, ROOM_PRICE_LIST.filter(row => row.room === index).map(row =>
    row.name + "｜" + row.prices.map((price, i) =>
      ROOM_PRICE_LABELS[i] + " " + formatRoomPrice(price)).join(" · "))
]));

function formatRoomPrice(price) {
  return price === null ? "—" : "$" + price.toLocaleString("zh-TW");
}

function renderCrmRoomPriceHints(chips, hint) {
  const rooms = selectedCrmRooms(chips);
  const lines = rooms.flatMap(room => ROOM_PRICE_HINTS[room] || []);
  hint.replaceChildren();
  lines.forEach(line => {
    const p = document.createElement("p");
    p.textContent = line;
    hint.append(p);
  });
  if (rooms.length && !lines.length) {
    const p = document.createElement("p");
    p.textContent = "所選房型尚無價目表定價。";
    hint.append(p);
  }
  hint.hidden = !rooms.length;
}

function renderRoomPriceTable() {
  const body = document.getElementById("crm-pricing-body");
  body.replaceChildren(...ROOM_PRICE_LIST.map(entry => {
    const row = document.createElement("tr");
    const name = document.createElement("th");
    name.scope = "row";
    name.textContent = entry.name;
    row.append(name);
    entry.prices.forEach((price, index) => {
      const cell = document.createElement("td");
      cell.className = price === null ? "" : index < 3 ? "price-base" : index === 3 ? "price-plan" : "price-reference";
      cell.textContent = formatRoomPrice(price);
      row.append(cell);
    });
    return row;
  }));
}

function getCrmRoomTypes(lead) {
  const values = Array.isArray(lead.roomTypes) ? lead.roomTypes : lead.roomType ? [lead.roomType] : [];
  return [...new Set(values.filter(value => typeof value === "string" && value.trim()))];
}

function detectCrmRoomTypes(rawText) {
  const text = String(rawText ?? "").normalize("NFKC").replace(/https?:\/\/\S+/gi, " ");
  const patterns = [
    /展覽|Exhibition|主展/i, /ㄆㄩ|Room\s*01/i, /ㄒㄌ|Room\s*02/i,
    /ㄈㄈ|Room\s*03/i, /ㄅㄎ|Room\s*04|錄音/i,
    /應援牆|Ad\s*wall|展示版位/i, /全館|包場|Multi/i
  ];
  return CRM_ROOM_TYPES.filter((_, index) => patterns[index].test(text));
}

function renderCrmRoomChips(container, selected = []) {
  container.replaceChildren();
  CRM_ROOM_TYPES.forEach(room => {
    const label = document.createElement("label");
    label.className = "crm-room-chip";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.name = "roomTypes";
    checkbox.value = room;
    checkbox.checked = selected.includes(room);
    const text = document.createElement("span");
    text.textContent = room;
    label.append(checkbox, text);
    container.append(label);
  });
}

function selectedCrmRooms(container) {
  return [...container.querySelectorAll('input[type="checkbox"]:checked')].map(input => input.value);
}

function setCrmRoomChips(container, rooms) {
  const selected = new Set(rooms);
  container.querySelectorAll('input[type="checkbox"]').forEach(input => { input.checked = selected.has(input.value); });
  container.dispatchEvent(new Event("change", { bubbles: true }));
}

function crmRoomShortName(roomType) {
  return roomType?.split("（")[0] || "";
}

const CRM_LOST_REASONS = ["預算／價格超出預期", "檔期無法配合", "空間坪數／設備不符",
  "品牌內部暫緩／取消", "選了其他場地", "聯繫後無回覆", "其他"];
const CRM_QUOTED_STAGES = ["已報價", "預約場勘", "場勘後追蹤", "已成交"];

function crmMoney(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function crmQuotedAmount(lead) {
  // 舊資料只有 dealAmount，保留其作為報價的顯示與統計。
  return crmMoney(lead.quotedAmount ?? lead.dealAmount);
}

function formatCrmMoney(value) {
  return "NT$ " + crmMoney(value).toLocaleString("zh-TW", { maximumFractionDigits: 2 });
}

function syncLostFields(stage, wrap, reason) {
  const lost = stage === "未成交";
  wrap.hidden = !lost;
  reason.required = lost;
}

const crmForm = document.getElementById("add-crm-form");
const crmStageInput = document.getElementById("crm-stage");
const crmLostFields = document.getElementById("crm-lost-fields");
const crmLostReason = document.getElementById("crm-lost-reason");
const crmRoomInput = document.getElementById("crm-room-type");
const crmRoomFilter = document.getElementById("crm-room-filter");
renderCrmRoomChips(crmRoomInput);
const crmRoomPriceHints = document.getElementById("crm-room-price-hints");
crmRoomInput.addEventListener("change", () => renderCrmRoomPriceHints(crmRoomInput, crmRoomPriceHints));
renderCrmRoomPriceHints(crmRoomInput, crmRoomPriceHints);
renderRoomPriceTable();
CRM_ROOM_TYPES.forEach(room => crmRoomFilter.add(new Option(room, room)));
CRM_LOST_REASONS.forEach(reason => crmLostReason.add(new Option(reason, reason)));
crmStageInput.addEventListener("change", () => syncLostFields(crmStageInput.value, crmLostFields, crmLostReason));
syncLostFields(crmStageInput.value, crmLostFields, crmLostReason);

const crmRepeatBanner = document.getElementById("crm-repeat-banner");
const crmRepeatMessage = document.getElementById("crm-repeat-message");

function crmCustomerKey(lead) {
  const normalize = value => String(value || "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  return normalize(lead.lineDisplayName) || normalize(lead.realName);
}

function calculateCrmCustomerHistory(leads) {
  const history = new Map();
  leads.forEach(lead => {
    const key = crmCustomerKey(lead);
    if (!key) return;
    if (!history.has(key)) history.set(key, { count: 0, wonAmount: 0 });
    const customer = history.get(key);
    customer.count++;
    if (lead.stage === "已成交") customer.wonAmount += crmMoney(lead.dealAmount);
  });
  return history;
}

function hideCrmRepeatBanner() {
  crmRepeatBanner.hidden = true;
  crmRepeatMessage.textContent = "";
}

function startCrmRepeatBooking(lead) {
  if (!isAdmin(currentUser?.email)) return;
  crmForm.reset();
  const values = {
    "crm-line-name": lead.lineDisplayName || "", "crm-real-name": lead.realName || "",
    "crm-contact": lead.contact || "", "crm-segment": lead.segment || "",
    "crm-assignee": lead.assigneeEmail || allMembers.find(m => m.name === lead.assignee)?.email || "",
    "crm-line-url": lead.lineUrl || "", "crm-stage": "詢問中"
  };
  Object.entries(values).forEach(([id, value]) => { document.getElementById(id).value = value; });
  setCrmRoomChips(crmRoomInput, []);
  syncLostFields(crmStageInput.value, crmLostFields, crmLostReason);
  const name = lead.realName || lead.lineDisplayName || "未命名客戶";
  crmRepeatMessage.textContent = "🔄 正在為「" + name + "」建立新一次預約紀錄";
  crmRepeatBanner.hidden = false;
  crmForm.scrollIntoView({ behavior: "smooth", block: "start" });
}

document.getElementById("crm-repeat-cancel").addEventListener("click", () => {
  crmForm.reset();
  syncLostFields(crmStageInput.value, crmLostFields, crmLostReason);
});
crmForm.addEventListener("reset", hideCrmRepeatBanner);

crmForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (!isAdmin(currentUser?.email)) return;
  const value = id => document.getElementById(id).value.trim();
  const lineDisplayName = value("crm-line-name");
  const realName = value("crm-real-name");
  const followUpDate = value("crm-followup-date");
  const stage = value("crm-stage");
  if (!lineDisplayName && !realName) return alert("請填寫 LINE 名稱或 BookingPie 姓名");
  if (!followUpDate) return alert("請填寫下次追蹤日");
  const lostReason = stage === "未成交" ? value("crm-lost-reason") : "";
  if (stage === "未成交" && !lostReason) return alert("請選擇未成交原因");
  const assigneeEmail = value("crm-assignee");
  const assignee = allMembers.find(m => m.email === assigneeEmail)?.name || "";
  const button = document.getElementById("add-crm-btn");
  button.disabled = true;
  try {
    await addDoc(collection(db, "crm_leads"), {
      lineDisplayName, realName, contact: value("crm-contact"),
      segment: value("crm-segment"), roomTypes: selectedCrmRooms(crmRoomInput), stage, followUpDate, assignee, assigneeEmail,
      noteSummary: value("crm-note"), lineUrl: value("crm-line-url"),
      quotedAmount: crmMoney(value("crm-quoted-amount")), dealAmount: crmMoney(value("crm-deal-amount")),
      pinned: false, lostReason, lostReasonNote: stage === "未成交" ? value("crm-lost-note") : "",
      createdBy: currentUser.uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    crmForm.reset();
    syncLostFields(crmStageInput.value, crmLostFields, crmLostReason);
  } catch (error) {
    alert("新增客戶失敗，請稍後再試。");
    console.error(error);
  } finally {
    button.disabled = false;
  }
});

["crm-stage-filter", "crm-assignee-filter", "crm-segment-filter", "crm-room-filter", "crm-repeat-filter"].forEach(id =>
  document.getElementById(id).addEventListener("change", renderCrmList)
);

function calculateCrmKpis(leads) {
  const total = leads.length;
  const quotedLeads = leads.filter(lead => CRM_QUOTED_STAGES.includes(lead.stage));
  const wonLeads = leads.filter(lead => lead.stage === "已成交");
  return {
    total, quoted: quotedLeads.length, won: wonLeads.length,
    rate: (total ? wonLeads.length / total * 100 : 0).toFixed(1),
    quotedAmount: quotedLeads.reduce((sum, lead) => sum + crmQuotedAmount(lead), 0),
    amount: wonLeads.reduce((sum, lead) => sum + crmMoney(lead.dealAmount), 0)
  };
}

function renderCrmKpis() {
  const { total, quoted, won, rate, quotedAmount, amount } = calculateCrmKpis(allCrmLeads);
  const values = { total, quoted, won, rate: rate + "%",
    "quoted-amount": formatCrmMoney(quotedAmount), amount: formatCrmMoney(amount) };
  Object.entries(values).forEach(([key, value]) => {
    document.getElementById("crm-kpi-" + key).textContent = value;
  });
}

let crmSegmentChart = null;
let crmStageChart = null;
let crmLostChart = null;

function renderCrmCharts() {
  // 隱藏的分頁沒有可供圖表量測的尺寸，切回 CRM 時再繪製。
  if (currentMode !== "crm") return;
  const status = document.getElementById("crm-chart-status");
  if (typeof window.Chart !== "function") {
    status.hidden = false;
    status.textContent = "圖表載入失敗，請確認網路連線後重新整理。";
    return;
  }
  status.hidden = true;
  if (crmSegmentChart) crmSegmentChart.destroy();
  if (crmStageChart) crmStageChart.destroy();
  if (crmLostChart) crmLostChart.destroy();
  crmSegmentChart = null;
  crmStageChart = null;
  crmLostChart = null;

  const segments = ["品牌商家", "社群個人", "應援策展"];
  const stages = ["詢問中", "已報價", "預約場勘", "場勘後追蹤", "已成交", "未成交"];
  const count = (field, value) => allCrmLeads.filter(lead => lead[field] === value).length;
  crmSegmentChart = new window.Chart(document.getElementById("crm-segment-chart"), {
    type: "bar",
    data: {
      labels: segments,
      datasets: [
        { label: "詢問數", data: segments.map(segment => count("segment", segment)), backgroundColor: "#E9AD69" },
        { label: "成交數", data: segments.map(segment => allCrmLeads.filter(lead =>
          lead.segment === segment && lead.stage === "已成交").length), backgroundColor: "#C96F16" }
      ]
    },
    options: {
      indexAxis: "y", responsive: true, maintainAspectRatio: false,
      scales: { x: { beginAtZero: true, ticks: { precision: 0 } } }
    }
  });
  crmStageChart = new window.Chart(document.getElementById("crm-stage-chart"), {
    type: "doughnut",
    data: {
      labels: stages,
      datasets: [{ data: stages.map(stage => count("stage", stage)),
        backgroundColor: ["#F1C88F", "#E9AD69", "#D98B45", "#C96F16", "#72946E", "#A99B90"] }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { position: "bottom" } }
    }
  });
  const lost = allCrmLeads.filter(lead => lead.stage === "未成交");
  const reasons = [...new Set([...CRM_LOST_REASONS, ...lost.map(lead => lead.lostReason).filter(Boolean), "未填原因"])];
  const reasonCounts = reasons.map(reason => lost.filter(lead =>
    (lead.lostReason || "未填原因") === reason).length);
  crmLostChart = new window.Chart(document.getElementById("crm-lost-chart"), {
    type: "bar",
    data: { labels: reasons, datasets: [{ label: "佔比 (%)",
      data: reasonCounts.map(count => lost.length ? count / lost.length * 100 : 0),
      backgroundColor: "#D98B45" }] },
    options: { indexAxis: "y", responsive: true, maintainAspectRatio: false,
      scales: { x: { beginAtZero: true, max: 100 } },
      plugins: { legend: { display: false }, tooltip: { callbacks: {
        label: context => context.parsed.x.toFixed(1) + "%"
      } } } }
  });
}

function extractCrmAmount(text) {
  const pattern = /(?:NT\s*\x24|\x24)\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(萬|元)?|(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(萬|元)/gi;
  const amounts = [...text.normalize("NFKC").matchAll(pattern)].map(match => {
    const number = Number(((match[1] || match[4]) + (match[2] || match[5] || "")).replace(/,/g, ""));
    return number * ((match[3] || match[6]) === "萬" ? 10000 : 1);
  }).filter(Number.isFinite);
  return amounts.length ? Math.max(...amounts) : undefined;
}

function parseCrmText(rawText) {
  const text = String(rawText ?? "");
  const fields = {};
  // 保留 LINE 外掛的【欄位】格式。
  const markers = [...text.matchAll(/【([^】\r\n]+)】[ \t]*[：:]?[ \t]*/g)];
  markers.forEach((marker, index) => {
    const end = markers[index + 1]?.index ?? text.length;
    const value = text.slice(marker.index + marker[0].length, end).trim();
    if (!value) return;
    if (marker[1] === "LINE名稱") fields.lineDisplayName = value.split(/\r?\n/)[0].trim();
    if (["店名", "品牌", "品牌名", "品牌名稱", "店家名稱", "店名/品牌", "店名／品牌"].includes(marker[1]))
      fields.realName = value.split(/\r?\n/)[0].trim();
    if (["空間房型", "希望租借空間"].includes(marker[1])) fields.roomTypes = detectCrmRoomTypes(value);
    if (marker[1] === "報價金額") fields.quotedAmount = extractCrmAmount(value);
    if (marker[1] === "成交金額") fields.dealAmount = extractCrmAmount(value);
    if (marker[1] === "階段") {
      const stage = value.split(/\r?\n/)[0].trim();
      if (CRM_STAGES.includes(stage)) fields.stage = stage;
    }
    if (marker[1] === "對話連結") fields.lineUrl = value.match(/https?:\/\/[^\s]+/i)?.[0];
    if (["需求重點", "近期對話"].includes(marker[1])) fields.noteSummary = value;
  });

  // 僅正規化欄位標籤，保留客戶填寫內容的原始標點。
  const labels = {
    "預計進駐品牌/公司名稱": "realName",
    "品牌名稱": "realName",
    "品牌": "realName",
    "品牌名": "realName",
    "店名": "realName",
    "店家名稱": "realName",
    "公司名稱": "realName",
    "店名/品牌": "realName",
    "品牌/店名": "realName",
    "聯繫人/聯絡方式": "contact",
    "期望租借檔期": "dates",
    "希望租借空間": "space",
    "設備租借需求": "equipment",
    "預約場勘時間": "visit",
    "報價金額": "quotedAmount",
    "成交金額": "dealAmount",
    "階段": "stage"
  };
  const lines = text.split(/\r?\n/);
  const values = {};
  let activeKey = null;
  let hasContactLabel = false;
  for (const line of lines) {
    const match = line.match(/^\s*([^:：]+)[:：](.*)$/);
    if (match) {
      const label = match[1].normalize("NFKC").replace(/\s+/g, "")
        .replace(/\([^)]*\)$/, "");
      activeKey = labels[label] || null;
      if (activeKey === "contact") hasContactLabel = true;
      if (activeKey) values[activeKey] = match[2].trim();
    } else if (activeKey && line.trim()) {
      values[activeKey] = [values[activeKey], line.trim()].filter(Boolean).join("\n");
    }
  }

  if (!fields.lineDisplayName) {
    fields.lineDisplayName = text.match(/^\s*([^\r\n！!，,]{1,40}?)您好(?:[！!，,\s]|$)/)?.[1].trim();
  }
  if (values.realName) fields.realName = values.realName.split("\n")[0];
  if (hasContactLabel) {
    fields.contact = values.contact || "";
  } else {
    const email = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
    const phone = text.replace(/https?:\/\/\S+/gi, " ")
      .match(/(?<!\d)09\d{2}-?\d{3}-?\d{3}(?!\d)/)?.[0];
    fields.contact = email || phone;
  }

  const noteLines = [
    ["dates", "期望租借檔期"], ["space", "希望租借空間"],
    ["equipment", "設備租借需求"], ["visit", "預約場勘時間"]
  ].filter(([key]) => values[key])
    .map(([key, label]) => label + "：" + values[key]);
  if (noteLines.length) fields.noteSummary = noteLines.join("\n");
  // 標準範本的空白欄位列出所有房型，移除說明後再辨識。
  const roomText = text.replace(/希望租借空間[（(][^）)]*[）)]\s*[：:]/g, " ");
  const detectedRooms = new Set([...(fields.roomTypes || []), ...detectCrmRoomTypes(values.space),
    ...detectCrmRoomTypes(roomText)]);
  if (detectedRooms.size) fields.roomTypes = CRM_ROOM_TYPES.filter(room => detectedRooms.has(room));
  else delete fields.roomTypes;
  if (values.quotedAmount) fields.quotedAmount = extractCrmAmount(values.quotedAmount);
  if (values.dealAmount) fields.dealAmount = extractCrmAmount(values.dealAmount);
  if (values.stage && CRM_STAGES.includes(values.stage)) fields.stage = values.stage;
  // 標準範本的空白欄位與說明文字不應觸發階段更新。
  const stageText = Object.keys(values).length ? lines.map(line => {
    if (/為了更精準為您確認檔期與報價|請協助複製以下格式/.test(line)) return "";
    const match = line.match(/^\s*([^:：]+)[:：](.*)$/);
    if (!match) return line;
    const label = match[1].normalize("NFKC").replace(/\s+/g, "").replace(/\([^)]*\)$/, "");
    return Object.hasOwn(labels, label) ? match[2] : line;
  }).join("\n") : text;
  if (!fields.stage && stageText.includes("場勘後")) {
    fields.stage = "場勘後追蹤";
  } else if (!fields.stage && (["場勘", "預約看場", "看空間", "看場地"].some(word => stageText.includes(word)) ||
      (values.visit && !/^無[。！!]?$/.test(values.visit.trim())))) {
    fields.stage = "預約場勘";
  } else if (!fields.stage && ["報價", "方案費用", "總價"].some(word => stageText.includes(word))) {
    fields.stage = "已報價";
  }
  if (fields.quotedAmount === undefined && fields.dealAmount === undefined) {
    const amount = extractCrmAmount(text);
    if (amount !== undefined) fields[fields.stage === "已成交" ? "dealAmount" : "quotedAmount"] = amount;
  }
  return fields;
}

const CRM_PARSED_FIELDS = {
  lineDisplayName: ["crm-line-name", "LINE名稱"], realName: ["crm-real-name", "品牌名"],
  contact: ["crm-contact", "聯絡方式"], noteSummary: ["crm-note", "需求摘要"],
  lineUrl: ["crm-line-url", "對話連結"], quotedAmount: ["crm-quoted-amount", "報價金額"],
  dealAmount: ["crm-deal-amount", "成交金額"], stage: ["crm-stage", "階段"],
  roomTypes: ["crm-room-type", "空間房型"]
};

function applyCrmParsedFields(fields, findInput) {
  const filled = [];
  Object.entries(CRM_PARSED_FIELDS).forEach(([key, [id, label]]) => {
    const value = fields[key];
    if (value === undefined || value === null || value === "") return;
    const input = findInput(key, id);
    if (!input) return;
    if (key === "roomTypes") {
      if (!value.length) return;
      setCrmRoomChips(input, value);
      filled.push(label + "(" + value.length + "項)");
      return;
    }
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    filled.push(key === "stage" ? label + "(" + value + ")" : label);
  });
  return filled;
}

const quickPaste = document.getElementById("crm-quick-paste");
let crmPasteTimer;
function fillCrmFromPaste() {
  clearTimeout(crmPasteTimer);
  const text = quickPaste.value.trim();
  const status = document.getElementById("crm-parse-status");
  if (!text) return;
  const filled = applyCrmParsedFields(parseCrmText(text), (_, id) => document.getElementById(id));
  if (filled.length) {
    syncLostFields(crmStageInput.value, crmLostFields, crmLostReason);
    quickPaste.value = "";
    status.textContent = "✅ 已自動填入：" + filled.join("、");
  } else {
    status.textContent = "未找到可填入的欄位，請確認貼上的格式。";
  }
}
quickPaste.addEventListener("paste", () => {
  clearTimeout(crmPasteTimer);
  crmPasteTimer = setTimeout(fillCrmFromPaste, 50);
});
document.getElementById("crm-parse-btn").addEventListener("click", fillCrmFromPaste);
crmForm.addEventListener("reset", () => {
  queueMicrotask(() => renderCrmRoomPriceHints(crmRoomInput, crmRoomPriceHints));
  clearTimeout(crmPasteTimer);
  document.getElementById("crm-parse-status").textContent = "";
});

let editingCrmId = null;
let crmEditDraft = null;

function isCrmClosed(lead) {
  return ["已成交", "未成交"].includes(lead.stage);
}

function compareCrmLeads(a, b) {
  return Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
    Number(isCrmClosed(a)) - Number(isCrmClosed(b)) ||
    (a.followUpDate || "9999-12-31").localeCompare(b.followUpDate || "9999-12-31") ||
    (a.id || "").localeCompare(b.id || "");
}

function startCrmEdit(lead) {
  expandedCustomerKeys.add(crmGroupKey(lead));
  editingCrmId = lead.id;
  crmEditDraft = { ...lead, roomTypes: getCrmRoomTypes(lead), quotedAmount: crmQuotedAmount(lead), dealAmount: crmMoney(lead.dealAmount),
    assigneeEmail: lead.assigneeEmail || allMembers.find(m => m.name === lead.assignee)?.email || "" };
  renderCrmList();
}

function createCrmEditForm(lead) {
  const draft = crmEditDraft;
  const form = document.createElement("form");
  form.className = "crm-edit-form";
  const pasteArea = document.createElement("div");
  pasteArea.className = "crm-edit-paste";
  const paste = document.createElement("textarea");
  paste.className = "crm-edit-quick-paste";
  paste.rows = 3;
  paste.placeholder = "貼上客戶最新的 LINE 回覆或外掛文字，可自動拆解更新下方欄位...";
  const pasteActions = document.createElement("div");
  pasteActions.className = "crm-parse-actions";
  const parseButton = document.createElement("button");
  parseButton.type = "button";
  parseButton.className = "ghost-btn crm-edit-parse-btn";
  parseButton.textContent = "一鍵拆解更新欄位";
  const parseStatus = document.createElement("span");
  parseStatus.className = "crm-edit-parse-status";
  parseStatus.setAttribute("role", "status");
  pasteActions.append(parseButton, parseStatus);
  pasteArea.append(paste, pasteActions);
  const grid = document.createElement("div");
  grid.className = "crm-form-grid";
  function field(key, label, type, choices = [], options = {}) {
    const wrap = document.createElement("label");
    wrap.textContent = label;
    const input = document.createElement(type === "select" ? "select" : type === "textarea" ? "textarea" : "input");
    if (input.tagName === "INPUT") input.type = type;
    input.name = key;
    if (type === "select") {
      choices.forEach(choice => {
        const [text, value] = Array.isArray(choice) ? choice : [choice, choice];
        input.add(new Option(text, value));
      });
    }
    if (type === "number") { input.min = "0"; input.step = "any"; }
    input.value = draft[key] ?? "";
    input.required = Boolean(options.required);
    if (options.wide) wrap.className = "crm-wide";
    wrap.append(input);
    grid.append(wrap);
    const remember = () => { draft[key] = input.value; };
    input.addEventListener("input", remember);
    input.addEventListener("change", remember);
    return { wrap, input };
  }
  field("lineDisplayName", "LINE 名稱", "text");
  field("realName", "品牌名", "text");
  field("contact", "聯絡方式", "text");
  field("lineUrl", "LINE OA 對話連結", "url");
  field("segment", "客群分類", "select", CRM_SEGMENTS);
  const roomField = document.createElement("fieldset");
  roomField.className = "crm-room-field crm-wide";
  const roomLegend = document.createElement("legend");
  roomLegend.textContent = "空間房型（可複選）";
  const roomChips = document.createElement("div");
  roomChips.className = "crm-room-chips crm-edit-room-type";
  renderCrmRoomChips(roomChips, draft.roomTypes || []);
  const roomHints = document.createElement("div");
  roomHints.className = "crm-price-hints crm-edit-price-hints";
  roomChips.addEventListener("change", () => {
    draft.roomTypes = selectedCrmRooms(roomChips);
    renderCrmRoomPriceHints(roomChips, roomHints);
  });
  renderCrmRoomPriceHints(roomChips, roomHints);
  roomField.append(roomLegend, roomChips, roomHints);
  grid.append(roomField);
  const stage = field("stage", "階段", "select", CRM_STAGES);
  field("followUpDate", "下次追蹤日", "date", [], { required: true });
  field("assigneeEmail", "負責人", "select", [["選擇負責人", ""], ...allMembers.map(m => [m.name, m.email])]);
  field("quotedAmount", "報價金額 NT$", "number");
  field("dealAmount", "成交金額 NT$", "number");
  field("noteSummary", "需求摘要", "textarea", [], { wide: true });
  const reasons = [["選擇未成交原因", ""], ...CRM_LOST_REASONS];
  if (draft.lostReason && !CRM_LOST_REASONS.includes(draft.lostReason)) reasons.push(draft.lostReason);
  const reason = field("lostReason", "未成交原因", "select", reasons, { wide: true });
  const reasonNote = field("lostReasonNote", "未成交補充說明", "textarea", [], { wide: true });
  const syncReason = () => {
    syncLostFields(stage.input.value, reason.wrap, reason.input);
    reasonNote.wrap.hidden = stage.input.value !== "未成交";
  };
  stage.input.addEventListener("change", syncReason);
  syncReason();
  const actions = document.createElement("div");
  actions.className = "crm-edit-actions";
  const save = document.createElement("button");
  save.type = "submit";
  save.className = "primary-btn";
  save.textContent = "儲存";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "ghost-btn";
  cancel.textContent = "取消";
  cancel.addEventListener("click", () => { editingCrmId = null; crmEditDraft = null; renderCrmList(); });
  actions.append(save, cancel);
  form.append(pasteArea, grid, actions);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!isAdmin(currentUser?.email)) return;
    if (!String(draft.lineDisplayName || "").trim() && !String(draft.realName || "").trim())
      return alert("請填寫 LINE 名稱或品牌名");
    if (draft.stage === "未成交" && !draft.lostReason) return alert("請選擇未成交原因");
    const assigneeEmail = draft.assigneeEmail || "";
    const patch = {
      lineDisplayName: String(draft.lineDisplayName || "").trim(), realName: String(draft.realName || "").trim(),
      contact: String(draft.contact || "").trim(), lineUrl: String(draft.lineUrl || "").trim(),
      segment: draft.segment, roomTypes: draft.roomTypes || [], roomType: draft.roomTypes?.[0] || "", stage: draft.stage,
      followUpDate: draft.followUpDate, assigneeEmail,
      assignee: allMembers.find(m => m.email === assigneeEmail)?.name || "",
      quotedAmount: crmMoney(draft.quotedAmount), dealAmount: crmMoney(draft.dealAmount),
      noteSummary: String(draft.noteSummary || "").trim(),
      lostReason: draft.stage === "未成交" ? draft.lostReason : "",
      lostReasonNote: draft.stage === "未成交" ? String(draft.lostReasonNote || "").trim() : "",
      updatedAt: serverTimestamp()
    };
    save.disabled = true;
    try {
      await updateDoc(doc(db, "crm_leads", lead.id), patch);
      expandedCustomerKeys.add(crmGroupKey({ ...lead, ...patch }));
      editingCrmId = null;
      crmEditDraft = null;
      renderCrmList();
    } catch (error) {
      alert("儲存客戶失敗，請稍後再試。");
      console.error(error);
    } finally { save.disabled = false; }
  });
  return form;
}

// 行內編輯區會重新渲染，事件統一交由清單處理。
const crmEditPasteTimers = new WeakMap();
function fillCrmEditFromPaste(form) {
  const paste = form.querySelector(".crm-edit-quick-paste");
  const status = form.querySelector(".crm-edit-parse-status");
  clearTimeout(crmEditPasteTimers.get(paste));
  crmEditPasteTimers.delete(paste);
  const text = paste.value.trim();
  if (!text) return;
  const filled = applyCrmParsedFields(parseCrmText(text), key =>
    key === "roomTypes" ? form.querySelector(".crm-edit-room-type") : form.elements.namedItem(key));
  if (filled.length) {
    paste.value = "";
    status.textContent = "✅ 已更新：" + filled.join("、");
  } else {
    status.textContent = "未找到可更新的欄位，請確認貼上的格式。";
  }
}

const crmList = document.getElementById("crm-list");
const expandedCrmNotes = new Set();
const expandedCustomerKeys = new Set();
crmList.addEventListener("click", event => {
  const toggle = event.target.closest(".crm-note-toggle");
  if (toggle) {
    const block = toggle.closest(".crm-note-block");
    const preview = block.querySelector(".crm-note-preview");
    const expanded = preview.classList.contains("is-collapsed");
    preview.classList.toggle("is-collapsed", !expanded);
    toggle.textContent = expanded ? "收合 ▴" : "展開全文 ▾";
    toggle.setAttribute("aria-expanded", String(expanded));
    if (expanded) expandedCrmNotes.add(block.dataset.leadId);
    else expandedCrmNotes.delete(block.dataset.leadId);
    return;
  }
  const button = event.target.closest(".crm-edit-parse-btn");
  const form = button?.closest(".crm-edit-form");
  if (form) fillCrmEditFromPaste(form);
});
crmList.addEventListener("paste", event => {
  const paste = event.target.closest(".crm-edit-quick-paste");
  if (!paste) return;
  const form = paste.closest(".crm-edit-form");
  if (!form) return;
  clearTimeout(crmEditPasteTimers.get(paste));
  crmEditPasteTimers.set(paste, setTimeout(() => {
    if (form.isConnected) fillCrmEditFromPaste(form);
  }, 50));
});

function allocateCrmRoomRevenue(amount, rooms) {
  if (!rooms.length) return [];
  if (rooms.length === 1) return [amount];
  const weights = rooms.map(room => ROOM_REVENUE_WEIGHTS[room] || 1);
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  const scale = Number.isInteger(amount) ? 1 : 100;
  const units = Math.round(Math.abs(amount) * scale);
  const exact = weights.map(weight => units * weight / weightSum);
  const rounded = exact.map(Math.round);
  let remainder = units - rounded.reduce((sum, value) => sum + value, 0);
  // 四捨五入後分配尾差，讓各房型合計等於成交金額。
  const order = exact.map((value, index) => index).sort((a, b) =>
    remainder > 0 ? (exact[b] - rounded[b]) - (exact[a] - rounded[a])
      : (rounded[b] - exact[b]) - (rounded[a] - exact[a]));
  for (let i = 0; remainder !== 0 && i < order.length; i++) {
    const index = order[i];
    const adjustment = Math.sign(remainder);
    rounded[index] += adjustment;
    remainder -= adjustment;
  }
  const allocations = rounded.map(value => value / scale * Math.sign(amount));
  const difference = amount - allocations.reduce((sum, value) => sum + value, 0);
  if (Math.abs(difference) > 0.000001) allocations[order[0]] += difference;
  return allocations;
}

function calculateCrmRoomReport(leads) {
  const groups = new Map(CRM_ROOM_TYPES.map(room => [room, { room, inquiries: 0, won: 0, revenue: 0 }]));
  const unspecified = { room: "未指定", inquiries: 0, won: 0, revenue: 0 };
  const total = { room: "空間合計", inquiries: 0, won: 0, revenue: 0 };
  leads.forEach(lead => {
    const rooms = getCrmRoomTypes(lead).filter(room => groups.has(room));
    const selected = rooms.length ? rooms.map(room => groups.get(room)) : [unspecified];
    total.inquiries++;
    const won = lead.stage === "已成交";
    const amount = won ? crmMoney(lead.dealAmount) : 0;
    if (won) {
      total.won++;
      total.revenue += amount;
    }
    const allocations = rooms.length ? allocateCrmRoomRevenue(amount, rooms) : [amount];
    selected.forEach((group, index) => {
      group.inquiries++;
      if (won) {
        group.won++;
        group.revenue += allocations[index];
      }
    });
  });
  const rows = [...groups.values()];
  if (unspecified.inquiries) rows.push(unspecified);
  return { rows, total };
}

function renderCrmRoomReport(leads) {
  const { rows, total } = calculateCrmRoomReport(leads);
  const body = document.getElementById("crm-room-report-body");
  const foot = document.getElementById("crm-room-report-foot");
  const percentage = (value, base) => (base ? value / base * 100 : 0).toFixed(1) + "%";
  function rowFor(group) {
    const row = document.createElement("tr");
    const values = [group.room, group.inquiries, group.won, percentage(group.won, group.inquiries),
      group.revenue.toLocaleString("zh-TW", { maximumFractionDigits: 2 }), percentage(group.revenue, total.revenue)];
    values.forEach((value, index) => {
      const cell = document.createElement(index === 0 ? "th" : "td");
      if (index === 0) cell.scope = "row";
      cell.textContent = value;
      row.append(cell);
    });
    return row;
  }
  body.replaceChildren(...rows.map(rowFor));
  foot.replaceChildren(rowFor(total));
}

function groupCrmUpcoming(leads, now = new Date()) {
  const today = fmtDate(now);
  const tomorrow = fmtDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const weekEnd = fmtDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7));
  const groups = [
    { label: "🔴 已逾期", className: "overdue", leads: [] },
    { label: "🟠 今明到期", className: "soon", leads: [] },
    { label: "🟢 近 7 天", className: "week", leads: [] }
  ];
  leads.forEach(lead => {
    const date = lead.followUpDate;
    if (isCrmClosed(lead) || !/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return;
    if (date < today) groups[0].leads.push(lead);
    else if (date <= tomorrow) groups[1].leads.push(lead);
    else if (date <= weekEnd) groups[2].leads.push(lead);
  });
  groups.forEach(group => group.leads.sort((a, b) => a.followUpDate.localeCompare(b.followUpDate)));
  return groups;
}

function renderCrmUpcoming(leads) {
  const list = document.getElementById("crm-upcoming-list");
  const groups = groupCrmUpcoming(leads);
  list.replaceChildren();
  if (!groups.some(group => group.leads.length)) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "目前沒有近期需追蹤的客戶";
    list.append(empty);
    return;
  }
  groups.forEach(group => {
    const section = document.createElement("div");
    section.className = "crm-upcoming-group";
    const label = document.createElement("span");
    label.className = "crm-upcoming-label " + group.className;
    label.textContent = group.label + " · " + group.leads.length + " 筆";
    section.append(label);
    group.leads.forEach(lead => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "crm-upcoming-entry";
      button.dataset.leadId = lead.id;
      button.textContent = [lead.realName || lead.lineDisplayName || "未命名客戶",
        lead.followUpDate, lead.assignee || "未指派"].join("｜");
      section.append(button);
    });
    list.append(section);
  });
}

function focusCrmLead(id) {
  const lead = allCrmLeads.find(entry => entry.id === id);
  if (!lead) return;
  expandedCustomerKeys.add(crmGroupKey(lead));
  let card = document.getElementById("crm-lead-" + id);
  if (!card) {
    // Clear filters only when the target is excluded by them.
    const fields = ["crm-stage-filter", "crm-assignee-filter", "crm-segment-filter", "crm-room-filter", "crm-repeat-filter"];
    const [stage, assignee, segment, room, repeat] = fields.map(field => document.getElementById(field).value);
    const count = calculateCrmCustomerHistory(allCrmLeads).get(crmCustomerKey(lead))?.count || 0;
    if ((stage && lead.stage !== stage) || (assignee && lead.assigneeEmail !== assignee) ||
        (segment && lead.segment !== segment) || (room && !getCrmRoomTypes(lead).includes(room)) ||
        (repeat && (repeat === "repeat" ? count < 2 : count !== 1))) {
      fields.forEach(field => { document.getElementById(field).value = ""; });
    }
    renderCrmList();
    card = document.getElementById("crm-lead-" + id);
  }
  if (!card) return;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  card.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "center" });
  card.classList.remove("crm-lead-highlight");
  // 重新觸發重複點擊同一筆時的動畫。
  void card.offsetWidth;
  card.classList.add("crm-lead-highlight");
  setTimeout(() => card.classList.remove("crm-lead-highlight"), 2000);
}

document.getElementById("crm-upcoming-list").addEventListener("click", event => {
  const button = event.target.closest(".crm-upcoming-entry");
  if (button) focusCrmLead(button.dataset.leadId);
});

function renderCrmList() {
  renderCrmKpis();
  renderCrmCharts();
  renderCrmUpcoming(allCrmLeads);
  renderCrmRoomReport(allCrmLeads);
  const list = document.getElementById("crm-list");
  const stage = document.getElementById("crm-stage-filter").value;
  const assignee = document.getElementById("crm-assignee-filter").value;
  const segment = document.getElementById("crm-segment-filter").value;
  const room = document.getElementById("crm-room-filter").value;
  const customerHistory = calculateCrmCustomerHistory(allCrmLeads);
  const repeat = document.getElementById("crm-repeat-filter").value;
  const repeatCustomers = [...customerHistory.values()].filter(customer => customer.count >= 2);
  const repeatRevenue = repeatCustomers.reduce((sum, customer) => sum + customer.wonAmount, 0);
  document.getElementById("crm-repeat-summary").textContent =
    "🔄 回頭客總數：" + repeatCustomers.length + " 位（累計貢獻 " + formatCrmMoney(repeatRevenue) + "）";
  const now = new Date();
  const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0")].join("-");
  const leads = allCrmLeads.filter(lead =>
    (!stage || lead.stage === stage) && (!assignee || lead.assigneeEmail === assignee) &&
    (!segment || lead.segment === segment) && (!room || getCrmRoomTypes(lead).includes(room)) &&
    (!repeat || (repeat === "repeat" ? (customerHistory.get(crmCustomerKey(lead))?.count || 0) >= 2
      : customerHistory.get(crmCustomerKey(lead))?.count === 1))
  ).sort((a, b) => {
    if (repeat !== "repeat") return compareCrmLeads(a, b);
    const keyA = crmCustomerKey(a), keyB = crmCustomerKey(b);
    if (keyA === keyB) return compareCrmLeads(a, b);
    const aHistory = customerHistory.get(keyA), bHistory = customerHistory.get(keyB);
    return (bHistory?.wonAmount || 0) - (aHistory?.wonAmount || 0) ||
      (bHistory?.count || 0) - (aHistory?.count || 0) || keyA.localeCompare(keyB, "zh-Hant");
  });
  list.replaceChildren();
  if (!leads.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "目前沒有符合條件的客戶";
    list.append(empty);
    return;
  }
  const customerGroups = buildCrmCustomerGroups(leads);
  if (repeat === "repeat") {
    customerGroups.sort((a, b) => b.totalDealAmount - a.totalDealAmount ||
      b.totalOrders - a.totalOrders || a.key.localeCompare(b.key, "zh-Hant"));
  }
  customerGroups.forEach(group => list.append(createCrmCustomerCard(group)));
}

function crmGroupKey(lead) {
  const name = crmCustomerKey(lead);
  return name ? "name:" + name : "unnamed:" + lead.id;
}

function crmOrderTime(lead) {
  return (toDate(lead.updatedAt) || toDate(lead.createdAt) || toDate(lead.followUpDate))?.getTime() || 0;
}

function buildCrmCustomerGroups(leads) {
  const groups = new Map();
  leads.forEach(lead => {
    const key = crmGroupKey(lead);
    if (!groups.has(key)) groups.set(key, { key, orders: [], totalOrders: 0, totalDealAmount: 0 });
    const group = groups.get(key);
    group.orders.push(lead);
    group.totalOrders++;
    if (lead.stage === "已成交") group.totalDealAmount += crmMoney(lead.dealAmount);
  });
  return [...groups.values()].map(group => {
    group.orders.sort((a, b) => crmOrderTime(b) - crmOrderTime(a) || String(a.id).localeCompare(String(b.id)));
    group.latestOrder = group.orders[0];
    return group;
  });
}

function createCrmCustomerCard(group) {
  const card = document.createElement("li");
  card.className = "crm-customer-card";
  const header = document.createElement("div");
  header.className = "crm-customer-header";
  const info = document.createElement("div");
  info.className = "crm-customer-info";
  const heading = document.createElement("div");
  heading.className = "task-title-row";
  const latest = group.latestOrder;
  const lead = { ...latest };
  for (const field of ["lineDisplayName", "realName", "contact", "segment", "assignee", "assigneeEmail", "lineUrl"]) {
    if (!lead[field]) lead[field] = group.orders.find(order => order[field])?.[field] || "";
  }
  const title = document.createElement("span");
  title.className = "task-title";
  const lineName = lead.lineDisplayName || "";
  const realName = lead.realName || "";
  title.textContent = lineName ? lineName + (realName && realName !== lineName ? "（" + realName + "）" : "") : realName || "未命名客戶";
  heading.append(title);
  const badge = text => {
    const span = document.createElement("span");
    span.className = "tag tag-repeat-customer";
    span.textContent = text;
    return span;
  };
  heading.append(badge("共 " + group.totalOrders + " 筆"));
  if (group.totalOrders >= 2) heading.append(badge("🔄 回頭客"));
  const meta = document.createElement("div");
  meta.className = "task-meta";
  meta.append(badge("累計成交 " + formatCrmMoney(group.totalDealAmount)),
    badge("最新階段：" + (latest.stage || "未設定")),
    badge("下次追蹤：" + (latest.followUpDate || "未設定")));
  info.append(heading, meta);
  const actions = document.createElement("div");
  actions.className = "crm-customer-actions";
  if (isAdmin(currentUser?.email)) {
    const add = document.createElement("button");
    add.type = "button";
    add.className = "ghost-btn";
    add.textContent = "➕ 新增訂購";
    add.addEventListener("click", () => startCrmRepeatBooking(lead));
    actions.append(add);
  }
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "ghost-btn crm-customer-toggle";
  const expanded = expandedCustomerKeys.has(group.key);
  toggle.textContent = expanded ? "收合 ▴" : "展開明細 ▾";
  toggle.setAttribute("aria-expanded", String(expanded));
  toggle.addEventListener("click", () => {
    if (expandedCustomerKeys.has(group.key)) expandedCustomerKeys.delete(group.key);
    else expandedCustomerKeys.add(group.key);
    renderCrmList();
    const current = [...document.querySelectorAll(".crm-customer-toggle")].find(el => el.dataset.customerKey === group.key);
    current?.focus();
  });
  toggle.dataset.customerKey = group.key;
  actions.append(toggle);
  header.append(info, actions);
  card.append(header);
  if (expanded) {
    const orders = document.createElement("ul");
    orders.className = "crm-order-list";
    group.orders.forEach((order, index) => orders.append(createCrmOrderCard(order, index + 1)));
    card.append(orders);
  }
  return card;
}

function createCrmOrderCard(lead, orderNumber) {
  const now = new Date();
  const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0")].join("-");
  const item = document.createElement("li");
  item.id = "crm-lead-" + lead.id;
  item.className = "task-item crm-item" + (lead.pinned ? " crm-pinned" : "");
  if (editingCrmId === lead.id && crmEditDraft && isAdmin(currentUser?.email)) {
    item.append(createCrmEditForm(lead));
    return item;
  }
  const content = document.createElement("div");
  content.className = "task-content";
  const heading = document.createElement("div");
  heading.className = "task-title-row";
  const title = document.createElement("span");
  title.className = "task-title";
  title.textContent = "#" + orderNumber + " · " + (lead.realName || lead.lineDisplayName || "未命名訂購");
  heading.append(title);
  const tag = (text, className) => {
    const span = document.createElement("span");
    span.className = "tag " + className;
    span.textContent = text;
    return span;
  };
  heading.append(tag(lead.stage, "tag-dept"));
  if (lead.pinned) heading.append(tag("📌 已釘選", "tag-pin"));
  if (!isCrmClosed(lead) && lead.followUpDate && lead.followUpDate <= today)
    heading.append(tag("⏰ 今日到期", "tag-reminder"));
  const meta = document.createElement("div");
  meta.className = "task-meta";
  meta.append(tag(lead.segment || "未分類", "tag-dept"), tag(lead.followUpDate || "未設定日期", "tag-date"),
    tag("報價 " + formatCrmMoney(crmQuotedAmount(lead)), "tag-once"),
    tag("成交 " + formatCrmMoney(lead.dealAmount), "tag-date"));
  getCrmRoomTypes(lead).forEach(roomType => meta.append(tag("🏠 " + crmRoomShortName(roomType), "tag-room")));
  const lastFive = lead.transferLast5 || lead.bankLast5 || lead.paymentLast5 || "";
  const verified = lead.paymentVerified ?? lead.paymentChecked ?? lead.isPaymentVerified;
  const paymentStatus = lead.paymentStatus || lead.bankCheckStatus ||
    (verified === true ? "已查帳" : verified === false ? "未查帳" : "未記錄");
  meta.append(tag("匯款後五碼 " + (lastFive || "未提供"), "tag-dept"),
    tag("查帳 " + paymentStatus, "tag-dept"));
  const details = document.createElement("p");
  details.className = "crm-details";
  details.textContent = [lead.assignee && "負責人 " + lead.assignee, lead.contact,
    lead.stage === "未成交" && lead.lostReason && "未成交原因：" + lead.lostReason,
    lead.stage === "未成交" && lead.lostReasonNote].filter(Boolean).join("\n");
  content.append(heading, meta);
  if (details.textContent) content.append(details);
  const note = String(lead.noteSummary || "");
  if (note.trim()) {
    const block = document.createElement("div");
    block.className = "crm-note-block";
    block.dataset.leadId = lead.id;
    const preview = document.createElement("p");
    preview.id = "crm-note-" + lead.id;
    const expandable = note.length > 60 || /[\r\n]/.test(note);
    const expanded = expandable && expandedCrmNotes.has(lead.id);
    preview.className = "crm-note-preview" + (expanded ? "" : " is-collapsed");
    preview.textContent = note;
    block.append(preview);
    if (expandable) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "crm-note-toggle";
      toggle.textContent = expanded ? "收合 ▴" : "展開全文 ▾";
      toggle.setAttribute("aria-expanded", String(expanded));
      toggle.setAttribute("aria-controls", preview.id);
      block.append(toggle);
    }
    content.append(block);
  }
  if (lead.lineUrl && /^https?:\/\//i.test(lead.lineUrl)) {
    const link = document.createElement("a");
    link.className = "ghost-btn crm-link";
    link.href = lead.lineUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "開 LINE";
    content.append(link);
  }
  item.append(content);
  if (isAdmin(currentUser?.email)) {
    const actions = document.createElement("div");
    actions.className = "row-actions";
    const action = (text, label, fn) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "icon-btn";
      button.textContent = text;
      button.title = label;
      button.setAttribute("aria-label", label);
      button.addEventListener("click", fn);
      actions.append(button);
    };
    action("➕", "新增下次預約 / 回購", () => startCrmRepeatBooking(lead));
    action("📌", lead.pinned ? "取消釘選" : "釘選", () => toggleCrmPin(lead));
    action("✏️", "編輯", () => startCrmEdit(lead));
    if (lead.stage !== "已成交") action("✅", "標記已成交", () => markCrmWon(lead.id));
    action("🗑", "刪除", () => deleteCrmLead(lead.id));
    item.append(actions);
  }
  return item;
}

async function toggleCrmPin(lead) {
  if (!isAdmin(currentUser?.email)) return;
  try {
    await updateDoc(doc(db, "crm_leads", lead.id), { pinned: !lead.pinned, updatedAt: serverTimestamp() });
  } catch (error) {
    alert("更新釘選失敗，請稍後再試。");
    console.error(error);
  }
}

async function markCrmWon(id) {
  if (!isAdmin(currentUser?.email)) return;
  try {
    await updateDoc(doc(db, "crm_leads", id), {
      stage: "已成交", lostReason: "", lostReasonNote: "", updatedAt: serverTimestamp()
    });
  } catch (error) {
    alert("更新客戶失敗，請稍後再試。");
    console.error(error);
  }
}

async function deleteCrmLead(id) {
  if (!isAdmin(currentUser?.email) || !confirm("確定刪除此筆客戶追蹤？")) return;
  try {
    await deleteDoc(doc(db, "crm_leads", id));
  } catch (error) {
    alert("刪除客戶失敗，請稍後再試。");
    console.error(error);
  }
}
