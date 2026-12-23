"use strict";
const $ = (id) => document.getElementById(id),
  root = $("root"),
  panel = $("panel"),
  drawer = $("drawer"),
  roles = { owner: "群主", admin: "管理员", member: "成员" };
let S,
  room = 0,
  epoch = 0,
  timer,
  back,
  loaded = "",
  outbox = new Map(),
  drafts = {},
  selections = new Map(),
  refDrafts = new Map(),
  catalogCache = new Map(),
  generating = new Map(),
  referenceFile = null,
  toastTimer,
  mentionMatches = [],
  mentionIndex = 0,
  mentionRange = null;
function el(p, t, s = "", cls = "") {
  const e = document.createElement(t);
  e.className = cls;
  e.textContent = s;
  p.append(e);
  return e;
}
function div(p, cls = "", s = "") {
  return el(p, "div", s, cls);
}
function btn(p, s, f, cls = "") {
  const b = el(p, "button", s, cls);
  b.type = "button";
  b.onclick = async () => {
    b.disabled = true;
    try {
      await f();
    } catch (e) {
      toast(e.message);
    } finally {
      b.disabled = b.id === "send" && isBusy();
    }
  };
  return b;
}
function toast(t) {
  clearTimeout(toastTimer);
  const n = $(drawer.open ? "dialogTip" : "tip");
  n.textContent = t;
  toastTimer = setTimeout(() => (n.textContent = ""), 4600);
}
function input(p, label, value = "", placeholder = "", tag = "input") {
  const l = el(p, "label", label);
  const n = el(p, tag);
  n.value = value;
  n.placeholder = placeholder;
  n.id = crypto.randomUUID();
  l.htmlFor = n.id;
  return n;
}
function check(p, title, on) {
  const label = el(p, "label", "", "check");
  const v = el(label, "input");
  v.type = "checkbox";
  v.checked = !!on;
  label.append(" " + title);
  return v;
}
function face(p, name, cls = "", tag = "", avatar = "") {
  const v = el(p, "span", avatar ? "" : name.slice(0, 2), "face " + cls);
  if (avatar) {
    const image = el(v, "img");
    image.onerror = () => image.replaceWith(document.createTextNode(name.slice(0, 2)));
    image.src = "/team/avatar?id=" + encodeURIComponent(avatar.id) + "&v=" + encodeURIComponent(avatar.version);
    image.alt = "";
    image.loading = "lazy";
    image.draggable = false;
  }
  if (tag) el(v, "span", tag, "badge");
  return v;
}
function brand(p) {
  const r = div(p, "brand");
  el(r, "span", "✦", "logo");
  r.append("星群");
  el(r, "span", "AI 协作空间", "sub");
}
function modal(title, prev) {
  drawer.classList.remove("editor");
  back = prev;
  $("heading").textContent = title;
  $("back").hidden = !prev;
  panel.replaceChildren();
  $("dialogTip").textContent = "";
  if (!drawer.open) drawer.showModal();
  drawer.scrollTop = 0;
}
$("back").onclick = () => back?.();
$("close").onclick = () => drawer.close();
function card(title) {
  const c = div(panel, "card");
  if (title) el(c, "h3", title);
  return c;
}
function line(c, title, hint) {
  const r = div(c, "line");
  const l = div(r, "grow person");
  el(l, "b", title);
  if (hint) el(l, "small", hint);
  return r;
}
function section(t) {
  div(panel, "section", t);
}
function label(m) {
  return m.alias || m.name;
}
function manager() {
  return S.group?.role === "owner" || S.group?.role === "admin";
}
async function api(op, x = {}) {
  const session = outbox;
  const res = await fetch("/team/api", {
    method: "POST",
    headers: { "X-Team": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ op, room, ...x }),
  });
  if (!res.ok) throw Error("连接失败，请刷新后核对结果");
  const d = await res.json();
  if (d.error) throw Object.assign(Error(d.error), { rejected: d.rejected === true });
  if (session !== outbox) throw Error("会话已变更");
  if (d.login && op !== "state") {
    auth(false);
    throw Error("请重新登录");
  }
  return d;
}
function auth(reg) {
  panel.replaceChildren();
  clearTimeout(timer);
  epoch++;
  outbox = new Map();
  selections.clear(); generating.clear(); refDrafts.clear(); catalogCache.clear();
  room = 0;
  S = null;
  referenceFile = null;
  drafts = {};
  loaded = "";
  drawer.close();
  root.replaceChildren();
  const f = el(div(root, "screen"), "form", "", "login");
  brand(f);
  el(f, "h1", reg ? "创建你的账号" : "登录星群");
  el(
    f,
    "small",
    reg
      ? "用账号添加好友，在群里一起做项目。"
      : "星群让你和 AI 私聊、看图、分析视频，也能邀请好友和 AI 员工一起做项目。先在设置中连接模型，再创建 AI 员工。",
  );
  const name = reg ? input(f, "显示名称", "", "同事看到的名字") : null;
  const handle = input(f, "账号", "", "3–24 位字母、数字或下划线"),
    pw = input(f, "密码", "", "至少 8 位");
  pw.type = "password";
  pw.autocomplete = reg ? "new-password" : "current-password";
  handle.autocomplete = "username";
  const error = div(f, "status");
  const submit = el(f, "button", reg ? "注册并进入" : "登录", "primary");
  btn(f, reg ? "已有账号，登录" : "注册新账号", () => auth(!reg), "link");
  f.onsubmit = async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      await api(reg ? "register" : "login", {
        name: name?.value,
        handle: handle.value,
        password: pw.value,
      });
      await refresh();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  };
}
function scheduleSync() {
  clearTimeout(timer);
  const busy = generating.has(room) || outbox.get(room)?.busy || S?.activity?.length;
  timer = setTimeout(refresh, busy ? 850 : 2600);
}
let changingRoom = false;
async function refresh(requested = room) {
  changingRoom = requested !== room;
  clearTimeout(timer);
  const ticket = ++epoch;
  try {
    const next = await api("state", { room: requested });
    if (ticket !== epoch) return;
    if (next.login) return auth(false);
    if (S && next.me.id !== S.me.id) {
      outbox = new Map();
      selections.clear(); generating.clear(); refDrafts.clear(); catalogCache.clear();
      drafts = {};
      drawer.close();
      root.replaceChildren();
      S = null;
    }
    const change = !S || next.group?.id !== S.group?.id;
    if (change) {
      drawer.close();
      loaded = "";
      if ($("draft")) $("draft").value = "";
    }
    if (S) {
      const retained = new Set([...next.groups, ...(next.hiddenChats || [])].map(g => g.id));
      for (const old of [...S.groups, ...(S.hiddenChats || [])]) {
        if (!retained.has(old.id)) { delete drafts[old.id]; outbox.delete(old.id); selections.delete(old.id); generating.delete(old.id); refDrafts.delete(old.id); }
      }
    }
    S = next;
    room = S.group?.id || 0;
    if (!room && S.groups.length) {
      room = S.groups[0].id;
      return refresh();
    }
    if (!$("shell")) layout();
    render(change);
    $("sync").removeAttribute("data-off");
    $("sync").textContent = "已连接";
  } catch (e) {
    if ($("sync")) {
      $("sync").setAttribute("data-off", "");
      $("sync").textContent = "正在重连";
    } else toast(e.message);
  } finally {
    if (ticket === epoch) { changingRoom = false; scheduleSync(); }
  }
}
async function write(op, data = {}, after) {
  const before = room;
  const result = await api(op, data);
  if (room !== before) return;
  const destination =
    op === "create" || (op === "respond" && data.accept)
      ? result.room
      : op === "leave"
        ? 0
        : room;
  drawer.close();
  await refresh(destination);
  if (after) after();
}
const paths = {
  gear: "M3 6h5m4 0h9M3 12h10m4 0h4M3 18h4m4 0h10M12 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M11 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  compose:
    "M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M16 5l3 3M10 11l8-8a2.12 2.12 0 0 1 3 3l-8 8-4 1z",
  search: "M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0",
  people:
    "M14 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M2 20v-1a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v1M17 4a4 4 0 0 1 0 8M19 14q4 1 3 6",
  chat: "M21 12a9 9 0 0 1-13 8l-5 1 1-5a9 9 0 1 1 17-4",
  model: "M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10",
  add: "M12 5v14M5 12h14",
  menu: "M3 6h18M3 12h18M3 18h18",
  attach:
    "M20 11 11 20a6 6 0 0 1-8-9l9-9a4.5 4.5 0 0 1 6 7l-9 9a2.5 2.5 0 0 1-3-4l8-8",
  image:
    "M3 5q0-2 2-2h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2zM3 17l5-5 4 4 4-5 5 6M14 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0",
  film: "M2 6q0-2 2-2h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2zM10 8l6 4-6 4z",
  send: "M12 20V4M5 11l7-7 7 7",
  down: "M7 10l5 5 5-5",
  close: "M6 6l12 12M18 6 6 18",
  contact:
    "M5 2h13q2 0 2 2v16q0 2-2 2H5zM3 7h3M3 12h3M3 17h3M15 9a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M9 17q3.5-6 7 0",
};
function icon(parent, key) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [k, v] of Object.entries({
    viewBox: "0 0 24 24",
    width: 18,
    height: 18,
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 1.8,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  }))
    svg.setAttribute(k, v);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", paths[key]);
  svg.append(path);
  parent.prepend(svg);
  return svg;
}
function action(parent, title, key, fn, cls = "") {
  const b = btn(parent, title, fn, "action " + cls);
  icon(b, key);
  return b;
}
function symbol(parent, title, key, fn, cls = "") {
  const b = action(parent, "", key, fn, cls);
  b.title = title;
  b.setAttribute("aria-label", title);
  return b;
}
function layout() {
  root.replaceChildren();
  const shell = div(root, "app");
  shell.id = "shell";
  const side = el(shell, "aside");
  const bar = div(side, "row");
  brand(bar);
  symbol(
    bar,
    "返回对话",
    "close",
    () => shell.classList.remove("list"),
    "mobile",
  );
  action(side, "新建群聊", "people", newGroup, "primary newchat").id =
    "newGroup";
  const search = div(side, "search row");
  icon(search, "search");
  const filter = el(search, "input");
  filter.type = "search";
  filter.id = "filter";
  filter.placeholder = "搜索员工、对话和群聊";
  filter.setAttribute("aria-label", filter.placeholder);
  filter.oninput = renderRooms;
  div(side).id = "rooms";
  const footer = div(side, "sidefoot");
  const book = action(footer, "通讯录", "contact", contacts);
  book.id = "contacts";
  el(book, "span", "", "dot").id = "requests";
  action(footer, "设置", "gear", preferences).id = "preferences";
  const me = btn(footer, "", account, "row");
  me.id = "profile";
  face(me, S.me.name);
  const user = div(me, "grow");
  el(user, "b", "", "ell").id = "display";
  el(user, "small", "@" + S.me.handle, "ell");
  el(me, "span", "···");
  const main = el(shell, "main");
  const header = el(main, "header", "", "row");
  symbol(
    header,
    "打开侧栏",
    "menu",
    () => shell.classList.add("list"),
    "mobile",
  );
  const info = div(header, "grow");
  el(info, "h2", "", "ell").id = "title";
  el(info, "small", "", "ell").id = "info";
  el(header, "small").id = "sync";
  btn(header, "任务", tasks, "menuBtn").id = "tasks";
  btn(header, "群员工", agents, "menuBtn").id = "agents";
  btn(header, "新对话", () => startChat(S.bots[0], true), "menuBtn").id =
    "newChat";
  btn(header, "群设置", settings, "menuBtn").id = "settings";
  div(main, "notice").id = "notice";
  div(main, "feed").id = "feed";
  const f = div(main, "compose");
  f.id = "compose";
  div(f).id = "mentions";
  const file = el(f, "input");
  file.type = "file";
  file.hidden = true;
  file.id = "media";
  file.accept = ".jpg,.jpeg,.png,.mp4";
  const chosen = btn(
    f,
    "",
    () => {
      referenceFile = null;
      file.value = "";
      chosen.hidden = true;
    },
    "link",
  );
  chosen.id = "chosen";
  chosen.hidden = true;
  function changed() {
    referenceFile = null;
    const a = file.files[0];
    if (a && (!/\.(png|jpe?g|mp4)$/i.test(a.name) || a.size > 33554432)) {
      file.value = "";
      toast("请选择 32 MB 以内的 JPG、PNG 或 MP4");
    }
    chosen.hidden = !file.files.length;
    chosen.textContent = (a?.name || "") + "  ×";
  }
  file.onchange = changed;
  const refs=el(f,'input');refs.id='refFiles';refs.type='file';refs.accept='image/png,image/jpeg';refs.hidden=true;
  refs.onchange=()=>{const files=Array.from(refs.files);refs.value='';if(files.length)addReferences(files);};
  const tray=div(f);tray.id='refTray';tray.hidden=true;tray.setAttribute('aria-live','polite');
  const t = el(f, "textarea");
  t.id = "draft";
  t.rows = 2;
  t.setAttribute("aria-label", "消息");
  t.setAttribute("aria-autocomplete", "list");
  t.setAttribute("aria-controls", "mentionList");
  t.setAttribute("aria-haspopup", "listbox");
  let composing = false;
  t.addEventListener("compositionstart", () => {
    composing = true;
    closeMentions();
  });
  t.addEventListener("compositionend", () => {
    composing = false;
    if (document.activeElement === t) suggest();
  });
  t.oninput = (e) => {
    drafts[room] = t.value;
    resizeDraft();
    if (!composing && !e?.isComposing) suggest();
  };
  t.onclick = () => { if (!composing) suggest(); };
  t.onkeyup = (e) => {
    if (!composing && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) suggest();
  };
  $("mentions").onpointerdown = (e) => { if (e.target.closest(".candidate")) e.preventDefault(); };
  t.onblur = () => { closeMentions(); };
  t.onselect = () => { if (!composing && t.selectionStart !== t.selectionEnd) closeMentions(); };
  $("mentions").onmousedown = (e) => e.preventDefault();
  function attach(files) {
    if (!files.length) return;
    if (selections.get(room)?.image) return addReferences(Array.from(files));
    if (selections.get(room)?.native) return toast('视频技能请按要求填写首帧，不接收聊天附件');
    if (files.length !== 1) return toast('普通聊天一次接收一个附件；多图生图请先选 Skill 和支持参考图的型号');
    const data = new DataTransfer();
    data.items.add(files[0]);
    file.files = data.files;
    changed();
  }
  t.onpaste = (e) => {
    if (e.clipboardData.files.length) {
      e.preventDefault();
      attach(e.clipboardData.files);
    }
  };
  f.ondragover = (e) => {
    e.preventDefault();
    f.classList.add("drag");
  };
  f.ondragleave = () => f.classList.remove("drag");
  f.ondrop = (e) => {
    e.preventDefault();
    f.classList.remove("drag");
    attach(e.dataTransfer.files);
  };
  t.onkeydown = (e) => {
    if (composing || e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape" && $("mentions").children.length) {
      e.preventDefault();
      closeMentions();
      return;
    }
    if ($("mentions").children.length && ["ArrowDown", "ArrowUp"].includes(e.key)) {
      e.preventDefault();
      selectMention(mentionIndex + (e.key === "ArrowDown" ? 1 : -1));
      return;
    }
    if ($("mentions").children.length && e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      const option = mentionMatches[mentionIndex];
      e.preventDefault();
      if (!option) return closeMentions();
      if (option) {
        mention(label(option), mentionRange);
        return;
      }
    }
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.isComposing &&
      (S.preferences.shortcut === "enter" || e.ctrlKey || e.metaKey)
    ) {
      e.preventDefault();
      $("send").click();
    }
  };
  const row = div(f, "row controls");
  const upload = action(
    row,
    "图片 / 视频",
    "attach",
    () => (selections.get(room)?.image ? refs : file).click(),
    "attach",
  );
  upload.id='mediaPick';
  upload.title = "点击选择、粘贴或拖入 JPG、PNG、MP4，最多 32 MB";
  const tools = div(row, "row");
  tools.id = "tools";
  btn(tools, "@ 成员", () => suggest(true));
  btn(tools, "群工作区", assets).id = "workspace";
  btn(tools, "邀请好友", invite).id = "invite";
  const model = btn(row, "", () => agent(S.bots[0]), "row");
  model.id = "modelChip";
  el(model, "span", "", "ell").id = "currentModel";
  model.append(icon(model, "down"));
  const pick = btn(row,"Skill",openSkills);
  pick.id="skillPick";
  pick.append(icon(pick,"down"));
  pick.setAttribute("aria-controls","skillMenu");
  pick.setAttribute("aria-expanded","false");
  const menu=div(f);menu.id="skillMenu";menu.popover="auto";
  menu.ontoggle=()=>pick.setAttribute("aria-expanded",String(menu.matches(":popover-open")));
  const skillBar=div(f);skillBar.id="skillBar";f.insertBefore(skillBar,tray);
  const quote=div(f);quote.id="skillQuote";quote.setAttribute("aria-live","polite");f.insertBefore(quote,row);
  f.addEventListener("input",invalidateQuote);
  el(row, "small", "", "grow").id = "working";
  symbol(row, "发送", "send", send, "primary").id = "send";
  const foot = div(main, "footnote");
  foot.id = "footnote";
  foot.textContent = "可粘贴抖音分享链接，或上传 JPG、PNG、MP4（最多 32 MB）";
}
function resizeDraft() {
  const t = $("draft");
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight, window.innerHeight * 0.22) + "px";
}
let groupSig = "";
function renderRooms() {
  const p = $("rooms"),
    term = $("filter").value.trim().toLowerCase();
  const stamp = JSON.stringify([
    room,
    term,
    S.groups.map((g) => [
      g.id,
      g.name,
      g.unread,
      g.muted,
      g.pin,
      g.agent,
      g.recent,
    ]),
    S.library.map((a) => [a.id, a.name, a.revision]),
    S.profiles.map((m) => m.revision),
  ]);
  if (p.children.length && stamp === groupSig) return;
  groupSig = stamp;
  const scroll = p.scrollTop;
  p.replaceChildren();
  const matches = (t) => t.toLowerCase().includes(term);
  function open(g, child = false) {
    const b = action(
      p,
      "",
      child ? "chat" : "people",
      async () => {
        $("shell").classList.remove("list");
        await refresh(g.id);
      },
      "room " + (child ? "thread " : "") + (room === g.id ? "active" : ""),
    );
    el(b, "span", g.name, "ell grow");
    b.title = g.name;
    if (g.pin) el(b, "small", "置顶");
    if (g.unread && !g.muted) el(b, "span", g.unread, "dot");
  }
  const groups = S.groups.filter((g) => !g.personal && matches(g.name));
  div(p, "sectionTitle", "群聊");
  groups.forEach((g) => open(g));
  if (!groups.length)
    el(p, "small", term ? "无匹配群聊" : "和员工、好友一起做项目", "sideHint");
  const heading = div(p, "row sectionTitle");
  el(heading, "span", "我的 AI 员工", "grow");
  symbol(heading, "添加员工", "add", () => agent(), "newGroup").id = "addStaff";
  for (const a of S.library) {
    const chats = S.groups.filter(
      (g) =>
        g.personal && g.agent === a.id && (matches(a.name) || matches(g.name)),
    );
    if (!matches(a.name) && !chats.length) continue;
    const row = div(
      p,
      "staffRow row" + (S.group?.agent === a.id ? " chosenStaff" : ""),
    );
    const b = btn(row, "", () => startChat(a), "row grow staffName");
    face(b, a.name, "ai", "", a.avatar);
    el(b, "span", a.name, "ell grow");
    b.title = a.bio;
    symbol(row, "编辑 " + a.name, "compose", () => agent(a), "editStaff");
    chats
      .filter((g) => g.recent || room === g.id || drafts[g.id])
      .forEach((g) => open(g, true));
  }
  if (!S.library.length)
    el(p, "small", "创建员工后，点击名字开始单聊", "sideHint");
  const archive = S.groups.filter(
    (g) =>
      g.personal &&
      !S.library.some((a) => a.id === g.agent) &&
      g.recent &&
      matches(g.name),
  );
  if (archive.length) {
    div(p, "sectionTitle", "历史对话");
    archive.forEach((g) => open(g, true));
  }
  p.scrollTop = scroll;
}
function welcome(feed) {
  const intro = div(feed, "welcome"),
    a = S.bots?.[0];
  if (!a) {
    div(intro, "star", "✦");
    el(
      intro,
      "h2",
      S.library.length
        ? "和谁一起工作？"
        : S.profiles.length
          ? "创建你的第一位 AI 员工"
          : "先连接你的模型",
    );
    el(
      intro,
      "p",
      "在设置中添加模型，创建员工后可以单聊，或邀请多位员工和好友一起协作。",
    );
    const opts = div(intro, "suggestions");
    for (const a of S.library.slice(0, 4))
      action(opts, a.name, "chat", () => startChat(a));
    if (S.profiles.some((x) => x.enabled))
      action(opts, "新建 AI 员工", "add", () => agent(), "primary");
    else action(opts, "配置自定义模型", "model", modelList, "primary");
    return;
  }
  face(intro, a.name, "ai heroFace", "", a.avatar);
  el(intro, "h2", a.name);
  el(intro, "p", a.bio);
  if (!a.usable) {
    action(intro, "编辑员工", "model", () => agent(a), "primary");
    return;
  }
  const options = div(intro, "suggestions");
  for (const [text, key, example, media] of [
    [
      "拆解视频",
      "film",
      "请按时间拆解镜头，描述动作、表情变化和背景细节，标明看不清的部分。",
      true,
    ],
    [
      "分析图片",
      "image",
      "请分析这张图片的主体、构图和光线，给我三条具体的优化建议。",
      true,
    ],
    [
      "整理思路",
      "compose",
      "帮我把下面的想法拆成可执行的步骤，列出优先级和需要确认的问题。\n",
      false,
    ],
  ])
    action(options, text, key, () => {
      const t = $("draft");
      if (!t.value.trim()) {
        t.value = example;
        t.oninput();
      }
      t.focus();
      if (media) {
        const s=selections.get(room);
        if(s?.image && !$('refFiles').disabled)$('refFiles').click();
        else if(s?.native)toast('当前技能暂不能添加图片，请核对所选型号和数量');
        else $('media').click();
      }
    });
}
function isBusy() {
  return generating.has(room) || !!outbox.get(room)?.busy || !!S?.activity?.some(a => a.uid === S.me.id);
}
// Chat shows the work being done; transport and model details stay in the service.
function workLabel(stage) {
  if (stage === "正在解析抖音分享链接") return "正在打开抖音链接";
  if (stage === "正在获取抖音视频") return "正在下载抖音视频";
  if (stage === "正在检查视频能否播放" || stage === "正在按时间顺序提取画面")
    return "正在读取视频画面";
  if (stage === "正在提交原视频和采样画面" || stage === "正在提交原视频并等待分析结果" ||
      /^正在分析 [0-9]+ 帧画面$/.test(stage)) return "正在分析视频内容";
  if (stage === "正在等待模型回复") return "正在思考如何回复";
  if (stage === "等待服务器接收消息") return "正在接收消息";
  return stage;
}
function chatBody(message) {
  if (message.kind === "person" && message.nonce)
    return message.body.replace(/\n已获取抖音视频 · ([0-9.]+) 秒 · [0-9]{12,22}$/, "\n抖音视频已下载 · $1 秒");
  if (message.kind === "bot")
    return message.body.replace(/^已提交原视频(?:及 [0-9]+ 张采样画面)?\r?\n/, "");
  return message.body;
}
function showActivity(feed, item) {
  const row = div(feed, "row message bot activity");
  row.setAttribute("role", "status");
  const employee = S.bots.find(b => b.agent === item.agent);
  face(row, item.name, "ai", "AI", employee?.avatar);
  const details = el(row, "section");
  el(details, "small", item.name + (item.total > 1 ? `　接力 ${item.index}/${item.total}` : ""));
  div(details, "stage", workLabel(item.stage) + "…");
}
function restoreDraft(turn) {
  if (turn !== outbox.get(room)) return;
  if ($("draft").value || $("media").files.length || referenceFile || selections.has(room))
    return toast("请先保存当前草稿，再恢复未发送的消息");
  if(turn.skill)selections.set(room,turn.skill);
  $("draft").value = drafts[room] = turn.raw;
  if (turn.asset) {
    referenceFile = { room, id: turn.asset, name: turn.filename };
    $("chosen").hidden = false;
    $("chosen").textContent = turn.filename + "  ×";
  } else if (turn.file) {
    const files = new DataTransfer();
    files.items.add(turn.file);
    $("media").files = files.files;
    $("media").onchange();
  }
  outbox.delete(room);
  resizeDraft();
  render(false);
  $("draft").focus();
}
function generatedFile(parent,id) {
  const file=S.assets.find(a=>a.id===id),rid=room;
  if (!file) return;
  btn(parent,"查看作品",async()=>{
    const data=await api("download",{room:rid,target:id});
    if (room!==rid) return;
    modal(file.name);const box=card();
    const preview=el(box,data.mime==="video/mp4"?"video":"img");
    preview.controls=true;preview.style.cssText="width:100%;max-height:54vh;object-fit:contain";
    preview.src="data:"+data.mime+";base64,"+data.data;
    btn(box,"下载原文件",()=>{const a=document.createElement("a");a.href=preview.src;a.download=data.name;a.click();},"primary wide");
  },"link");
}
function receiptActions(box,o,rid,settings=false){
  if(o.code!=='nano-banana')return;
  const session=outbox;
  const detail=(text)=>{const line=el(box,'p',text);line.style.overflowWrap='anywhere';return line;};
  if(o.request_id)detail('智创请求号：'+o.request_id);
  if(o.status==='结果待核对'){
    detail((o.http?'HTTP '+o.http+' · ':'')+(o.reason||'旧订单未保存具体回执，无法判断在哪一步中断。'));
    detail('图片未交付，可能已扣费。不会自动重发。');
    if(o.recoverable && rid)btn(box,'从原回执恢复',async()=>{
      const result=await api('skill_recover',{room:rid,target:o.id});
      if(session!==outbox)return;
      toast(result.status==='已交付'?'已恢复到原会话，没有重新下单':'暂未取回图片，已保留回执，没有重新下单');
      await refresh();if(settings && drawer.open && box.isConnected)await skillReceipts();
    },'link');
  }
  if(rid && ['结果待核对','已交付','本人已核账'].includes(o.status)){
    btn(box,'只查智创账单',async()=>{
      const reply=await api('skill_bill',{room:rid,target:o.id});
      if(session!==outbox || !box.isConnected)return;
      modal('智创账单 · #'+o.id,settings?()=>skillReceipts():undefined);
      const body=card(reply.match==='exact'?'请求号与型号一致':reply.match==='candidate'?'同型号、时间和耗时吻合（候选）':'未能唯一匹配');
      body.style.overflowWrap='anywhere';
      if(reply.match==='none')el(body,'p','未匹配不代表未扣款，请到智创核实，勿直接登记为 0 元。');
      else{
        el(body,'p',`智创消费记录 ¥${reply.yuan} · ${o.model}`);
        el(body,'p','智创请求号：'+reply.request_id);
        if(reply.match==='candidate')el(body,'p','星群未留存原请求号，本记录只供比对，不会自动核销。');
        if(!o.asset)el(body,'p','消费记录不是图片。未收到作品时，请将请求号提交智创客服，申请找回图片或核查退款。');
      }
      el(body,'small','本次只查询账单，不生成、不扣费、不关闭原单。');
    },'link');
  }
}
function skillActions(parent,m) {
  if(m.kind!=="bot" || m.uid!==S.me.id) return;
  const order=S.orders?.find(x=>x.source===m.id);
  if(order) {
    const box=div(parent,"skillOrder");
    el(box,"b",`生成单 #${order.id} · ${order.status}`);
    el(box,"small",`${order.model} · ${order.refCount?order.refCount+' 张参考图 · ':''}预估上限 ¥${(order.amount/100).toFixed(2)}，非实扣`);
    if(order.remote) el(box,"small","订单号："+order.remote);
    if(order.asset) generatedFile(box,order.asset);
    const rid=room;
    btn(box,'查看提示词',async()=>{
      const {prompt}=await api('skill_prompt',{room:rid,target:order.id});
      if(room!==rid || !box.isConnected)return;
      modal('原始提示词 · #'+order.id);
      const text=input(card(order.model),'本单提示词（仅本人可见）',prompt,'','textarea');
      text.readOnly=true;text.style.height='44vh';
      btn(panel,'带回输入框',()=>{
        if($('draft').value.trim() || selections.has(room) || $('media').files.length || referenceFile)return toast('请先保留当前草稿或清空输入框');
        const bot=S.bots.find(b=>b.agent===order.agent && b.mine);
        $('draft').value=drafts[room]=(!S.group.personal && bot?'@'+bot.name+' ':'')+prompt;
        drawer.close();resizeDraft();$('draft').focus();openSkills();
      },'primary');
    },'link');
    if(order.status==="待查原单") btn(box,"继续查询原单",()=>write("skill_resume",{target:order.id}),"link");
    receiptActions(box,order,rid);
    if(["结果待核对","失败待核账"].includes(order.status) && order.code!=='nano-banana') el(box,"p","请核对智创聚合订单和账单，不会自动重发。");
    return;
  }
  const staff=S.library.find(a=>a.id===m.agent);
  if(!staff || !S.bots.some(b=>b.agent===staff.id && b.mine && b.usable)) return;
  const choices=S.skillbook.filter(x=>x.native && x.enabled && staff.skills.includes(x.code));
  if(!choices.length || m.body.startsWith("已生成 ") || m.body.startsWith("调用未完成")) return;
  const draft=S.skillDrafts?.find(x=>x.message===m.id && choices.some(c=>c.code===x.code));
  const row=div(parent,"row");
  btn(row,draft?"查看生成单 · "+choices.find(x=>x.code===draft.code).title:"使用生成技能",()=>orderEditor(m,choices,draft),draft?"primary":"link");
}
// An explicit skill belongs to one unsent draft, never to the next turn.
function mentionedNames(text) {
  return [...new Set(Array.from(text.matchAll(/[@＠]([\p{L}\p{N}_-]+)(?=$|[\s，。,:：、；;！？!?])/gu),m=>m[1]))];
}
function skillChoices(bot) {
  if(!bot?.mine || !bot.usable || !(S.group.personal || manager())) return [];
  const staff=S.library.find(a=>a.id===bot.agent);
  if(!staff) return [];
  const review=['审核员','审片员'].includes(bot.name) || staff.skills.includes('独立审片');
  const choices=S.skillbook.filter(x=>x.enabled && staff.skills.includes(x.code) && !(review && x.native));
  return choices.concat(staff.skills.filter(k=>Object.hasOwn(S.skills,k)).map(code=>({code,title:code})));
}
function skillStamp(bot,native) {
  const p=native && S.profiles.find(x=>x.id===S.skillProfile && x.enabled);
  return native ? [bot.revision,S.skillProfile,p?.revision] : [bot.revision];
}
function validSkill(s) {
  const bot=S.bots.find(b=>b.agent===s.agent);
  return skillChoices(bot).some(x=>x.code===s.code && x.revision===s.revision) &&
    JSON.stringify(skillStamp(bot,s.native))===JSON.stringify(s.selection);
}
function openSkills() {
  closeMentions();
  const menu=$('skillMenu'),pick=$('skillPick'),t=$('draft'),solo=S.group.personal;
  if(menu.matches(':popover-open')) return menu.hidePopover();
  const names=solo?[]:mentionedNames(t.value), tagged=S.bots.filter(b=>names.includes(b.name));
  const bots=names.length?tagged:S.bots.filter(b=>b.mine && b.usable);
  menu.replaceChildren();
  const head=div(menu,'skillHead');
  el(head,'b',bots.length===1?bots[0].name+'的技能':'选择员工和技能');
  const manage=(title,run)=>btn(head,title,()=>{menu.hidePopover();return run();},'link');
  manage('管理技能',skillLibrary);
  if(!S.bots.length && !solo && manager()) manage('添加 AI 员工',pickStaff);
  let count=0;
  if(names.length>1) el(menu,'p','请只 @ 一名 AI 员工后再选择技能。');
  else for(const b of bots){
    const choices=skillChoices(b);
    if(!choices.length) continue;
    const group=x=>!x.native?'guide':['mj','nano-banana'].includes(x.code)?'image':'video';
    for(const [kind,label] of [['image','图片生成'],['video','视频生成'],['guide','工作技能']]){
      const list=choices.filter(x=>group(x)===kind);
      if(!list.length) continue;
      div(menu,'category',(bots.length>1?'@'+b.name+' · ':'')+label);
      for(const x of list){
        count++;
        const option=btn(menu,'',()=>{
          menu.hidePopover();
          const prev=selections.get(room);
          const s={...x,agent:b.agent,name:b.name,selection:skillStamp(b,x.native),
            ratio:kind==='image'?(prev?.image?prev.ratio:'16:9'):'9:16',image:kind==='image',
            model:x.code==='nano-banana'?(prev?.model || 'nano-banana-3-4k'):'',frame:x.code==='seedance'?prev?.frame||'':''};
          if(!validSkill(s))return toast('员工或技能已变更，请重新选择');
          if(!solo && !names.length) {
            t.value=drafts[room]='@'+b.name+' '+t.value;
            t.setSelectionRange(t.value.length,t.value.length);resizeDraft();
          }
          selections.set(room,s);render(false);t.focus();
        },'pick '+kind);
        const cur=selections.get(room);
        option.setAttribute('aria-pressed',String(cur?.agent===b.agent && cur.code===x.code));
        option.dataset.code=x.code;
        el(option,'span',({mj:'MJ','nano-banana':'NB',seedance:'即梦',kling:'可灵'})[x.code]||'Aa').setAttribute('aria-hidden','true');
        option.append(x.code==='mj'?'Midjourney · MJ':x.title);
      }
    }
  }
  if(!count && names.length<=1)el(menu,'p',!S.bots.length?'先把制片人添加到当前群。':'请 @ 自己可用的员工，并在员工设置中勾选已启用的技能。');
  const r=pick.getBoundingClientRect();
  menu.style.left=Math.max(12,Math.min(innerWidth-340,r.left))+'px';
  menu.style.bottom=Math.max(10,innerHeight-r.top+6)+'px';
  menu.style.maxHeight=Math.max(110,Math.min(405,r.top-16))+'px';
  menu.showPopover();menu.querySelector('.pick')?.focus({preventScroll:true});
}
const bananaModels=[['nano-banana-3-4k','3 · 4K'],['nano-banana-3-2k','3 · 2K'],['nano-banana-2','Nano Banana 2'],['nano-banana-pro','Pro · 1K'],['gemini-3-pro-image-preview-2k','Pro Preview · 2K'],['gemini-3-pro-image-preview-4k','Pro Preview · 4K']];
function invalidateQuote(confirming=false){
  const box=$('skillQuote');
  if(!box) return;
  if(confirming!==true && box.ticket?.token && box.ticket.session===outbox){
    const {token,room}=box.ticket;api('skill_cancel_quote',{token,room}).catch(()=>{});
  }
  box.ticket=null;box.replaceChildren();
}
function currentPolicy(s){
  if(!s?.image || !validSkill(s))return;
  const list=s.catalog?.items.find(x=>x.code===s.code)?.options || [];
  return s.model?list.find(o=>o.model===s.model):list[0];
}
async function loadRefPolicy(s,force=false){
  const rid=room,session=outbox,key=JSON.stringify(s.selection.slice(1));
  const ticket={};s.loading=ticket;s.catalog=null;s.problem='';renderRefs();
  let hit=catalogCache.get(key);
  if(force || !hit || Date.now()-hit.time>60000){
    hit={time:Date.now(),promise:api('skill_catalog')};catalogCache.set(key,hit);
  }
  try{
    const data=await hit.promise;
    if(session!==outbox || s.loading!==ticket)return;
    if(data.profile!==s.selection[1] || data.revision!==s.selection[2])throw Error('智创连接已变化，请重选技能');
    s.catalog=data;
  }catch(e){if(s.loading===ticket)s.problem=e.message;if(catalogCache.get(key)===hit)catalogCache.delete(key);}
  finally{if(s.loading===ticket){s.loading=null;if(session===outbox && room===rid && selections.get(rid)===s)renderRefs();}}
}
function setRefs(files){
  invalidateQuote();
  if(files.length)refDrafts.set(room,files);else refDrafts.delete(room);
  renderRefs();
}
function addReferences(files){
  const s=selections.get(room),policy=currentPolicy(s),before=refDrafts.get(room)||[],all=before.concat(files);
  if(!policy?.maxRefs)return toast(s?.loading?'正在核实参考图数量，请稍后再添加':policy?.refNote||'当前型号未开放参考图');
  if(all.length>policy.maxRefs)return toast(`最多 ${policy.maxRefs} 张，已选 ${before.length} 张。本批未添加。`);
  if(files.some(f=>!f.size || !['image/png','image/jpeg'].includes(f.type)))return toast('仅接收有效的 JPG、PNG，本批未添加');
  if(all.reduce((n,f)=>n+f.size,0)>s.catalog.refBytes)return toast('参考图合计不能超过 24 MB，本批未添加');
  setRefs(all);
}
function renderRefs(){
  const s=selections.get(room),policy=currentPolicy(s),files=refDrafts.get(room)||[],tray=$('refTray'),input=$('refFiles'),pick=$('mediaPick');
  const max=policy?.maxRefs||0,available=max-files.length;
  input.multiple=available>1;input.disabled=available<1;
  pick.hidden=!!s?.native;pick.disabled=!!s?.native && available<1;
  tray.replaceChildren();tray.hidden=!s?.image && !files.length;
  if(tray.hidden)return;
  const info=div(tray,'refInfo');
  if(s?.image){
    const route=s.catalog?.items.find(x=>x.code===s.code);
    const msg=s.loading?'正在核对参考图能力…':s.problem || policy?.refNote || (route && !route.options.length ? route.note : '当前账号暂无该型号报价，暂不开放参考图');
    if(max){
      const add=btn(info,`＋ 参考图 ${files.length}/${max}`,()=>input.click(),'refAdd');add.disabled=available<1;
      el(info,'span',msg+' · JPG/PNG 合计 ≤ 24 MB');
      if(files.length && policy.refRoute==='image-edits')el(tray,'div','提示词可用“图1、图2”说明用途，编辑模式限 1000 字。');
    }else el(info,'span',msg);
    if(!s.loading && validSkill(s))btn(info,'刷新',()=>{invalidateQuote();return loadRefPolicy(s,true);},'link');
    if(!max && !s.loading && s.catalog){
      const supported=bananaModels.filter(([id])=>s.catalog.items.find(x=>x.code==='nano-banana')?.options.some(o=>o.model===id && o.maxRefs));
      if(s.code==='nano-banana' && supported.length)el(tray,'div','可选参考图：'+supported.map(([,title])=>title).join('、'));
    }
  }
  if(!files.length)return;
  if(!s?.image || available<0)el(tray,'div',`已保留 ${files.length} 张参考图，请改选支持该数量的型号或移除图片后再发送。`,'problem');
  const list=div(tray,'refList');
  files.forEach((file,i)=>{
    const tile=div(list,'refTile'),title='图'+(i+1),preview=btn(tile,'',()=>{modal(title+' · '+file.name);const full=el(panel,'img');full.style.width='100%';full.src=img.src;},'preview');
    preview.setAttribute('aria-label','预览'+title);const img=el(preview,'img');img.alt=file.name;el(preview,'b',title);
    const reader=new FileReader();reader.onload=()=>{if(tile.isConnected)img.src=reader.result;};reader.readAsDataURL(file);
    for(const [text,delta,label] of [['←',-1,'前移'],['→',1,'后移'],['×',0,'移除']]){
      const b=btn(tile,text,()=>{const next=files.slice();next.splice(i,1);if(delta)next.splice(i+delta,0,file);setRefs(next);});
      b.setAttribute('aria-label',label+title);b.disabled=i+delta<0 || i+delta>=files.length;
    }
  });
}
async function refDigest(file){
  const hash=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
  return {size:file.size,sha256:Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')};
}
function refData(file){
  return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.onerror=()=>reject(Error('读取参考图失败，未下单'));r.readAsDataURL(file);});
}
function renderSkill(){
  const bar=$('skillBar'),s=selections.get(room),t=$('draft');
  const invalid=!!s && !validSkill(s);
  $('modelChip').hidden=!S.group.personal || !!s?.native;
  if(s?.native){
    t.placeholder='输入或粘贴'+(s.image?'图片':'视频')+'提示词，发送后先查报价…';
    $('footnote').textContent='智创聚合 · 按原文生成，不经聊天模型改写。确认后才下单，作品保存在本会话。';
  }
  if(bar.current===s && bar.invalid===invalid)return;
  invalidateQuote();bar.current=s;bar.invalid=invalid;bar.replaceChildren();bar.hidden=!s;
  if(s?.image && !invalid && !s.loading)loadRefPolicy(s);else renderRefs();
  if(!s)return;
  btn(bar,s.name+' · '+s.title,openSkills,'chip');
  btn(bar,'×',()=>{selections.delete(room);render(false);t.focus();},'link').setAttribute('aria-label','取消技能');
  if(invalid){el(bar,'span','授权或配置已变化，请重新选择','invalid');return;}
  function choose(key,label,items){
    const sel=el(bar,'select');sel.setAttribute('aria-label',label);
    for(const [value,title] of items)sel.add(new Option(title,value));
    sel.value=s[key];sel.onchange=()=>{s[key]=sel.value;invalidateQuote();if(key==='model')renderRefs();};
  }
  if(s.code==='nano-banana')choose('model','Nano Banana 型号',bananaModels);
  if(s.image)choose('ratio','图片比例',[['16:9','横屏 16:9'],['9:16','竖屏 9:16'],['1:1','方形 1:1']]);
  else if(s.native)el(bar,'span','5 秒 · 720p · 9:16');
  if(s.code==='seedance'){
    const ref=el(bar,'input');ref.placeholder='必填：有权使用的公开 HTTPS 首帧图片链接';ref.setAttribute('aria-label','首帧链接');
    ref.value=s.frame;ref.oninput=()=>s.frame=ref.value;
  }
}
function generationTerms(box,q,amount){
  const prior=q.prior;
  if(!prior)return {label:'确认生成 · '+amount,consent:{}};
  const note=el(box,'div','','problem');note.style.flexBasis='100%';
  if(prior.active){
    note.textContent=`相同提示词的 #${prior.id} 正在处理。已查价，未重复提交。请等原单结束后再核价。`;
    return null;
  }
  const old=prior.count===1?`旧单 #${prior.id}`:`含 #${prior.id} 的 ${prior.count} 笔旧单`;
  note.textContent=`${old} 使用了相同提示词，仍待核对（原预估上限 ¥${(prior.reserved/100).toFixed(2)}）。新单另计费，不会补回或关闭旧单。`;
  return {label:'另开新单 · 另付上限 '+amount,consent:{separateOrder:true,priorStamp:prior.stamp}};
}
async function quoteFromChat(s,prompt){
  const rid=room,session=outbox,raw=$('draft').value,box=$('skillQuote'),ticket={session,room:rid};
  const files=refDrafts.get(rid),policy=currentPolicy(s);
  if(files && (!policy?.maxRefs || files.length>policy.maxRefs))return toast('已保留参考图。请选择支持该数量的型号，或移除多余图片');
  if(files && policy.refRoute==='image-edits' && Array.from(prompt).length>1000)return toast('参考图编辑提示词请控制在 1000 字内，原文已保留');
  const base={room:rid,source:0,agent:s.agent,code:s.code,selection:s.selection};
  const params={prompt,ratio:s.ratio,model:files?policy.model:s.model,frame:s.frame.trim()};
  const valid=()=>session===outbox && rid===room && !changingRoom && selections.get(rid)===s && refDrafts.get(rid)===files &&
    box.ticket===ticket && $('draft').value===raw && validSkill(s) && !$('media').files.length && !referenceFile;
  if(box.ticket?.busy)return;
  invalidateQuote();box.ticket=ticket;ticket.busy=true;box.textContent='正在核对 '+s.title+' 的型号和价格…';
  let q;
  try{
    if(files)params.refs=await Promise.all(files.map(refDigest));
    if(!valid())return;
    q=await api('skill_quote',{...base,...params});
  }catch(e){if(valid()){box.replaceChildren();el(box,'span',e.message,'problem');}return;}
  finally{ticket.busy=false;}
  if(!valid()){if(session===outbox)api('skill_cancel_quote',{room:rid,token:q.token}).catch(()=>{});return;}
  ticket.token=q.token;
  if(q.ratio!==params.ratio || (params.model && q.model!==params.model) || q.refCount!==(files?.length||0)){invalidateQuote();box.textContent='返回型号、画幅或图数不一致，未下单';return;}
  const amount='¥'+(q.amount/100).toFixed(2);
  box.replaceChildren();
  el(box,'span',`${q.model} · ${q.ratio} · ${files?files.length+' 张参考图按序发给智创，不分享到群 · ':''}${s.code==='mj'?'一次 Imagine，可能为四宫格':s.image?'出图 1 张':'5 秒'} · 预估上限 ${amount}，10 分钟有效。以智创账单为准。`);
  const terms=generationTerms(box,q,amount);
  btn(box,'取消',()=>{invalidateQuote();$('draft').focus();},'link');
  if(q.prior)btn(box,'查看旧单',()=>skillReceipts(),'link');
  if(!terms)return;
  btn(box,terms.label,async()=>{
    if(!valid() || isBusy() || outbox.has(rid))return toast('请核对当前草稿并重新发送');
    const input=files?{...params,refData:await Promise.all(files.map(refData))}:{};
    if(!valid() || isBusy() || outbox.has(rid))return;
    invalidateQuote(true);refDrafts.delete(rid);selections.delete(rid);generating.set(rid,{...s,id:q.id});
    $('draft').value=drafts[rid]='';resizeDraft();render(false);scheduleSync();
    $('feed').scrollTop=$('feed').scrollHeight;
    try{
      const result=await api('skill_confirm',{...base,...input,...terms.consent,approved:true,amount:q.amount,token:q.token});
      if(result.status==='结果待核对' && session===outbox && room===rid)toast(`生成单 #${q.id} 未交付，请在订单卡核对，勿重发。`);
    }
    catch(e){
      if(session!==outbox)return;
      if(e.rejected && !drafts[rid] && !selections.has(rid) && !refDrafts.has(rid) && (room!==rid || (!$('media').files.length && !referenceFile))){
        drafts[rid]=raw;selections.set(rid,s);if(files)refDrafts.set(rid,files);
        if(room===rid){$('draft').value=raw;resizeDraft();}
      }
      toast(e.rejected?e.message:`生成单 #${q.id} 结果待核对，请查看我的生成单，不要重发。`);
    }finally{
      if(session===outbox){generating.delete(rid);if(room===rid && !changingRoom){render(false);await refresh();}}
    }
  },'primary');
}
function orderEditor(m,choices,draft) {
  const rid=room,session=outbox;
  modal("生成单 · "+m.sender);
  const form=card("智创聚合 · 本人确认后生成");
  const type=input(form,"使用技能","","","select");
  for(const item of choices) el(type,"option",item.title).value=item.code;
  if(draft) type.value=draft.code;
  else if(choices.length>1) type.prepend(new Option("选择生成技能","",true,true));
  const prompt=input(form,"制作描述",draft?.prompt||"","填写可直接用于生成的画面描述…","textarea");
  prompt.style.cssText="width:100%;min-height:155px";
  const sizes=div(form),ratio=input(sizes,'图片比例','','','select');
  for(const [v,t] of [['16:9','横屏 16:9'],['9:16','竖屏 9:16'],['1:1','方形 1:1']])el(ratio,'option',t).value=v;
  ratio.value=/9[:：]16|竖屏/.test(prompt.value)?'9:16':/1[:：]1|方形/.test(prompt.value)?'1:1':'16:9';
  const banana=div(form),edition=input(banana,'Nano Banana 型号','','','select');
  for(const [v,t] of [['','按可用报价选择'],...bananaModels])el(edition,'option',t).value=v;
  if(/4\s*k/i.test(prompt.value))edition.value='nano-banana-3-4k';
  const ref=div(form),frame=input(ref,"首帧链接（必填）","","有权使用的公开 HTTPS 图片地址");
  el(ref,"small","即梦当前使用图生视频型号。确认时会把链接发给智创聚合，星群不会自动公开会话里的私有图片。");
  const info=el(form,"p"), price=div(form),actions=div(form,"panelActions");
  let version=0;
  function reset() {
    version++;price.replaceChildren();ref.hidden=type.value!=="seedance";
    sizes.hidden=!['nano-banana','mj'].includes(type.value);banana.hidden=type.value!=='nano-banana';
    info.textContent=!type.value?'请选择技能':type.value==='nano-banana'?'纯文字生成 1 张图片，不上传聊天附件。':type.value==='mj'?'单次 Imagine，可能返回四宫格。需智创提供 MJ 权限和单价，不自动放大。':'单镜视频 · 5 秒 · 720p · 9:16';
  }
  type.onchange=ratio.onchange=edition.onchange=reset;prompt.oninput=frame.oninput=reset;reset();
  async function quote(model) {
    const ticket=++version;
    const valid=()=>ticket===version && session===outbox && room===rid && form.isConnected && drawer.open;
    if(!type.value || !prompt.value.trim()) throw Error("请选择技能并填写制作描述");
    const base={room:rid,source:m.id,agent:m.agent,code:type.value};
    price.textContent="正在核对模型和价格…";
    let data;
    try{data=await api("skill_quote",{...base,model:model||(!banana.hidden?edition.value:''),ratio:ratio.value,prompt:prompt.value,frame:ref.hidden?"":frame.value.trim()});}
    catch(e){if(valid()) price.textContent=e.message;return;}
    if(!valid())return;
    price.replaceChildren();
    const pick=input(price,"实际型号","","","select");
    for(const opt of data.options)el(pick,"option",opt.model+" · ¥"+(opt.cents/100).toFixed(2)).value=opt.model;
    pick.value=data.model;if(!banana.hidden)edition.value=data.model;
    pick.onchange=()=>quote(pick.value).catch(e=>toast(e.message));
    const amount="¥"+(data.amount/100).toFixed(2);
    el(price,"p",`本单预估上限 ${amount} · 报价有效期 10 分钟。按平台最高适用分组倍率估算，最终以智创账单为准。仅发送上述描述和所填链接，作品保存到本会话。`);
    const terms=generationTerms(price,data,amount);
    if(!terms)return;
    btn(price,terms.label,async()=>{
      if(!valid())return;
      version++;prompt.disabled=frame.disabled=type.disabled=pick.disabled=ratio.disabled=edition.disabled=true;
      actions.hidden=true;price.textContent="正在提交本次生成单，请勿重复操作…";
      try{await api("skill_confirm",{...base,...terms.consent,approved:true,token:data.token,amount:data.amount});if(!m.id && session===outbox && room===rid && $("draft").value===draft.prompt){$("draft").value=drafts[rid]='';resizeDraft();}if(form.isConnected) drawer.close();}
      catch(e){if(form.isConnected)price.textContent=e.rejected?e.message:"结果待核对，请先查看原单，不要重复提交。";}
      finally{if(room===rid && session===outbox)await refresh();}
    },"primary wide");
  }
  btn(actions,"只查报价",()=>quote(),"primary");
}
function render(change) {
  renderRooms();
  const g = S.group,
    feed = $("feed");
  const count =
    S.invitations.length + S.links.filter((l) => !l.ok && l.incoming).length;
  $("requests").hidden = !count;
  $("requests").textContent = count;
  $("display").textContent = S.me.name;
  const solo = Boolean(g?.personal),
    dm = solo && S.bots[0],
    archived = solo && !dm;
  $("compose").hidden = !(g && !archived);
  if(change){$('skillMenu').hidePopover();invalidateQuote();$('skillBar').current=null;}
  $("footnote").hidden = !g;
  $("newChat").hidden = !dm;
  if (!g) {
    $("shell").classList.remove("blank");
    $("shell").classList.add("solo");
    for (const id of ["tasks", "agents", "settings", "tools", "notice"])
      $(id).hidden = true;
    $("title").textContent = "工作空间";
    $("info").textContent = "单聊与群聊的记录分别保存";
    const sig = "home" + groupSig;
    if (sig !== loaded) {
      loaded = sig;
      feed.replaceChildren();
      welcome(feed);
    }
    return;
  }
  $("footnote").textContent = archived
    ? "历史对话仅供查看，请选择一位员工开始新对话"
    : "可粘贴抖音分享链接，或上传 JPG、PNG、MP4（最多 32 MB）";
  $("shell").classList.toggle("solo", solo);
  let turn = outbox.get(room);
  const activity = S.activity || [];
  const confirmed = turn && S.messages.some(m => m.kind === "person" && m.uid === S.me.id && m.nonce === turn.nonce);
  const active = turn && activity.find(a => a.uid === S.me.id && a.nonce === turn.nonce);
  if (turn && !turn.busy && (confirmed || (turn.done && !active))) {
    outbox.delete(room);
    turn = null;
  }
  $("send").disabled = isBusy();
  $("working").textContent = isBusy() ? "可继续输入下一条" : "";
  const empty = !S.messages.length && !turn && !activity.length;
  $("shell").classList.toggle("blank", solo && empty);
  for (const id of ["tasks", "agents", "settings", "tools"])
    $(id).hidden = solo;
  $("modelChip").hidden = !solo;
  $("currentModel").textContent = dm?.model || "";
  $("modelChip").title = "编辑当前员工";
  $("notice").hidden = !g.notice;
  $("notice").textContent = g.notice ? "群公告　" + g.notice : "";
  $("title").textContent = dm?.name || g.name;
  $("info").textContent = solo
    ? dm
      ? "单聊 · " + (dm.model || "待配置") + " · 仅自己可见"
      : "历史对话 · 只读"
    : `项目群 · ${S.people.length} 人 · ${S.bots.length} 位 AI 员工`;
  $("invite").hidden = !manager();
  $("tasks").textContent = "任务 " + S.tasks.filter((t) => !t.done).length;
  $("draft").placeholder = solo
    ? `给${dm?.name || "员工"}发消息，或拖入图片、视频…`
    : "发消息，输入 @ 选择 AI 员工或群成员…";
  if (change) {
    $("draft").value = drafts[room] || "";
    closeMentions();
    referenceFile = null;
    $("media").value = "";
    $("chosen").hidden = true;
    resizeDraft();
  }
  renderSkill();
  const generation=generating.get(room);
  const signature = JSON.stringify([room, generation?.id, g.recent, dm?.revision, S.bots.map(b => [b.agent,b.avatar?.version]), activity, S.orders, S.skillDrafts?.map(x=>x.message), S.skillbook?.map(x=>x.revision), S.library.map(x=>x.revision), turn?.nonce, turn?.label, turn?.busy]);
  if (loaded !== signature) {
    loaded = signature;
    let follow =
      change || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 90;
    feed.replaceChildren();
    if (dm && empty) welcome(feed);
    if (!solo && !turn && !activity.length && !S.messages.some((m) => m.kind === "person")) {
      const box = div(feed, "teamStart");
      el(box, "h3", "一起推进「" + g.name + "」");
      el(
        box,
        "p",
        "群消息和文件对成员可见。输入 @ 分配工作，在任务里查看交付。",
      );
      if (manager()) {
        btn(box, "邀请好友", invite, "link");
        btn(box, "添加 AI 员工", pickStaff, "link");
      }
    }
    if (S.messages.length === 150) div(feed, "event", "显示最近 150 条消息");
    for (const m of S.messages) {
      if (m.kind === "event") {
        div(feed, "event", m.body);
        continue;
      }
      const mine = m.uid === S.me.id && m.kind === "person",
        bot = m.kind === "bot";
      let r = div(feed, "row message " + (mine ? "mine" : bot ? "bot" : ""));
      if (!solo || bot)
        face(
          r,
          solo ? dm?.name || "AI" : m.sender,
          bot ? "ai" : "",
          bot && !solo ? "AI" : "",
          bot ? (solo ? dm : S.bots.find(b => m.agent ? b.agent === m.agent : b.name === m.sender))?.avatar : null,
        );
      const v = el(r, "section");
      if (!solo)
        el(
          v,
          "small",
          m.sender +
            "　" +
            new Date(m.stamp * 1000).toLocaleString("zh-CN", {
              month: "numeric",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            }),
        );
      div(v, "bubble", chatBody(m));
      skillActions(v,m);
    }
    if (turn && !confirmed) {
      const row = div(feed, "row message mine outgoing");
      if (!solo) face(row, S.me.name);
      const details = el(row, "section");
      div(details, "bubble", turn.body + (turn.filename ? String.fromCharCode(10) + "附件 · " + turn.filename : ""));
      const label = active ? "请求已收到" : turn.label;
      el(details, "small", label, "receipt" + (turn.busy || active ? "" : " issue"));
      if (!turn.busy && !active) {
        if (turn.rejected) btn(details, "恢复到输入框", () => restoreDraft(turn), "link");
        else btn(details, "核对发送状态", () => refresh(), "link");
        btn(details, "关闭提示", () => { outbox.delete(room); render(false); }, "link");
      }
    }
    if(generation && !S.orders?.some(o=>o.id===generation.id))
      showActivity(feed,{...generation,stage:'正在核价并提交 '+generation.title});
    for (const item of activity) showActivity(feed, item);
    if (turn?.busy && turn.first && !active && !confirmed && !turn.done)
      showActivity(feed, { ...turn.first, stage: turn.stage });
    if (follow && !$("shell").classList.contains("blank"))
      feed.scrollTop = feed.scrollHeight;
  }
  if (g.unread && document.visibilityState === "visible")
    api("seen", { target: g.recent }).catch(() => {});
}
function newGroup() {
  modal("新建群聊");
  const c = card("群聊资料");
  el(
    c,
    "small",
    "每个群独立保存消息、文件和任务。员工使用已有配置，默认只有你可以调用你的付费模型。",
  );
  const name = input(c, "群名称", "", "例如  新品宣传片");
  name.maxLength = 50;
  const friends = S.links.filter((f) => f.ok);
  const selected = [],
    staff = staffChecks(S.library);
  section("邀请好友 · 可跳过");
  const people = card();
  if (!friends.length)
    el(people, "small", "可以先建群，再从通讯录添加好友或配置 AI 员工。");
  for (const f of friends)
    selected.push([f.id, check(people, f.name + "  @" + f.handle, false)]);
  btn(
    panel,
    "创建群聊",
    async () => {
      await write("create", {
        name: name.value,
        agents: staff(),
        friends: selected.filter((x) => x[1].checked).map((x) => x[0]),
      });
      $("shell").classList.remove("list");
      $("filter").value = "";
      renderRooms();
    },
    "primary wide",
  );
  name.focus();
}
function contacts() {
  modal("通讯录");
  if (S.hiddenChats?.length) {
    const hidden = card("已从列表删除的群聊");
    for (const g of S.hiddenChats) {
      btn(line(hidden, g.name, "群号 " + g.id), "恢复聊天", async () => {
        const result = await api("restore_chat", { room: g.id });
        drawer.close();
        $("filter").value = "";
        $("shell").classList.remove("list");
        await refresh(result.room);
      }, "link");
    }
  }
  const c = card();
  const add = div(c, "row");
  const h = el(add, "input");
  h.placeholder = "输入好友账号";
  h.setAttribute("aria-label", "对方账号");
  btn(
    add,
    "发送好友申请",
    () => write("request", { handle: h.value }, contacts),
    "primary",
  );
  const incoming = S.links.filter((f) => !f.ok && f.incoming),
    waiting = S.links.filter((f) => !f.ok && !f.incoming),
    friends = S.links.filter((f) => f.ok);
  if (S.invitations.length || incoming.length) {
    const list = card("待处理");
    for (const g of S.invitations) {
      const r = line(list, g.name, g.inviter + " 邀请你加入项目群");
      for (const accept of [true, false])
        btn(
          r,
          accept ? "加入" : "拒绝",
          async () => {
            await write(
              "respond",
              { room: g.id, accept },
              accept ? null : contacts,
            );
            if (accept) $("shell").classList.remove("list");
          },
          accept ? "link" : "",
        );
    }
    for (const f of incoming) {
      const r = line(list, f.name, "@" + f.handle + " 请求添加好友");
      for (const accept of [true, false])
        btn(
          r,
          accept ? "同意" : "拒绝",
          () => write("answer", { target: f.id, accept }, contacts),
          accept ? "link" : "",
        );
    }
  }
  if (waiting.length) {
    const list = card("已发出");
    for (const f of waiting)
      btn(
        line(list, f.name, "@" + f.handle),
        "撤回申请",
        () => write("unfriend", { target: f.id }, contacts),
        "link",
      );
  }
  const list = card("我的好友 · " + friends.length);
  if (!friends.length)
    el(list, "p", "添加好友后，可以邀请对方加入项目群，共享文件和任务。");
  const search = input(list, "搜索好友", "", "姓名或账号");
  search.hidden = !friends.length;
  search.previousElementSibling.hidden = !friends.length;
  const rows = div(list);
  search.oninput = () => {
    rows.replaceChildren();
    for (const f of friends.filter((f) =>
      (f.name + " " + f.handle)
        .toLowerCase()
        .includes(search.value.trim().toLowerCase()),
    )) {
      const r = line(rows, f.name, "@" + f.handle);
      r.prepend(face(r, f.name));
      if (
        S.group &&
        !S.group.personal &&
        manager() &&
        !S.people.some((p) => p.id === f.id) &&
        !S.pending.includes(f.id)
      )
        btn(
          r,
          "邀请入群",
          () => write("invite", { target: f.id }, contacts),
          "link",
        );
      btn(
        r,
        "管理",
        () => {
          modal("好友资料", contacts);
          const item = card(f.name);
          el(item, "p", "@" + f.handle);
          btn(
            item,
            "删除好友",
            () =>
              confirm("删除好友关系？已有群聊不受影响。") &&
              write("unfriend", { target: f.id }, contacts),
            "danger",
          );
        },
        "link",
      );
    }
    if (friends.length && !rows.children.length)
      el(rows, "small", "没有匹配的好友");
  };
  search.oninput();
}

