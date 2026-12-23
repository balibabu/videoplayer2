import { h, clear, svg } from "./dom.js";

let activeMenu = null;
let menuCleanup = null;

export function toast(message, options = {}) {
  const { type = "info", duration = 3600, action = null } = options;
  const root = document.getElementById("toasts");
  const el = h("div", { class: `toast ${type}` }, message);
  if (action) {
    el.append(h("button", { onclick: () => { action.onClick(); dismiss(); } }, action.label));
  }
  const dismiss = () => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.25s";
    setTimeout(() => el.remove(), 260);
  };
  root.append(el);
  if (duration > 0) setTimeout(dismiss, duration);
  return dismiss;
}

export function showModal({ title, body, footer = null, wide = false, onClose = null }) {
  const root = document.getElementById("modal-root");
  const previous = document.activeElement;
  const modal = h("div", { class: "modal" + (wide ? " wide" : ""), role: "dialog", "aria-modal": "true" });
  const close = () => {
    backdrop.remove();
    document.removeEventListener("keydown", onKey);
    if (previous && previous.focus) previous.focus();
    if (onClose) onClose();
  };
  const onKey = (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
    }
  };
  const backdrop = h("div", { class: "modal-backdrop", onclick: (event) => { if (event.target === backdrop) close(); } }, modal);
  modal.append(h("div", { class: "modal-head" }, h("h2", {}, title), h("button", { class: "icon-btn", "aria-label": "Close", onclick: close }, svg("close"))));
  const bodyEl = h("div", { class: "modal-body" });
  bodyEl.append(body);
  modal.append(bodyEl);
  if (footer) modal.append(h("div", { class: "modal-foot" }, footer));
  root.append(backdrop);
  document.addEventListener("keydown", onKey);
  const first = modal.querySelector("input, select, button:not(.icon-btn)");
  if (first) setTimeout(() => first.focus(), 30);
  return { close, el: modal, body: bodyEl };
}

export function confirmDialog(title, message, confirmLabel = "Confirm", danger = false) {
  return new Promise((resolve) => {
    let result = false;
    const confirm = h("button", { class: "btn " + (danger ? "danger" : "primary"), onclick: () => { result = true; modal.close(); } }, confirmLabel);
    const cancel = h("button", { class: "btn", onclick: () => modal.close() }, "Cancel");
    const modal = showModal({ title, body: h("p", { style: { color: "var(--muted)", margin: "0 0 6px" } }, message), footer: [cancel, confirm], onClose: () => resolve(result) });
  });
}

export function closeMenu() {
  if (menuCleanup) menuCleanup();
  menuCleanup = null;
  activeMenu = null;
}

export function openMenu(anchor, items, options = {}) {
  closeMenu();
  const { align = "right", offset = 6 } = options;
  const menu = h("div", { class: "menu", role: "menu" });
  for (const item of items) {
    if (item.sep) {
      menu.append(h("div", { class: "sep" }));
      continue;
    }
    const row = h("button", { class: "mi" + (item.active ? " active" : "") + (item.disabled ? " disabled" : "") + (item.danger ? " danger" : ""), role: "menuitem" }, h("span", { class: "check" }, item.active ? svg("check") : ""), item.icon ? svg(item.icon) : null, h("span", {}, item.label), item.hint ? h("small", {}, item.hint) : null);
    if (item.side) {
      const side = h("span", { class: "side" });
      for (const control of item.side) {
        const button = h("button", { class: control.on ? "on" : "", title: control.title, onclick: (event) => { event.stopPropagation(); control.onClick(); } }, svg(control.icon));
        side.append(button);
      }
      row.append(side);
    }
    row.addEventListener("click", (event) => {
      if (item.disabled) return;
      if (event.target.closest(".side")) return;
      closeMenu();
      if (item.onClick) item.onClick();
    });
    menu.append(row);
  }
  menu.style.visibility = "hidden";
  document.body.append(menu);
  const rect = anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  let left = align === "right" ? rect.right - width : rect.left;
  left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
  let top = rect.bottom + offset;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - offset);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.style.visibility = "";
  activeMenu = menu;
  const onDown = (event) => {
    if (!menu.contains(event.target) && !anchor.contains(event.target)) closeMenu();
  };
  const onKey = (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      closeMenu();
    }
  };
  const onScroll = () => closeMenu();
  setTimeout(() => {
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onScroll);
    window.addEventListener("scroll", onScroll, true);
  }, 0);
  menuCleanup = () => {
    menu.remove();
    document.removeEventListener("mousedown", onDown);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", onScroll);
    window.removeEventListener("scroll", onScroll, true);
  };
  return menu;
}

let loadingBar = null;
let pending = 0;

export function loading(start) {
  if (!loadingBar) loadingBar = h("div", { class: "loading-bar" });
  if (!loadingBar.isConnected) document.body.append(loadingBar);
  pending = Math.max(0, pending + (start ? 1 : -1));
  if (pending > 0) {
    loadingBar.style.opacity = "1";
    loadingBar.style.width = "70%";
  } else {
    loadingBar.style.width = "100%";
    setTimeout(() => {
      if (pending === 0) {
        loadingBar.style.opacity = "0";
        loadingBar.style.width = "0";
      }
    }, 250);
  }
}

export function switchControl(label, checked, onChange, hint = "") {
  const input = h("input", { type: "checkbox", checked, onchange: () => onChange(input.checked) });
  return h("div", { class: "setting" }, h("div", { class: "text" }, h("b", {}, label), hint ? h("small", {}, hint) : null), h("label", { class: "switch" }, input, h("span")));
}

export function selectControl(label, value, choices, onChange, hint = "") {
  const select = h("select", { class: "select", onchange: () => onChange(select.value) }, ...choices.map(([v, l]) => h("option", { value: v, selected: v === value }, l)));
  return h("div", { class: "setting" }, h("div", { class: "text" }, h("b", {}, label), hint ? h("small", {}, hint) : null), select);
}

export { clear };
