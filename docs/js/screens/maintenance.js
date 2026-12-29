// Maintenance screen (MaintenanceScreen.kt), reached with five quick taps on the Settings banner:
// connection status, this browser's Firebase ID and member ID, the test-database switch, and the
// room creator's member removal.
import { state, on } from "../state.js";
import { store, testMode } from "../env.js";
import { t, esc, $, toast, openDialog, ICONS } from "../ui/dom.js";
import { switchRow } from "../ui/components.js";
import { byCodePoint } from "../roomdata.js";
import { goTab } from "../ui/router.js";
import * as session from "../session.js";

export function mount(el) {
  const offs = [
    on(["lang", "serverConnected", "firebaseId", "memberId", "members", "creatorMemberId", "roomCode"], () => render(el)),
  ];
  render(el);
  return () => offs.forEach(off => off());
}

function render(el) {
  const s = t();
  const status = state.serverConnected == null ? ["checking", s.maintenanceStatusChecking]
    : state.serverConnected && navigator.onLine ? ["online", s.maintenanceStatusOnline]
    : ["offline", s.maintenanceStatusOffline];
  const isCreator = state.roomCode != null && state.creatorMemberId === state.memberId;
  const creatorName = state.creatorMemberId ? state.members[state.creatorMemberId] : null;
  el.innerHTML = `
    <div class="maint">
      <header class="top-bar">
        <button class="icon-btn" id="m-back" aria-label="${esc(s.back)}">${ICONS.back}</button>
        <h1>${esc(s.maintenanceMode)}</h1>
      </header>
      <div class="maint-body">
        <div class="maint-section-head">
          <h2>${esc(s.maintenanceSectionStatus)}</h2>
          <button class="icon-btn" id="m-refresh" aria-label="${esc(s.maintenanceRefresh)}">${ICONS.refresh}</button>
        </div>
        <div class="status-row"><span class="k">${esc(s.maintenanceFirestoreStatus)}</span>
          <span class="v"><i class="dot ${status[0]}"></i>${esc(status[1])}</span></div>
        <div class="kv"><span class="k">${esc(s.maintenanceFirebaseId)}</span><code>${esc(state.firebaseId ?? "—")}</code></div>
        <div class="kv"><span class="k">${esc(s.maintenanceMemberId)}</span><code>${esc(state.memberId ?? "—")}</code></div>
        <hr>
        <h2>${esc(s.maintenanceSectionTools)}</h2>
        ${switchRow({ id: "m-test", title: s.maintenanceTestDatabase, hint: s.maintenanceTestDatabaseHint, checked: testMode })}
        <div class="tool-row">
          <div class="switch-text"><span class="switch-title">${esc(s.removeMembers)}</span>
            <small>${esc(s.removeMembersHint(creatorName))}</small></div>
          <button class="danger-btn" id="m-remove" ${isCreator ? "" : "disabled"}>${esc(s.remove)}</button>
        </div>
      </div>
    </div>`;
  $("#m-back", el).addEventListener("click", () => goTab("profile"));
  // A fresh check means waiting for the next snapshot; reloading the page is the honest refresh.
  $("#m-refresh", el).addEventListener("click", () => location.reload());
  $("#m-test", el).addEventListener("change", e => {
    e.target.checked = testMode;   // the switch flips only after the reload
    openDialog({
      className: "m-dlg",
      title: testMode ? s.switchToProduction : s.switchToTest,
      content: `<p>${esc(s.switchDatabaseBody)}</p>`,
      buttons: [
        { label: s.cancel, kind: "text" },
        { label: s.switchAndReload, kind: "text", action: () => { store.set("testMode", testMode ? null : "1"); location.reload(); return false; } },
      ],
    });
  });
  $("#m-remove", el).addEventListener("click", memberListDialog);
}

// Only reachable by the room creator (the Remove button is disabled otherwise).
function memberListDialog() {
  const s = t();
  const others = Object.entries(state.members)
    .filter(([id]) => id !== state.memberId)
    .sort(([, a], [, b]) => byCodePoint(a, b));
  const { el, close } = openDialog({
    className: "m-dlg",
    title: s.removeMembersSelectTitle,
    content: others.length
      ? `<div class="member-list">${others.map(([id, name]) => `<button data-id="${esc(id)}">${esc(name)}</button>`).join("")}</div>`
      : `<p class="faint">—</p>`,
    buttons: [{ label: s.cancel, kind: "text" }],
  });
  el.querySelectorAll(".member-list button").forEach(b => b.addEventListener("click", () => {
    const id = b.dataset.id;
    close();
    confirmRemoval(id, state.members[id]);
  }));
}

// Type YES to confirm; the dialog stays open while the removal runs.
function confirmRemoval(memberId, name) {
  const s = t();
  const { el, entry } = openDialog({
    className: "m-dlg",
    title: name,
    content: `<p>${esc(s.removeMembersConfirmBody(name))}</p>
      <label class="ofield plain"><input name="confirm" autocomplete="off" placeholder=" "></label>
      <div class="progress-line" hidden></div>`,
    buttons: [
      { label: s.cancel, kind: "text" },
      {
        label: s.remove, kind: "danger", disabled: true, action: async () => {
          // Like the app: no outside tap or Escape while removing, and the field locked.
          entry.dismissable = false;
          el.querySelector("input").disabled = true;
          el.querySelectorAll(".dlg-btn").forEach(b => { b.disabled = true; });
          el.querySelector(".progress-line").hidden = false;
          try {
            await session.removeMember(memberId, name);
            toast(s.removeMembersSuccess);
          } catch {
            toast(s.removeMembersFailed);
          }
        },
      },
    ],
  });
  const input = el.querySelector("input");
  const removeBtn = el.querySelectorAll(".dlg-btn")[1];
  input.addEventListener("input", () => {
    removeBtn.disabled = input.value.trim().toUpperCase() !== s.removeMembersConfirmWord;
  });
  input.focus();
}