function account() {
  modal("个人设置");
  const c = card("账号  @" + S.me.handle);
  const n = input(c, "显示名称", S.me.name);
  btn(c, "保存资料", () => write("profile", { name: n.value }), "primary");
  btn(
    panel,
    "退出登录",
    async () => {
      await api("logout");
      auth(false);
    },
    "danger wide",
  );
}

function invite() {
  modal("邀请好友", settings);
  let c = card(S.group.name);
  el(c, "small", "对方同意后可以查看本群近期消息和项目任务。");
  for (const f of S.links.filter((f) => f.ok)) {
    const r = line(c, f.name, "@" + f.handle);
    if (S.people.some((p) => p.id === f.id)) el(r, "small", "已在群内");
    else {
      const waiting = S.pending.includes(f.id);
      btn(
        r,
        waiting ? "撤回邀请" : "邀请",
        () => write(waiting ? "revoke" : "invite", { target: f.id }, invite),
        "link",
      );
    }
  }
  btn(panel, "去通讯录添加好友", contacts, "primary");
}
function settings() {
  modal("群设置");
  const g = S.group;
  const head = div(panel, "row");
  head.style.margin = "4px 5px 20px";
  face(head, g.name, "group");
  const col = div(head, "grow");
  el(col, "h2", g.name, "ell");
  el(col, "small", "项目群 · 群号 " + g.id + " · " + roles[g.role]);
  if (manager()) btn(head, "编辑", editGroup, "link");
  let c = card();
  const row = div(c, "row");
  el(row, "h3", "群成员", "grow");
  btn(row, "搜索", people, "link");
  const grid = div(c, "grid");
  for (const p of [...S.people, ...S.bots].slice(0, 14)) {
    const b = btn(grid, "", () => (p.role ? person(p) : agentInfo(p)), "tile");
    face(
      b,
      label(p),
      p.role || "ai",
      p.role ? (p.role === "member" ? "" : roles[p.role]) : "AI",
      p.avatar,
    );
    div(b, "ell", label(p));
  }
  if (manager()) {
    const b = btn(grid, "", add, "tile");
    face(b, "＋", "plus");
    div(b, "ell", "添加");
  }
  btn(
    c,
    `查看全部群成员 (${S.people.length + S.bots.length})　›`,
    people,
    "wide",
  );
  section("群信息");
  c = card();
  btn(c, "群名称　" + g.name, editGroup, "wide");
  btn(c, "群公告　" + (g.notice || "未设置"), editGroup, "wide");
  btn(
    c,
    "群管理　" +
      S.people.filter((p) => p.role === "admin").length +
      " 位管理员　›",
    people,
    "wide",
  );
  btn(
    c,
    "AI 员工　" + S.bots.length + " 位 · 查看简介　›",
    () => {
      modal("员工简介", settings);
      for (const b of S.bots) {
        const row = line(card(), b.name, b.bio);
        row.prepend(face(row, b.name, "ai", "", b.avatar));
        btn(row, "@ " + b.name, () => mention(b.name), "link");
      }
      if (!S.bots.length) el(card(), "p", "本群还没有 AI 员工。");
    },
    "wide",
  );
  btn(c, "群工作区　" + S.assets.length + " 个文件　›", assets, "wide");
  section("个性化设置 · 仅自己可见");
  c = card();
  const alias = input(c, "我在本群的昵称", g.alias, S.me.name);
  const pin = check(c, "置顶会话", g.pin),
    muted = check(c, "消息免打扰 · 隐藏未读提醒", g.muted);
  btn(
    div(c, "panelActions"),
    "保存个人设置",
    () =>
      write("prefs", {
        alias: alias.value,
        pin: pin.checked,
        muted: muted.checked,
      }),
    "primary",
  );
  section("聊天与群管理");
  const actions = card();
  btn(line(actions, "仅从我的列表移除", "保留群消息和文件，收到新消息时恢复。"),
    "删除聊天", () => groupAction(g, false), "link");
  if (g.role === "owner") {
    btn(line(actions, "结束本群协作", "所有成员将失去群聊和工作区访问权限。"),
      "解散群聊", () => groupAction(g, true), "danger");
  } else {
    btn(actions, "退出群聊", () => confirm("确认退出？退出后将不能查看群消息。") && write("leave"), "danger wide");
  }
}
function groupAction(g, dissolve) {
  if (room !== g.id || S.group?.personal) return;
  modal(dissolve ? "解散群聊" : "删除聊天", settings);
  const box = card(`「${g.name}」 · 群号 ${g.id}`);
  el(box, "p", dissolve
    ? `解散后，${S.people.length} 位成员都无法再进入群聊、查看文件或任务，待处理的邀请也会失效。服务器保留记录，无法在页面恢复。个人 AI 员工和模型不受影响。`
    : "只有你的聊天列表会变化。你仍是群成员，消息和文件都保留。新消息会让群聊重新出现，也可以在通讯录中恢复。" );
  const field = dissolve ? input(box, "输入群名确认解散", "", g.name) : null;
  const buttons = div(box, "panelActions");
  btn(buttons, "取消", settings);
  const confirmButton = btn(buttons, dissolve ? "确认解散" : "确认删除聊天", async () => {
    if (room !== g.id || S.group?.id !== g.id) return;
    const result = await api(dissolve ? "dissolve" : "hide_chat", {
      room: g.id, recent: g.recent, confirmName: field?.value.trim(),
    });
    if (dissolve) { delete drafts[g.id]; outbox.delete(g.id); }
    if (room !== g.id) return;
    drawer.close();
    await refresh(result.room);
    toast(dissolve ? "群聊已解散" : "已从我的列表删除，可在通讯录恢复");
  }, dissolve ? "danger" : "primary");
  if (field) {
    confirmButton.disabled = true;
    field.oninput = () => { confirmButton.disabled = field.value.trim() !== g.name; };
  }
}
function editGroup() {
  modal("群资料", settings);
  const c = card();
  const n = input(c, "群名称", S.group.name),
    a = input(
      c,
      "群公告",
      S.group.notice,
      "发布项目目标、交付时间等",
      "textarea",
    );
  if (manager())
    btn(
      div(c, "panelActions"),
      "保存群资料",
      () => write("settings", { name: n.value, notice: a.value }, settings),
      "primary",
    );
  else n.disabled = a.disabled = true;
}
function add() {
  modal("添加群成员", settings);
  let c = card();
  btn(c, "邀请真人好友　›", invite, "wide");
  btn(c, "添加 AI 员工　›", agents, "wide");
}
function people() {
  modal("群成员与管理", settings);
  let c = card();
  const search = input(c, "查找成员", "", "姓名、账号、AI 名称");
  const list = div(c);
  function renderList() {
    list.replaceChildren();
    for (const p of [...S.people, ...S.bots]) {
      if (!(label(p) + p.name + (p.handle || "")).includes(search.value))
        continue;
      const r = line(
        list,
        label(p),
        p.role ? roles[p.role] + " · @" + p.handle : "AI · " + p.bio,
      );
      r.prepend(face(r, label(p), p.role || "ai", "", p.avatar));
      btn(r, "查看", () => (p.role ? person(p) : agentInfo(p)), "link");
    }
  }
  search.oninput = renderList;
  renderList();
  if (manager()) btn(panel, "＋ 添加成员", add, "primary");
}
function person(p) {
  modal("成员资料", people);
  const c = card();
  face(c, label(p), p.role);
  line(c, label(p), "@" + p.handle + " · " + roles[p.role]);
  if (p.id === S.me.id) return btn(c, "编辑我的群昵称", settings, "link");
  if (!S.links.some((f) => f.id === p.id))
    btn(
      c,
      "添加好友",
      () => write("request", { handle: p.handle }, contacts),
      "link",
    );
  if (S.group.role === "owner") {
    btn(
      c,
      p.role === "admin" ? "取消管理员" : "设为管理员",
      () => write("role", { target: p.id }, people),
      "wide",
    );
    btn(
      c,
      "转让群主",
      () =>
        confirm("将群主转让给 " + p.name + "？你将变为管理员。") &&
        write("transfer", { target: p.id }, settings),
      "wide",
    );
  }
  if ((manager() && p.role === "member") || S.group.role === "owner")
    btn(
      c,
      "移出本群",
      () =>
        confirm("将 " + p.name + " 移出本群？") &&
        write("remove", { target: p.id }, people),
      "wide danger",
    );
}
function preferences() {
  modal("设置");
  const models = card("模型管理");
  btn(models, "自定义模型", modelList, "wide");
  el(
    models,
    "small",
    `已保存 ${S.profiles.length} 个模型。多个员工可共用一个模型，也可以使用不同的密钥。`,
  );
  const tools = card("技能管理");
  btn(tools, "技能库", skillLibrary, "wide").id = "skillLibrary";
  el(tools, "small", `已安装 ${S.skillbook?.length || 0} 项扩展技能。导入或自己编写后，在员工编辑页勾选。`);
  const box = card("通用设置"),
    shortcut = input(box, "发送快捷键", "", "", "select");
  el(shortcut, "option", "Enter 发送，Shift + Enter 换行").value = "enter";
  el(shortcut, "option", "Ctrl / ⌘ + Enter 发送，Enter 换行").value = "ctrl";
  shortcut.value = S.preferences.shortcut;
  const threshold = input(box, "视频审核合格线", S.preferences.threshold);
  threshold.type = "number";
  threshold.min = 0;
  threshold.max = 100;
  el(
    box,
    "small",
    "默认 70 分。仅用于你的员工审核视频，项目里明确指定的分数优先。",
  );
  btn(
    box,
    "保存通用设置",
    () =>
      write("preferences", {
        shortcut: shortcut.value,
        threshold: threshold.valueAsNumber,
      }),
    "primary wide",
  );
}
async function skillEditor(item = {}) {
  const session = outbox;
  if (item.code) item = await api("skill_content", {code:item.code});
  if (session !== outbox || !drawer.open) return;
  modal(item.code ? "编辑技能" : item.imported ? "检查并安装技能" : "自定义技能", skillLibrary);
  const box = card(item.native ? "智创聚合 · 内置执行器" : "指令技能");
  const title = input(box, "技能名称", item.title || "", "例如：电商短片分镜");
  title.maxLength = 48; title.readOnly = !!item.native;
  const body = input(box, "使用说明", item.body || "", "何时使用、如何处理、需要输出什么…", "textarea");
  body.rows = 12; body.maxLength = 24000; body.style.cssText = "min-height:210px;resize:vertical;width:100%;line-height:1.65";
  el(box,"small",item.native ? "修改工作指引不会改变接口或扣费权限。" : "仅安装 Markdown 指引，不运行外部脚本。启用后指引会发送给所选员工的模型，请勿填写密钥或隐私信息。");
  const enabled = check(box, "启用技能", item.enabled ?? true);
  const bar = div(box, "panelActions");
  if (item.code && !item.native) btn(bar,"卸载",()=>confirm("卸载后会取消所有员工对此技能的勾选，确认卸载？") && write("skill_remove",{code:item.code,revision:item.revision},skillLibrary),"danger");
  btn(bar,item.imported ? "确认安装" : "保存技能",()=>write("skill_save",{code:item.code,revision:item.revision,title:title.value,body:body.value,enabled:enabled.checked,imported:!!item.imported},skillLibrary),"primary");
}
function importSkill() {
  modal("安装技能",skillLibrary);
  const web=card("从网络安装"), url=input(web,"公开链接","","粘贴 SKILL.md 或 .zip 的 HTTPS 链接");
  el(web,"small","支持公开文件直链和 GitHub 文件、目录链接。仅提取 SKILL.md，不安装脚本或依赖。");
  async function preview(data) {
    const result=await api("skill_import",data);
    if(web.isConnected && drawer.open) await skillEditor({...result,imported:true});
  }
  btn(web,"读取并预览",()=>preview({url:url.value.trim()}),"primary wide");
  const local=card("从本机导入"),file=el(local,"input");file.type="file";file.accept=".md,.zip";file.id="skillFile";
  el(local,"small","支持 Markdown 或含一个 SKILL.md 的 ZIP，最大 2 MB。");
  btn(local,"预览文件",async()=>{
    const f=file.files[0];if(!f || f.size>2097152) throw Error("请选择 2 MB 以内的技能文件");
    const data=await new Promise((resolve,reject)=>{ const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(",")[1]);reader.onerror=()=>reject(Error("文件读取失败"));reader.readAsDataURL(f); });
    await preview({data});
  },"wide");
}
async function skillReceipts(before=0) {
  const session=outbox;
  modal("我的生成单",skillLibrary);
  const head=card("智创聚合 · 仅本人可见");
  btn(head,"刷新订单",()=>skillReceipts(),"link");
  const {items}=await api("skill_receipts",{before});
  if(!head.isConnected || !drawer.open || session!==outbox)return;
  if(!items.length)el(head,"p",before?"没有更早的订单":"暂无已提交的生成单");
  for(const o of items){
    const row=card(`#${o.id} · ${o.status}`);
    el(row,"small",new Date(o.created*1000).toLocaleString()+" · "+o.model);
    el(row,"p",`预估上限 ¥${(o.amount/100).toFixed(2)}`+(o.paid==null?"":" · 本人登记实扣 ¥"+(o.paid/100).toFixed(2)));
    if(o.remote)el(row,"small","智创订单号 "+o.remote);
    receiptActions(row,o,o.room,true);
    if(o.status==="待查原单" && o.room)btn(row,"继续查询原单",async()=>{await api("skill_resume",{room:o.room,target:o.id});await skillReceipts();},"link");
    if(["待查原单","失败待核账","结果待核对"].includes(o.status)){
      const amount=input(row,"最终实扣（元）","","核实后填写，未扣款填 0");
      const verified=check(row,"已核实智创最终账单，确认订单已结束且无需再取回作品",false);
      btn(row,"登记核账结果",async()=>{
        if(!verified.checked || !/^\d{1,7}(\.\d{1,2})?$/.test(amount.value.trim()))throw Error("请核实终态并填写实扣金额，最多两位小数");
        const paid=Math.round(Number(amount.value)*100);
        if(!confirm(`确认登记 #${o.id} 最终实扣 ¥${(paid/100).toFixed(2)}？${o.recoverable?'此操作将清除待恢复的原回执，无法再恢复图片。':''}将停止取回，不会重新提交或发起扣款。`))return;
        await api("skill_reconcile",{target:o.id,verified:true,paid});await refresh();await skillReceipts();
      },"primary");
    }
  }
  if(items.length===30)btn(panel,"更早的订单",()=>skillReceipts(items.at(-1).id),"wide");
}
function skillLibrary() {
  modal("技能库", preferences);
  btn(panel,"我的生成单",()=>skillReceipts(),"link");
  const top=div(panel,"row");btn(top,"安装技能",importSkill,"primary grow");btn(top,"自定义技能",()=>skillEditor(),"grow");
  const conn=card("智创聚合"),select=input(conn,"生成技能共用连接","","","select");
  el(select,"option","暂不连接").value="0";
  for(const p of S.profiles.filter(p=>p.enabled && ["https://n.lconai.com/v1","https://n.lconai.com"].includes(p.base))) el(select,"option",p.label).value=p.id;
  select.value=String(S.skillProfile||0);
  el(conn,"small","沿用自定义模型保存的智创聚合密钥。只读检查不下单，实际生成须本人确认报价。");
  const bar=div(conn,"panelActions"),detail=div(conn);
  btn(bar,"管理连接",modelList,"link");btn(bar,"保存连接",()=>write("skill_bind",{profile:Number(select.value)},skillLibrary),"link");
  btn(bar,"检查可用性",async()=>{
    if(!Number(select.value) || Number(select.value)!==S.skillProfile) throw Error("请先保存智创聚合连接");
    detail.textContent="正在核对账号权限和价格…";
    try {
      const result=await api('skill_catalog');catalogCache.clear();detail.replaceChildren();
      for(const item of result.items){
        if(!item.options.length || !['nano-banana','mj'].includes(item.code))el(detail,'p',item.title+' · '+item.note);
        else {
          el(detail,'b',item.title);
          for(const opt of item.options)el(detail,'p',`${opt.model} · ¥${(opt.cents/100).toFixed(2)} · ${opt.maxRefs?'参考图 ≤ '+opt.maxRefs+' 张，':''}${opt.refNote}`);
        }
      }
    }
    catch(e){detail.textContent=e.message;}
  },"primary");
  const search=el(panel,"input");search.type="search";search.placeholder="搜索已安装技能";
  const entries=[];
  for (const native of [true,false]) {
    const box=card(native ? "生成技能" : "我的指令技能");
    const items=S.skillbook.filter(x=>x.native===native);
    if(!items.length) el(box,"small","安装网上的技能，或编写自己的工作流程。");
    for(const item of items) {
      const users=S.library.filter(a=>a.skills.includes(item.code)).map(a=>a.name);
      const info=item.code==="kling" ? "下单前核对渠道是否开放" : item.code==="seedance" ? "5 秒竖屏视频" : item.code==="nano-banana" ? "横屏、竖屏、方形 · 可选 4K" : item.code==="mj" ? "Imagine · 需渠道报价" : item.source;
      const row=line(box,item.title,(item.enabled ? "已启用" : "已停用")+" · "+info+" · "+(users.join("、")||"尚未分配"));
      entries.push(row);btn(row,"编辑",()=>skillEditor(item),"link");
    }
  }
  search.oninput=()=>entries.forEach(r=>r.hidden=!r.textContent.toLowerCase().includes(search.value.trim().toLowerCase()));
  const staff=card("分配给 AI 员工");
  el(staff,"small","点击配置技能，在员工编辑页勾选并保存。");
  if (!S.library.length) btn(staff,"新建员工",()=>agent(),"wide");
  for(const a of S.library) btn(line(staff,a.name,`已勾选 ${a.skills.length} 项`),"配置技能",()=>agent(a),"link");
}
function modelList() {
  modal("自定义模型", preferences);
  action(panel, "添加模型", "add", () => editModel(), "primary wide");
  const note = card();
  el(
    note,
    "small",
    "图片或视频任务请选择支持相应输入的模型。测试连接只查询列表，实际调用按模型平台计费。",
  );
  for (const model of S.profiles) {
    const c = card(),
      row = line(
        c,
        model.label,
        model.model + " · " + (model.enabled ? "已启用" : "已停用"),
      );
    btn(row, "编辑", () => editModel(model), "link");
    el(c, "small", model.base);
    el(
      c,
      "p",
      S.library
        .filter((x) => x.profile === model.id)
        .map((x) => x.name)
        .join("、") || "暂无员工使用",
    );
  }
}
function editModel(m = {}) {
  modal(m.id ? "编辑模型" : "添加模型", modelList);
  const c = card();
  c.classList.add("providerSettings");
  const label = input(
    c,
    "模型名称",
    m.label || "",
    "可选，方便区分同一模型的不同密钥",
  );
  const fields = connectionForm(c, m),
    enabled = check(c, "启用模型", m.enabled ?? true);
  if (m.uses)
    el(
      c,
      "small",
      `正在供 ${m.uses} 位员工使用。更换地址、密钥、协议、模型 ID 或启停时会撤销相关群友调用授权。`,
    );
  btn(
    c,
    "保存模型",
    async () => {
      if (!fields.model.value.trim()) throw Error("请选择或填写模型 ID");
      if (
        m.uses &&
        (fields.key.value ||
          fields.current() !== m.base ||
          fields.model.value.trim() !== m.model ||
          fields.format.value !== m.protocol ||
          enabled.checked !== !!m.enabled) &&
        !confirm(
          `更改会影响 ${m.uses} 位员工并撤销对应的群友调用授权。继续保存？`,
        )
      )
        return;
      await write(
        "save_model",
        {
          room: 0,
          target: m.id,
          revision: m.revision,
          label: label.value,
          base: fields.current(),
          model: fields.model.value.trim(),
          protocol: fields.format.value,
          key: fields.key.value.trim(),
          enabled: enabled.checked,
        },
        modelList,
      );
    },
    "primary wide",
  );
  if (m.id)
    btn(
      c,
      "删除模型",
      () => {
        if (m.uses) throw Error("请先给使用该模型的员工换一个模型");
        if (confirm("删除模型「" + m.label + "」和该连接保存的密钥？"))
          return write(
            "delete_model",
            { room: 0, target: m.id, revision: m.revision },
            modelList,
          );
      },
      "danger",
    );
}
function staffChecks(list) {
  section("选择 AI 员工");
  const c = card(),
    boxes = [];
  if (!list.length)
    el(
      c,
      "small",
      S.library.length
        ? "暂无其他员工可添加。"
        : "可以先建群，再从左侧「我的 AI 员工」创建员工。",
    );
  for (const a of list)
    boxes.push([
      a.id,
      check(
        c,
        a.name + " · " + (a.bio || "").slice(0, 36) + (a.usable ? "" : " · 暂不可用"),
        false,
      ),
    ]);
  return () => boxes.filter((x) => x[1].checked).map((x) => x[0]);
}
function pickStaff() {
  modal("添加 AI 员工", agents);
  const selected = staffChecks(
    S.library.filter((a) => !S.bots.some((b) => b.agent === a.id)),
  );
  btn(
    panel,
    "加入本群",
    () => {
      const ids = selected();
      if (!ids.length) throw Error("请先选择员工");
      return write("attach_agents", { agents: ids }, agents);
    },
    "primary wide",
  );
  el(panel, "small", "新员工请从左侧「我的 AI 员工」创建，再添加到本群。");
}
function agents() {
  modal("群内 AI 员工", settings);
  if (manager())
    action(panel, "添加已有员工", "add", pickStaff, "primary wide");
  el(
    panel,
    "p",
    "按消息中 @ 的顺序接力，后面的员工能看到前面的结果。授权只对本群生效。",
    "agentNote",
  );
  for (const b of S.bots) {
    const c = card(),
      r = line(c, b.name, b.bio);
    r.prepend(face(r, b.name, "ai", "", b.avatar));
    btn(r, "查看", () => agentInfo(b, agents), "link");
    btn(c, "@ " + b.name, () => mention(b.name), "link");
    if (b.mine && b.connected && manager())
      btn(
        c,
        b.shared ? "撤销本群授权" : "允许群友调用",
        () => {
          if (
            !b.shared &&
            !confirm(
              "允许本群所有成员调用 " + b.name + "？费用从你的模型账户扣除。",
            )
          )
            return;
          return write(
            "share_agent",
            { target: b.id, shared: !b.shared, revision: b.revision },
            agents,
          );
        },
        "link",
      );
    if (manager())
      btn(
        c,
        "移出群聊",
        () =>
          confirm("仅从本群移除 " + b.name + "？单聊和其他群不受影响。") &&
          write("delbot", { target: b.id }, agents),
        "danger",
      );
  }
}
function agentInfo(b, prev = settings) {
  modal("员工简介", prev);
  const box = card(),
    row = div(box, "row");
  face(row, b.name, "ai", "", b.avatar);
  el(row, "h2", b.name);
  el(box, "p", b.bio);
  btn(box, "@ " + b.name, () => mention(b.name), "link");
}
async function agent(b = {}) {
  if (b.agent) {
    if (!S.group?.personal) return agentInfo(b);
    b = S.library.find((x) => x.id === b.agent);
    if (!b) throw Error("员工资料已变更");
  }
  const profiles = S.profiles.filter((x) => x.enabled || x.id === b.profile);
  if (!profiles.length) {
    modal("选择模型");
    const c = card("先添加一个可用模型");
    el(
      c,
      "p",
      "在设置里保存一次模型，就能给多位员工使用。之后从左侧「我的 AI 员工」添加员工。",
    );
    btn(c, "前往自定义模型", modelList, "primary wide");
    return;
  }
  modal(b.id ? "编辑 AI 员工" : "新建 AI 员工");
  drawer.classList.add("editor");
  const top = div(panel, "row identity"),
    controls = div(top, "portraitTools"),
    file = el(controls, "input"),
    pick = btn(controls, "", () => file.click(), "portraitPick link"),
    avatar = face(pick, b.name || "AI", "ai", "", b.avatar),
    caption = el(pick, "span", b.avatar ? "更换头像" : "上传头像"),
    info = div(top, "grow");
  const name = input(info, "员工名称", b.name || "", "员工名称"),
    bio = input(
      info,
      "员工简介",
      b.bio || "",
      "用一句话告诉群友，这位员工负责什么",
      "textarea",
    );
  name.maxLength = 20;
  bio.maxLength = 800;
  let avatarData, reading = false;
  file.type = "file";
  file.id = "portraitFile";
  file.accept = "image/png,image/jpeg,image/webp";
  file.hidden = true;
  pick.title = "JPG、PNG、WebP，最多 5 MB，自动居中裁切";
  name.oninput = () => {
    if (!avatar.querySelector("img")) avatar.textContent = name.value.trim().slice(0, 2) || "AI";
  };
  const reset = btn(controls, "恢复默认", () => {
    avatarData = null;
    avatar.replaceChildren();
    name.oninput();
    reset.hidden = true;
    caption.textContent = "上传头像";
  }, "portraitReset");
  reset.hidden = !b.avatar;
  file.onchange = async () => {
    const image = file.files[0];
    file.value = "";
    if (!image || reading) return;
    if (!file.accept.split(",").includes(image.type) || image.size > 5242880)
      return toast("请选择 5 MB 以内的 JPG、PNG 或 WebP 图片");
    reading = pick.disabled = reset.disabled = true;
    try {
      const url = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reader.onabort = reject;
        reader.readAsDataURL(image);
      });
      const preview = new Image();
      preview.alt = "";
      preview.src = url;
      await preview.decode();
      if (!top.isConnected || !drawer.open) return;
      if (preview.naturalWidth * preview.naturalHeight > 16000000 || Math.max(preview.naturalWidth, preview.naturalHeight) > 8192)
        return toast("请使用 1600 万像素以内、长边不超过 8192 像素的图片");
      avatarData = url.split(",")[1];
      avatar.replaceChildren(preview);
      reset.hidden = false;
      caption.textContent = "更换头像";
    } catch {
      if (top.isConnected && drawer.open) toast("无法读取头像，请换一张图片");
    } finally {
      reading = pick.disabled = reset.disabled = false;
    }
  };
  const templates = div(panel, "templateRow");
  el(panel, "h3", "角色与规则");
  el(
    panel,
    "small",
    "写下职责、工作方式和输出要求。群成员只会看到头像、名称和简介。",
  );
  const rules = el(panel, "textarea", "", "roleText");
  rules.setAttribute("aria-label", "角色与规则");
  rules.placeholder = "你负责什么？如何与同事分工？交付前需要核对哪些内容？";
  rules.value = b.custom || "";
  rules.maxLength = 12000;
  const config = div(panel, "configBox"),
    row = div(config, "configLine"),
    choice = input(row, "默认模型", "", "", "select");
  for (const x of profiles)
    el(
      choice,
      "option",
      x.label +
        (x.label !== x.model ? " · " + x.model : "") +
        (x.enabled ? "" : "（停用）"),
    ).value = x.id;
  if (b.profile) choice.value = b.profile;
  else if (profiles.length > 1) {
    const opt = new Option("请选择已保存的模型", "", true, true);
    choice.prepend(opt);
    choice.value = "";
  }
  const skills = div(config, "skillSet"),
    boxes = {};
  for (const [k, desc] of Object.entries(S.skills)) {
    boxes[k] = check(skills, k, b.skills?.includes(k));
    boxes[k].parentElement.title = desc;
  }
  el(config,"h3","扩展技能");
  el(config,"small","勾选后随员工保存。生成任务由本人确认，独立审片岗位不能下单。");
  const extra=div(config,"skillSet");
  for(const item of S.skillbook || []) {
    const cb=boxes[item.code]=check(extra,item.title+(item.enabled ? "" : "（停用）"),b.skills?.includes(item.code));
    cb.disabled=!item.enabled && !cb.checked;
    cb.parentElement.style.overflowWrap="anywhere";
  }
  function syncReview() {
    const review=boxes["独立审片"]?.checked || ["审核员","审片员"].includes(name.value.trim());
    for(const item of S.skillbook.filter(x=>x.native)) {
      const cb=boxes[item.code];if(review)cb.checked=false;cb.disabled=review || (!item.enabled && !cb.checked);
    }
  }
  boxes["独立审片"]?.addEventListener("change",syncReview);name.addEventListener("input",syncReview);syncReview();
  const actions = div(panel, "row editorActions");
  if (b.id)
    btn(
      actions,
      "删除员工",
      () =>
        confirm(
          `删除 ${b.name} 并解除 ${b.rooms} 个群的关联？历史对话、模型和交付文件会保留。`,
        ) && write("delete_agent", { target: b.id, revision: b.revision }),
      "danger",
    );
  div(actions, "grow");
  btn(actions, "取消", () => drawer.close());
  btn(
    actions,
    "保存",
    async () => {
      const profile = profiles.find((x) => x.id === Number(choice.value));
      if (!profile) throw Error("请选择模型");
      if (!name.value.trim() || !bio.value.trim())
        throw Error("请填写员工名称和简介");
      if (
        b.profile &&
        b.profile !== profile.id &&
        b.rooms &&
        !confirm("更换模型将撤销这位员工已有的群友调用授权。继续保存？")
      )
        return;
      if (reading) throw Error("正在读取头像，请稍后保存");
      const res = await api("save_agent", {
        avatar: avatarData,
        room: 0,
        target: b.id,
        revision: b.revision,
        name: name.value,
        bio: bio.value,
        custom: rules.value,
        skills: Object.keys(boxes).filter((k) => boxes[k].checked),
        profile: profile.id,
        profile_revision: profile.revision,
      });
      drawer.close();
      await refresh();
      if (!b.id) await startChat({ id: res.agent });
      else toast("员工资料已保存");
    },
    "primary",
  );
  if (!b.id) {
    const data = await api("templates");
    if (!top.isConnected) return;
    for (const [title, [intro, role, set]] of Object.entries(data.templates))
      btn(templates, title, () => {
        name.value = title;
        name.oninput();
        bio.value = intro;
        rules.value = role;
        for (const k of Object.keys(boxes)) boxes[k].checked = set.includes(k);
        syncReview();
      });
  }
}
function assets() {
  modal("群工作区 · " + S.group.name);
  const c = card("上传素材");
  el(
    c,
    "small",
    "本群成员共享上传素材、AI 回复和任务交付。点击引用后，选中的文件会随消息发给你 @ 的员工。单文件最多 32 MB，每群 1 GB。JPG、PNG、MP4 和 128 KB 以内的 TXT 支持引用，PDF 仅供下载。",
  );
  const f = el(c, "input");
  f.type = "file";
  f.accept = ".jpg,.jpeg,.png,.mp4,.pdf,.txt";
  const original = room;
  btn(
    div(c, "panelActions"),
    "上传至本群",
    async () => {
      const file = f.files[0];
      if (!file || file.size > 33554432)
        throw Error("请选择不超过 32 MB 的文件");
      const data = await new Promise((ok, no) => {
        const reader = new FileReader();
        reader.onload = () => ok(reader.result.split(",")[1]);
        reader.onerror = no;
        reader.readAsDataURL(file);
      });
      if (room !== original) return;
      await write("upload", { name: file.name, data }, assets);
    },
    "primary",
  );
  const list = card("全部文件 · " + S.assets.length);
  list.classList.add("workspace");
  if (!S.assets.length)
    el(
      list,
      "p",
      "还没有文件。上传素材或让 AI 完成一次任务后，文件会出现在这里。",
    );
  const find = el(list, "input");
  find.type = "search";
  find.placeholder = "搜索文件名、作者或类型";
  find.oninput = () => {
    for (const row of list.querySelectorAll(".line"))
      row.hidden = !row.textContent
        .toLowerCase()
        .includes(find.value.toLowerCase());
  };
  for (const file of S.assets || []) {
    const kind = { upload: "素材", ai: "AI 回复", delivery: "任务交付", generation: "技能作品" }[
      file.kind
    ];
    const hint = [
      kind,
      file.author,
      Math.ceil(file.size / 1024) + " KB",
      file.stamp ? new Date(file.stamp * 1000).toLocaleString("zh-CN") : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const r = line(list, file.name, hint);
    if (
      file.mime !== "application/pdf" &&
      (file.mime !== "text/plain" || file.size <= 131072)
    )
      btn(
        r,
        "引用",
        () => {
          if (room !== original) return;
          referenceFile = { room: original, id: file.id, name: file.name };
          $("media").value = "";
          $("chosen").hidden = false;
          $("chosen").textContent = "工作区 · " + file.name + "  ×";
          drawer.close();
          $("draft").focus();
          if (!$("draft").value.includes("@")) suggest(true);
        },
        "link",
      );
    if (!/\.pdf$/i.test(file.name))
      btn(
        r,
        "预览",
        async () => {
          const d = await api("download", { target: file.id });
          if (room !== original || !r.isConnected || !drawer.open) return;
          modal(d.name, assets);
          const box = card();
          if (d.mime === "text/plain") {
            el(
              box,
              "pre",
              new TextDecoder().decode(
                Uint8Array.from(atob(d.data.slice(0, 262144)), (v) =>
                  v.charCodeAt(0),
                ),
              ) + (file.size > 196608 ? "\n仅展示开头部分" : ""),
            ).style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere";
            return;
          }
          const media = el(box, d.mime === "video/mp4" ? "video" : "img");
          media.controls = true;
          media.style.width = "100%";
          media.src = "data:" + d.mime + ";base64," + d.data;
          drawer.addEventListener("close", () => media.removeAttribute("src"), {
            once: true,
          });
        },
        "link",
      );
    btn(
      r,
      "下载",
      async () => {
        const d = await api("download", { target: file.id });
        const a = document.createElement("a");
        a.download = d.name;
        a.href = "data:" + d.mime + ";base64," + d.data;
        a.click();
      },
      "link",
    );
  }
}
function tasks() {
  modal("项目任务");
  const c = card("新建任务");
  const t = input(c, "任务内容", "", "例如  确认第一版镜头"),
    who = input(c, "负责人", "", "", "select");
  for (const p of [
    { id: 0, name: "待认领" },
    ...S.people,
    ...S.bots.map((b) => ({ id: -b.id, name: "AI · " + b.name })),
  ])
    el(who, "option", label(p)).value = p.id;
  const note = el(c, "small");
  who.onchange = () => {
    const b = S.bots.find((b) => b.id === -Number(who.value));
    note.textContent = b
      ? b.usable
        ? "确认调用后，交付物会自动保存到本群工作区。"
        : "该员工暂不可用，请联系员工所有者。"
      : "";
  };
  btn(
    div(c, "panelActions"),
    "创建任务",
    () => {
      const target = Number(who.value),
        body = t.value.trim();
      if (!body) throw Error("请填写任务内容");
      if (target >= 0) return write("task", { target, body }, tasks);
      const b = S.bots.find((b) => b.id === -target);
      if (!b) throw Error("员工已离群");
      const request = { target: b.id, body, nonce: crypto.randomUUID() };
      return confirmUse([b], body, () =>
        write("assign", { ...request, models: [signature(b)] }, tasks),
      );
    },
    "primary",
  );
  const list = card("任务清单");
  for (const x of S.tasks) {
    const owner = x.bot
      ? "AI · " + (S.bots.find((b) => b.id === x.bot)?.name || "已离群")
      : label(S.people.find((p) => p.id === x.owner) || { name: "未分配" });
    const r = line(
      list,
      x.body,
      (x.done ? "已完成" : x.status || "进行中") + " · " + owner,
    );
    if (x.result)
      btn(
        r,
        "交付物",
        () => {
          modal("任务 #" + x.id, tasks);
          const box = card(x.body);
          el(box, "p", x.result).style.cssText =
            "white-space:pre-wrap;overflow-wrap:anywhere";
        },
        "link",
      );
    if (
      (!x.bot || x.status === "待验收") &&
      (manager() || !x.owner || x.owner === S.me.id)
    )
      btn(
        r,
        x.done ? "重新打开" : x.bot ? "验收" : "完成",
        () => write("toggle", { target: x.id }, tasks),
        "link",
      );
  }
}
function closeMentions() {
  const box = $("mentions");
  box.replaceChildren();
  box.removeAttribute("data-open");
  mentionMatches = [];
  mentionIndex = 0;
  mentionRange = null;
  $("draft")?.removeAttribute("aria-activedescendant");
}
function selectMention(index) {
  const box = $("mentionList");
  if (!mentionMatches.length || !box) return;
  mentionIndex = (index + mentionMatches.length) % mentionMatches.length;
  const options = box.querySelectorAll(".candidate");
  options.forEach((option, i) => {
    option.setAttribute("aria-selected", String(i === mentionIndex));
    if (i === mentionIndex) {
      $("draft").setAttribute("aria-activedescendant", option.id);
      option.scrollIntoView({ block: "nearest" });
    }
  });
}
function mention(name, range = mentionRange) {
  drawer.close();
  const t = $("draft");
  const start = range?.start ?? t.selectionStart;
  const end = range?.end ?? t.selectionEnd;
  t.value = t.value.slice(0, start) + "@" + name + " " + t.value.slice(end);
  const caret = start + name.length + 2;
  t.setSelectionRange(caret, caret);
  drafts[room] = t.value;
  closeMentions();
  t.focus();
  t.dispatchEvent(new Event("input", { bubbles: true }));
}
function suggest(all = false) {
  const box = $("mentions"), t = $("draft");
  if (!box || !t || !S?.group || S.group.personal) return closeMentions();
  const caret = t.selectionStart;
  const match = caret === t.selectionEnd && t.value.slice(0, caret).match(/[@＠]([\p{L}\p{N}_-]{0,24})$/u);
  if (!all && !match) return closeMentions();
  const range = { start: match ? match.index : caret, end: t.selectionEnd };
  const query = all ? "" : match[1].toLowerCase();
  if (all) t.focus({ preventScroll: true });
  mentionRange = range;
  mentionMatches = [...S.bots, ...S.people].filter((m) =>
    [label(m), m.name, m.handle].some((s) => s?.toLowerCase().includes(query)),
  );
  box.style.setProperty("--available", Math.max(80, $("compose").getBoundingClientRect().top - (window.visualViewport?.offsetTop || 0) - 20) + "px");
  t.removeAttribute("aria-activedescendant");
  mentionIndex = 0;
  box.replaceChildren();
  const head = div(box, "row mentionHead");
  el(head, "b", all ? "选择群成员" : "提及成员", "grow");
  el(head, "small", "↑↓ 选择　Enter 确认　Esc 关闭");
  const list = div(box, "mentionList");
  list.id = "mentionList";
  list.setAttribute("role", "listbox");
  if (!mentionMatches.length) {
    el(list, "div", "没有匹配的成员或 AI 员工", "noMatch");
    return;
  }
  mentionMatches.forEach((m, i) => {
    const row = btn(list, "", () => {
      if (range === mentionRange) mention(label(m), range);
    }, "row candidate");
    row.id = "mention-option-" + i;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(i === 0));
    row.tabIndex = -1;
    row.onmousemove = () => { if (i !== mentionIndex) selectMention(i); };
    face(row, label(m), m.role || "ai", "", m.avatar);
    const details = div(row, "grow");
    el(details, "span", label(m), "mentionName ell");
    el(details, "small", m.role ? "@" + m.handle : (m.bio || "AI 员工").slice(0, 80), "ell");
    el(row, "span", m.role ? (roles[m.role] || "成员") : "AI 员工", "mentionType " + (m.role ? "" : "botTag"));
  });
  box.dataset.open = "true";
  t.setAttribute("aria-activedescendant", "mention-option-0");
}
async function send() {
  if (isBusy() || changingRoom) return;
  if (outbox.has(room)) return toast("请先核对上条消息或关闭提示，避免重复发送");
  const file = $("media").files[0],
    raw = $("draft").value.trim(),
    chosenFile = referenceFile?.room === room ? referenceFile : null,
    initialBody = raw || (file || chosenFile ? "请分析附件内容" : ""),
    id = room,
    personal = S.group?.personal;
  let body = initialBody;
  if (!body || !id) return;
  const douyin = !file && !chosenFile && [
    "v.douyin.com/", "www.douyin.com/video/", "douyin.com/video/", "m.douyin.com/video/",
    "www.iesdouyin.com/share/video/", "iesdouyin.com/share/video/",
  ].some(path => body.toLowerCase().includes("https:" + "//" + path));
  if (personal && !S.bots.length) return toast("该对话已归档");
  const names = mentionedNames(body), skill=selections.get(id);
  if(refDrafts.has(id) && !skill?.image)return toast('已保留参考图，请选择生图技能或先移除参考图');
  if(skill){
    if(!validSkill(skill))return toast('员工、技能或连接已变更，请重新选择');
    if(!personal && (names.length!==1 || names[0]!==skill.name))return toast('使用本次技能请只 @'+skill.name+'，或取消技能后发送');
    if(skill.native && (file || chosenFile))return toast('当前生成技能不接收聊天附件，请先移除附件'+(skill.code==='seedance'?'并粘贴首帧链接':''));
    const prompt=personal?raw:raw.replace(/[@＠]([\p{L}\p{N}_-]+)(?=$|[\s，。,:：、；;！？!?])[,，:：]?/u,'').trim();
    if(!prompt && !file && !chosenFile)return toast('请填写本次技能的提示词');
    if(skill.native)return quoteFromChat(skill,prompt);
  }
  const bots = personal
    ? S.bots
    : names.map((n) => S.bots.find((b) => b.name === n)).filter(Boolean);
  if (douyin && !personal && !bots.length && !names.some(n => S.people.some(p => label(p) === n || p.handle === n))) {
    const producer = S.bots.find(b => b.name === "制片人" && b.usable);
    if (producer) {
      bots.push(producer);
      body = "@制片人 " + body;
    } else return toast("请 @ 一位可以调用的 AI 员工来分析视频");
  }
  const paid = bots;
  if (bots.length > 5) return toast("每轮最多选择 5 名 AI 员工");
  if ((file || chosenFile) && !paid.length)
    return toast("请 @ 接收文件的 AI 员工");
  async function deliver() {
    if (id !== room || isBusy() || outbox.has(id)) return;
    if(skill!==selections.get(id))return toast('本次技能已变化，请重新发送');
    if ($("draft").value.trim() !== raw || $("media").files[0] !== file || referenceFile !== chosenFile)
      return toast("草稿已变更，请重新确认");
    const nonce = crypto.randomUUID(), models = paid.map(signature);
    const first = paid[0];
    const turn = {
      nonce, body, raw: $("draft").value, file, asset: chosenFile?.id,
      filename: file?.name || chosenFile?.name, busy: true,
      label: file ? "正在上传附件…" : "发送中…",
      first: first && { agent: first.agent, name: first.name, total: paid.length, index: 1 },
      stage: file ? "等待附件上传" : "等待服务器接收消息",
    };
    const current = () => outbox.get(id) === turn;
    drawer.close();
    turn.skill=skill;
    selections.delete(id);
    outbox.set(id, turn);
    closeMentions();
    $("draft").value = drafts[id] = "";
    $("media").value = "";
    referenceFile = null;
    $("chosen").hidden = true;
    resizeDraft();
    render(false);
    $("feed").scrollTop = $("feed").scrollHeight;
    $("draft").focus({ preventScroll: true });
    scheduleSync();
    let submitted = false;
    try {
      if (file) {
        const data = await new Promise((ok, fail) => {
          const reader = new FileReader();
          reader.onload = () => ok(reader.result.split(",")[1]);
          reader.onerror = reader.onabort = () => fail(Error("无法读取附件"));
          reader.readAsDataURL(file);
        });
        if (!current()) return;
        turn.asset = (await api("upload", { room: id, name: file.name, data })).asset;
        if (!current()) return;
        turn.file = null;
        turn.label = "附件已上传，发送中…";
        turn.stage = "等待服务器接收消息";
        if (room === id) render(false);
      }
      submitted = true;
      await api("send", { room: id, body, asset: turn.asset, nonce, models, skill:skill?.code, skillAgent:skill?.agent });
      turn.done = true;
      turn.label = "已发送，正在同步…";
    } catch (error) {
      if (!current()) return;
      turn.rejected = !submitted || !!error.rejected;
      turn.label = !submitted ? "附件处理失败，消息未发送 · " + error.message
        : turn.rejected ? "未发送 · " + error.message
        : "发送结果待核对，请勿重复提交。已收到的请求可能仍在处理。";
    } finally {
      if (current()) {
        turn.busy = false;
        if (room === id && !changingRoom) {
          if (!turn.done) {
            S.activity = (S.activity || []).filter(a => a.uid !== S.me.id || a.nonce !== nonce);
            render(false);
          }
          await refresh();
        } else if (turn.done) outbox.delete(id);
      }
    }
  }
  if (personal && !bots[0].usable) return agent(bots[0]);
  // A single employee on the sender's own connection follows the same send
  // gesture in a group and in a private chat. Shared billing and chains are explicit.
  if (!paid.length || (paid.length === 1 && paid[0].mine && paid[0].usable))
    return deliver();
  return confirmUse(bots, body, deliver, douyin ? "抖音公开视频 · 自动获取，限有权使用的作品，获取失败不调用模型" : file?.name || chosenFile?.name);
}
async function startChat(a, fresh = false) {
  const v = await api("private", { target: a.id, fresh });
  drawer.close();
  $("filter").value = "";
  $("shell").classList.remove("list");
  await refresh(v.room);
  $("draft").focus();
}
function connectionForm(c, bot) {
  const saved = Boolean(bot.id),
    savedBase = bot.base || "";
  const key = input(c, "API Key", "", "输入你的 API Key");
  key.type = "password";
  key.autocomplete = "off";
  key.spellcheck = false;
  const wrap = div(c, "keyField");
  wrap.append(key);
  const reveal = btn(
    wrap,
    "显示",
    () => {
      const show = key.type === "password";
      key.type = show ? "text" : "password";
      reveal.textContent = show ? "隐藏" : "显示";
    },
    "link",
  );
  reveal.setAttribute("aria-label", "显示或隐藏新输入的密钥");
  const base = input(
    c,
    "API Base URL",
    savedBase,
    "https://api.example.com/v1",
  );
  base.type = "url";
  base.autocomplete = "off";
  base.spellcheck = false;
  const format = input(c, "API 格式", "", "", "select");
  const formats = {
    chat: "OpenAI 兼容（Chat Completions）",
    anthropic: "Anthropic 兼容（Messages）",
    responses: "OpenAI 兼容（Responses）",
    gemini: "Gemini（generateContent）",
  };
  for (const [v, title] of Object.entries(formats))
    el(format, "option", title).value = v;
  format.value = bot.protocol || "chat";
  const help = el(c, "small"),
    controls = div(c, "providerControls"),
    status = el(c, "small", "", "providerStatus");
  status.setAttribute("role", "status");
  const model = input(
    c,
    "模型 ID",
    bot.model || "",
    "从列表选择，或直接输入模型 ID",
  );
  model.autocomplete = "off";
  model.spellcheck = false;
  const select = el(c, "select");
  select.setAttribute("aria-label", "可用模型");
  select.hidden = true;
  select.onchange = () => {
    if (select.value) model.value = select.value;
  };
  const tools = div(c, "providerControls");
  const current = () => base.value.trim().replace(/\/+$/, "");
  let seq = 0,
    loading = false;
  function update() {
    ++seq;
    loading = false;
    status.textContent = "";
    select.replaceChildren();
    select.hidden = true;
    const changed = saved && current() !== savedBase;
    key.placeholder =
      saved && !changed ? "已加密保存，留空沿用" : "输入你的 API Key";
    base.placeholder =
      format.value === "gemini"
        ? "https://generativelanguage.googleapis.com/v1beta"
        : format.value === "anthropic"
          ? "https://api.anthropic.com"
          : "https://api.example.com/v1";
    help.textContent = changed
      ? "地址已更改，请填写对应平台的密钥。"
      : {
          chat: "默认格式，地址一般以 /v1 结尾。",
          anthropic: "填写平台根地址或以 /v1 结尾的地址。",
          responses: "使用 Responses 接口，地址一般以 /v1 结尾。",
          gemini: "仅填写域名时自动使用 /v1beta。",
        }[format.value];
  }
  base.oninput = key.oninput = update;
  format.onchange = update;
  update();
  async function load(test) {
    if (loading) return;
    const origin = current(),
      token = key.value.trim(),
      fmt = format.value;
    if (!origin) {
      base.focus();
      throw Error("请填写 API Base URL");
    }
    if (!token && (!saved || origin !== savedBase)) {
      key.focus();
      throw Error("请填写 API Key");
    }
    const ticket = ++seq;
    loading = true;
    status.textContent = test ? "正在测试连接…" : "正在获取模型…";
    try {
      const data = await api("list_models", {
        target: bot.id,
        protocol: fmt,
        base: origin,
        key: token,
      });
      if (!base.isConnected || ticket !== seq) return;
      const ids = data.models;
      select.replaceChildren();
      el(select, "option", "请选择可用模型").value = "";
      for (const id of ids) el(select, "option", id).value = id;
      select.hidden = !ids.length;
      if (ids.length === 1 && !model.value.trim()) model.value = ids[0];
      if (ids.includes(model.value)) select.value = model.value;
      status.textContent =
        (test ? "模型列表接口已连通。" : "") +
        (ids.length
          ? `已获取 ${ids.length} 个模型` +
            (ids.length === 1 && model.value === ids[0]
              ? "，已选中。"
              : "，请选择所需模型。")
          : "列表为空，请手动添加模型 ID。");
      if (!test) (ids.length ? select : model).focus();
    } catch (e) {
      if (ticket === seq) status.textContent = e.message;
    } finally {
      if (ticket === seq) loading = false;
    }
  }
  btn(controls, "测试连接", () => load(true));
  el(controls, "small", "仅查询列表，不发送对话");
  btn(tools, "获取可用模型", () => load(false));
  btn(
    tools,
    "＋ 手动添加",
    () => {
      model.focus();
      model.select();
    },
    "link",
  );
  model.oninput = () => {
    select.value = model.value;
  };
  drawer.addEventListener(
    "close",
    () => {
      seq++;
      key.value = "";
      key.type = "password";
    },
    { once: true },
  );
  return { current, key, format, model, load };
}
function signature(bot) {
  return [bot.id, bot.model, bot.revision];
}
function confirmUse(bots, request, run, filename) {
  const missing = bots.find((b) => !b.usable);
  if (missing) {
    toast(
      missing.name +
        " · " +
        (!missing.connected
          ? "尚未绑定模型"
          : !missing.enabled
            ? "模型已停用"
            : "请联系员工所有者开通本群调用权限"),
    );
    return;
  }
  const id = room;
  modal(bots.length > 1 ? "确认协作顺序" : "确认调用");
  const box = card(bots.length > 1 ? "按 @ 顺序接力" : "使用员工已绑定的模型");
  bots.forEach((b, i) =>
    line(
      box,
      `${i + 1}. ${b.name} · ${b.model}`,
      `${b.host} · ${b.mine ? "你的密钥" : "配置者共享的密钥"}`,
    ),
  );
  el(box, "p", request);
  if (filename) el(box, "p", "每位员工将收到附件「" + filename + "」");
  el(
    box,
    "small",
    "各平台将收到本条消息、近期群聊、任务和本轮前序结果。费用分别计入各员工绑定的密钥。中途失败将停止后续调用。",
  );
  btn(
    box,
    "确认并执行",
    async () => {
      if (
        id !== room ||
        bots.some(
          (b) =>
            !S.bots.some(
              (item) =>
                item.id === b.id && item.revision === b.revision && item.usable,
            ),
        )
      )
        throw Error("员工配置已变化，请重新确认");
      drawer.close();
      await run();
    },
    "primary wide",
  );
}
refresh();
