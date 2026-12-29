// The bottom nav bar, styled like the app's TicketNavBar.kt: a torn admission ticket with a
// perforated top edge; the active tab "stamps" onto a tilted colour block in that tab's own hue.
// The TEST and OFFLINE tags sit on the perforated edge.
import { state, on, isReady } from "../state.js";
import { testMode } from "../env.js";
import { t, toast } from "./dom.js";
import { goTab } from "./router.js";
import { CSS_FAST_OUT_SLOW_IN, springKeyframes } from "./anim.js";
import { toggleStorySeen } from "../screens/aftershow.js";

// Glyphs drawn on a 24-unit grid, as in TicketNavBar.kt (22 dp icons).
const GLYPHS = {
  profile: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="12" cy="8" r="3.5"/><path d="M4.5 19.5Q12 9 19.5 19.5"/></svg>`,
  points: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.4" fill="none" stroke="currentColor" stroke-width="1.96"/>
      <text x="12" y="12" text-anchor="middle" dominant-baseline="central" fill="currentColor" font-size="9.1" font-weight="800">12</text></svg>`,
  // A ranked list: a star on the top row, dots below.
  summary: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
      <path d="M5.6 3L6.42 5.17L8.74 5.28L6.93 6.73L7.54 8.97L5.6 7.7L3.66 8.97L4.27 6.73L2.46 5.28L4.78 5.17Z" fill="currentColor" stroke="none"/>
      <path d="M11 6.5H20.5M11 12.5H18.5M11 18.5H16"/>
      <circle cx="5.6" cy="12.5" r="1.3" fill="currentColor" stroke="none"/><circle cx="5.6" cy="18.5" r="1.3" fill="currentColor" stroke="none"/></svg>`,
  aftershow: `<svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="currentColor">
      <path d="M12 2.6V6M12 18v3.4M21.4 12H18M6 12H2.6M18.5 5.5l-2.4 2.4M7.9 16.1l-2.4 2.4M18.5 18.5l-2.4-2.4M7.9 7.9 5.5 5.5"/>
      <circle cx="12" cy="12" r="2.6" stroke="none"/></svg>`,
};

const TABS = ["profile", "points", "summary", "aftershow"];
const LABEL = { profile: "profileTab", points: "pointsTab", summary: "summaryTab", aftershow: "aftershowTab" };

const enabled = tab => tab === "profile" || isReady();

export function initNavBar(el) {
  el.innerHTML = `
    <div class="nav-tags"><span class="edge-tag test" ${testMode ? "" : "hidden"}>TEST</span><span class="edge-tag offline" hidden></span></div>
    <div class="nav-perf" aria-hidden="true"></div>
    <div class="nav-row" role="tablist">
      <div class="nav-stub" aria-hidden="true"></div>
      ${TABS.map(tab => `<button class="nav-tab" role="tab" data-tab="${tab}">
        <span class="nav-glyph">${GLYPHS[tab]}</span><span class="nav-label"></span></button>`).join("")}
    </div>`;
  let longPressed = false;
  el.querySelectorAll(".nav-tab").forEach(b => b.addEventListener("click", () => {
    if (longPressed && b.dataset.tab === "aftershow") { longPressed = false; return; }   // the long press's own click
    goTab(b.dataset.tab);
  }));

  // Developer shortcut: a long press on the Aftershow tab resets / skips the first-viewing story for
  // the current results year (toast confirms), then opens the tab.
  const aftershowTab = el.querySelector(".nav-tab[data-tab=aftershow]");
  let press = null;
  const cancelPress = () => { if (press) { clearTimeout(press.timer); press = null; } };
  aftershowTab.addEventListener("pointerdown", e => {
    if (aftershowTab.disabled || e.button > 0) return;
    longPressed = false;
    press = { x: e.clientX, y: e.clientY, timer: setTimeout(() => {
      press = null;
      longPressed = true;
      const seen = toggleStorySeen();
      if (seen != null) toast(seen ? t().aftershowStorySkipped : t().aftershowStoryReset);
      goTab("aftershow");
    }, 400) };   // the long-press timeout of Android's ViewConfiguration
  });
  aftershowTab.addEventListener("pointermove", e => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8) cancelPress();
  });
  ["pointerup", "pointercancel", "pointerleave"].forEach(type => aftershowTab.addEventListener(type, cancelPress));
  aftershowTab.addEventListener("contextmenu", e => e.preventDefault());

  // Tabs unlock with a pop and glow, but not when a saved room is restored at startup.
  let previous = null;
  const render = () => {
    const s = t();
    // On Maintenance no tab is selected; the stub stays under Settings (indexOfFirst … coerceAtLeast(0)).
    const selected = TABS.includes(state.tab) ? state.tab : null;
    el.querySelector(".nav-row").dataset.selected = selected ?? "profile";
    el.querySelectorAll(".nav-tab").forEach(b => {
      const tab = b.dataset.tab;
      const on = enabled(tab);
      b.disabled = !on;
      b.setAttribute("aria-selected", String(tab === selected));
      b.classList.toggle("selected", tab === selected);
      b.classList.toggle("highlight", tab === "aftershow" && on && state.resultsAvailable);
      if (previous && on && !previous[tab] && state.phase === "ready") {
        b.classList.remove("unlock");
        void b.offsetWidth;   // restart the animation
        b.classList.add("unlock");
        // Pop: tween(200) up to 1.45, then spring(MediumBouncy, StiffnessLow) back to 1.
        b.animate([{ transform: "scale(1)" }, { transform: "scale(1.45)" }], { duration: 200, easing: CSS_FAST_OUT_SLOW_IN })
          .finished.then(() => {
            const back = springKeyframes(x => ({ transform: `scale(${1.45 - 0.45 * x})` }), { damping: 0.5, stiffness: 200 });
            b.animate(back.keyframes, back.duration);
          }, () => {});
      }
      b.querySelector(".nav-label").textContent = (tab === "aftershow" ? "Aftershow" : s[LABEL[tab]]).toUpperCase();
    });
    if (state.phase === "ready") previous = Object.fromEntries(TABS.map(tab => [tab, enabled(tab)]));
    const offline = el.querySelector(".edge-tag.offline");
    offline.textContent = s.offline;
    offline.hidden = !state.offline;
  };
  on(["tab", "lang", "roomCode", "username", "showId", "shows", "resultsAvailable", "offline", "phase"], render);
  render();
  el.hidden = false;
}
