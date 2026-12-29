// The comment feed (CommentFeedSheet.kt): a bottom sheet above the nav bar with every comment on
// the show. Collapsed it's a handle (count, "N new", the newest comment sliding in); tapping it or
// dragging it up opens the sheet, with two pages: By country (reverse running order) and Latest
// (comments seen arriving, newest first), swiped sideways or picked in the tab pill. It closes by
// dragging the handle down, pulling the list down from its top, tapping the handle or the scrim,
// and Back. Everything on screen while it's open counts as read.
import { state } from "../state.js";
import { t, esc, $, openLayer, ICONS } from "../ui/dom.js";
import { countryFlag, translateCountry } from "../../i18n.js";
import { splitComments, memberColors, commentKey, byCodePoint } from "../roomdata.js";
import * as session from "../session.js";
import { heatColor, avatar } from "./picker.js";
import { cubicBezier, FAST_OUT_SLOW_IN, CSS_FAST_OUT_SLOW_IN } from "../ui/anim.js";

const easeSheet = cubicBezier(FAST_OUT_SLOW_IN);

const PEEK = 48;               // collapsed height (CommentFeedPeekHeight)
const EXPANDED_FRACTION = 0.85;
const FLING = 0.6;             // px per ms (the app's 600 px/s)
const PREVIEW_SLIDE_MS = 350;

export function mountFeed(screenEl) {
  const scrim = document.createElement("div");
  scrim.className = "feed-scrim";
  const sheet = document.createElement("section");
  sheet.className = "feed-sheet";
  sheet.hidden = scrim.hidden = true;
  sheet.innerHTML = `
    <div class="feed-handle" role="button" tabindex="0">
      <span class="grab"></span>
      <div class="feed-collapsed">
        <span class="feed-count"></span>
        <span class="new-badge-box"></span>
        <span class="feed-preview"></span>
        <span class="feed-caret">⌃</span>
      </div>
      <div class="feed-expanded">
        <span class="feed-title"></span>
        <span class="feed-tabs"><i class="feed-tab-hl"></i><button class="feed-tab" data-page="0"></button><button class="feed-tab" data-page="1"></button></span>
      </div>
    </div>
    <div class="feed-pages">
      <div class="feed-page" data-page="0"></div>
      <div class="feed-page" data-page="1"></div>
    </div>`;
  // Clipped to the area above the nav bar, so the collapsed sheet's body never covers it.
  const clip = document.createElement("div");
  clip.className = "feed-clip";
  clip.append(sheet);
  document.body.append(scrim, clip);
  const handle = $(".feed-handle", sheet);
  const pages = $(".feed-pages", sheet);
  const pageEls = [...sheet.querySelectorAll(".feed-page")];
  const tabs = [...sheet.querySelectorAll(".feed-tab")];
  const hl = $(".feed-tab-hl", sheet);

  let view = null;
  let comments = [];
  let progress = 0;            // 0 = collapsed, 1 = open
  let expanded = false;
  let closeLayer = null;
  let anim = null;
  let newKeys = new Set();     // tagged NEW: unread when it opened plus anything arriving while open
  let previewKey = undefined;
  let badgeShown = false;
  const renderedKeys = [null, null];

  // ── Opening and closing ──
  const travel = () => sheet.offsetHeight - PEEK;
  const apply = () => {
    sheet.style.setProperty("--p", progress);
    sheet.style.transform = `translateY(${(1 - progress) * travel()}px)`;
    scrim.style.opacity = String(progress);
    scrim.classList.toggle("active", progress > 0.01);
    sheet.classList.toggle("half-open", progress >= 0.5);
  };
  const animateTo = (target, ms = 250) => {
    cancelAnimationFrame(anim);
    const from = progress;
    const start = performance.now();
    const step = now => {
      const k = Math.min(1, (now - start) / ms);
      progress = from + (target - from) * easeSheet(k);
      apply();
      if (k < 1) anim = requestAnimationFrame(step);
    };
    anim = requestAnimationFrame(step);
  };
  const expand = () => {
    animateTo(1);
    if (expanded) return;
    expanded = true;
    newKeys = new Set(view?.unread ?? []);
    if (newKeys.size) session.markCommentsRead(null);
    render();
    // Back closes it, like a dialog.
    closeLayer = openLayer(() => {
      closeLayer = null;
      expanded = false;
      newKeys = new Set();
      animateTo(0);
      render();
    });
  };
  const collapse = () => {
    if (closeLayer) closeLayer();
    else animateTo(0);
  };
  // After a drag: open or closed from the fling speed, or else the nearer end.
  const settle = velocity => {
    const open = velocity < -FLING ? true : velocity > FLING ? false : progress > 0.5;
    if (open) expand();
    else if (expanded) collapse();
    else animateTo(0, 200);
  };
  const dragBy = dy => {
    cancelAnimationFrame(anim);
    progress = Math.min(1, Math.max(0, progress - dy / travel()));
    apply();
  };

  // Dragging the handle (pointer events cover mouse and touch; touch-action: none on the handle).
  let drag = null;
  handle.addEventListener("pointerdown", e => {
    if (e.target.closest(".feed-tab")) return;
    // No text selection or drag and drop alongside: in WebKit they took over a mouse drag.
    if (e.pointerType === "mouse") e.preventDefault();
    drag ={ y: e.clientY, t: e.timeStamp, v: 0, moved: false };
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener("pointermove", e => {
    if (!drag) return;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.abs(dy) < 6) return;
    drag.moved = true;
    drag.v = dy / Math.max(1, e.timeStamp - drag.t);
    drag.y = e.clientY;
    drag.t = e.timeStamp;
    dragBy(dy);
  });
  const endDrag = () => {
    if (drag?.moved) settle(drag.v);
    drag = drag?.moved ? { ...drag, justDragged: true } : null;
  };
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);
  handle.addEventListener("click", e => {
    if (drag?.justDragged) { drag = null; return; }
    drag = null;
    if (e.target.closest(".feed-tab")) return;
    if (expanded) collapse(); else expand();
  });
  handle.addEventListener("keydown", e => {
    if (e.target === handle && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); expanded ? collapse() : expand(); }
  });
  scrim.addEventListener("click", collapse);

  // Pulling a list down from its top closes the sheet; once pulled partway, pushing up restores it
  // first. Only vertical touch gestures count, so the sideways page swipe is left alone.
  pageEls.forEach(page => {
    let touch = null;
    page.addEventListener("touchstart", e => {
      const p = e.touches[0];
      touch = { x: p.clientX, y: p.clientY, t: e.timeStamp, v: 0, axis: null, pulling: false };
    }, { passive: true });
    page.addEventListener("touchmove", e => {
      if (!touch || e.touches.length > 1) return;
      const p = e.touches[0];
      const dx = p.clientX - touch.x;
      const dy = p.clientY - touch.y;
      if (!touch.axis) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        touch.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      }
      if (touch.axis !== "y") return;
      if (touch.pulling || (dy > 0 && page.scrollTop <= 0) || (dy < 0 && progress < 1)) {
        touch.pulling = true;
        e.preventDefault();
        touch.v = dy / Math.max(1, e.timeStamp - touch.t);
        dragBy(dy);
      }
      touch.x = p.clientX;
      touch.y = p.clientY;
      touch.t = e.timeStamp;
    }, { passive: false });
    const end = () => {
      if (touch?.pulling) settle(touch.v);
      touch = null;
    };
    page.addEventListener("touchend", end);
    page.addEventListener("touchcancel", end);
  });

  // ── Tabs: the highlight follows the page swipe ──
  const tabFraction = () => Math.min(1, Math.max(0, pages.scrollLeft / Math.max(1, pages.clientWidth)));
  const placeHighlight = () => {
    const k = tabFraction();
    const [a, b] = tabs.map(tb => ({ x: tb.offsetLeft, w: tb.offsetWidth }));
    hl.style.left = `${a.x + (b.x - a.x) * k}px`;
    hl.style.width = `${a.w + (b.w - a.w) * k}px`;
    tabs.forEach((tb, i) => tb.classList.toggle("selected", Math.round(k) === i));
  };
  pages.addEventListener("scroll", placeHighlight, { passive: true });
  tabs.forEach(tb => tb.addEventListener("click", () =>
    pages.scrollTo({ left: Number(tb.dataset.page) * pages.clientWidth, behavior: "smooth" })));
  const onResize = () => { apply(); placeHighlight(); };
  addEventListener("resize", onResize);
  // The tabs are in the part that stays display:none until the sheet is half open, so measure
  // them again whenever they get a size.
  const tabsObserver = new ResizeObserver(placeHighlight);
  tabsObserver.observe($(".feed-tabs", sheet));

  // ── Content ──
  function feedComments() {
    const me = view.me;
    const { visible, hidden } = splitComments(view.sv, state.comments, me);
    const colors = memberColors(Object.keys(state.members), me);
    const unread = new Set(view.unread);
    const list = [];
    const add = (order, id, text, locked) => {
      const p = view.participants.find(x => String(x.order) === String(order));
      if (!p) return;
      const key = commentKey(order, id);
      list.push({
        key, order: p.order, flag: countryFlag(p.country), country: translateCountry(state.lang, p.country), id,
        name: state.members[id] ?? "?", color: colors[id] ?? "#06B6D4",
        points: locked ? null : view.votes[order]?.[id] ?? null, text, locked,
        seenAt: state.commentSeenAt[key] ?? null, isNew: !locked && (newKeys.has(key) || unread.has(key)),
      });
    };
    for (const [order, ids] of Object.entries(hidden)) ids.forEach(id => add(order, id, "", true));
    for (const [order, byId] of Object.entries(visible)) Object.entries(byId).forEach(([id, text]) => add(order, id, text, false));
    return list;
  }

  const item = (c, meta) => `
    <div class="feed-item" data-key="${esc(c.key)}">
      ${avatar(c.name, c.color)}
      ${c.locked ? `<span class="pts-chip lock">${ICONS.lock}</span>`
        : c.points != null ? `<span class="pts-chip" style="background:${heatColor(c.points)}">${c.points}</span>`
        : `<span class="pts-chip none">–</span>`}
      <div class="feed-body">
        ${c.locked ? "" : `<div class="feed-text">${esc(c.text)}${c.isNew ? `&nbsp;<span class="new-tag">&nbsp;${esc(t().commentNewTag)}&nbsp;</span>` : ""}</div>`}
        ${meta ? `<div class="feed-meta">${esc(meta)}</div>` : ""}
      </div>
    </div>`;

  // Redraws a page at the same scroll offset, which keeps the list pinned by position like the app's
  // requestScrollToItem: items that weren't there before fade in, and those that moved slide from
  // where they were (the app's animateItem, tween(400) for both).
  const ITEM_ANIM = { duration: 400, easing: "cubic-bezier(.4,0,.2,1)" };
  const fill = (i, html) => {
    const page = pageEls[i];
    const before = renderedKeys[i];
    const wasTop = new Map([...page.querySelectorAll("[data-key]")].map(e => [e.dataset.key, e.getBoundingClientRect().top]));
    page.innerHTML = html;
    const els = [...page.querySelectorAll("[data-key]")];
    if (before) els.forEach(e => {
      const was = wasTop.get(e.dataset.key);
      if (!before.has(e.dataset.key)) e.animate([{ opacity: 0 }, { opacity: 1 }], ITEM_ANIM);
      else if (was !== undefined && was !== e.getBoundingClientRect().top) {
        e.animate([{ transform: `translateY(${was - e.getBoundingClientRect().top}px)` }, { transform: "none" }], ITEM_ANIM);
      }
    });
    renderedKeys[i] = new Set(els.map(e => e.dataset.key));
  };

  function renderPages() {
    const s = t();
    const groups = new Map();
    [...comments].sort((a, b) => b.order - a.order).forEach(c => {
      if (!groups.has(c.order)) groups.set(c.order, []);
      groups.get(c.order).push(c);
    });
    fill(0, [...groups.values()].map(group => `
      <div class="feed-group" data-key="h_${group[0].order}">${group[0].order} ${group[0].flag} ${esc(group[0].country)}</div>
      ${group.sort((a, b) => byCodePoint(a.name, b.name)).map(c => item(c, null)).join("")}`).join(""));
    const latest = comments.filter(c => c.seenAt != null).sort((a, b) => b.seenAt - a.seenAt);
    fill(1, latest.length ? latest.map(c => item(c, `${c.flag} ${c.country}`)).join("")
      : `<p class="feed-empty">${esc(s.commentsFeedEmpty)}</p>`);
  }

  function renderHandle() {
    const s = t();
    $(".feed-count", sheet).textContent = `💬 ${comments.length}`;
    $(".feed-title", sheet).textContent = `💬 ${s.commentsFeedTitle}`;
    tabs[0].textContent = s.commentsFeedByCountry;
    tabs[1].textContent = s.commentsFeedLatest;
    // "N new" slides in with the first unread comment; later ones only change the count. It goes
    // at once, so it never shows a zero on the way out.
    const unread = view.unread.length;
    const badgeBox = $(".new-badge-box", sheet);
    if (unread > 0) {
      badgeBox.innerHTML = `<span class="new-badge">${esc(s.commentsNew(unread))}</span>`;
      if (!badgeShown) slideIn(badgeBox.firstElementChild);
    } else badgeBox.replaceChildren();
    badgeShown = unread > 0;
    // The newest readable comment pushes the previous preview up and out.
    const newest = comments.filter(c => c.seenAt != null && !c.locked).sort((a, b) => b.seenAt - a.seenAt)[0];
    const key = newest ? `${newest.key}_${newest.seenAt}` : null;
    const box = $(".feed-preview", sheet);
    const text = newest ? `${s.commentByOn(newest.name, newest.flag)}: ${newest.text}` : "";
    if (key !== previewKey) {
      const line = document.createElement("span");
      line.className = "preview-line";
      line.textContent = text;
      const old = [...box.children];
      box.append(line);
      if (previewKey !== undefined && newest) {
        slideIn(line);
        old.forEach(o => o.animate([{ transform: "none", opacity: 1 }, { transform: "translateY(-100%)", opacity: 0 }],
          { duration: PREVIEW_SLIDE_MS, easing: CSS_FAST_OUT_SLOW_IN }).finished.then(() => o.remove(), () => o.remove()));
      } else old.forEach(o => o.remove());
      previewKey = key;
    } else if (box.lastElementChild) {
      box.lastElementChild.textContent = text;   // language switch
    }
  }
  const slideIn = el => el.animate([{ transform: "translateY(100%)", opacity: 0 }, { transform: "none", opacity: 1 }],
    { duration: PREVIEW_SLIDE_MS, easing: CSS_FAST_OUT_SLOW_IN });

  function render() {
    if (!view) return;
    comments = feedComments();
    renderHandle();
    renderPages();
  }

  return {
    update(v) {
      view = v;
      const has = !!v && v.sv.loaded && Object.values(state.comments).some(byId => Object.keys(byId).length);
      // The handle goes with the last comment, so don't leave the sheet open behind it.
      if (!has) {
        if (expanded) collapse();
        sheet.hidden = scrim.hidden = true;
        screenEl.classList.remove("has-feed");
        return;
      }
      const wasHidden = sheet.hidden;
      sheet.hidden = scrim.hidden = false;
      screenEl.classList.add("has-feed");
      // While it's open, whatever arrives is on screen: tag it NEW and count it as read.
      if (expanded && v.unread.length) {
        v.unread.forEach(k => newKeys.add(k));
        session.markCommentsRead(null);
        return;   // markCommentsRead() changes the state, which calls update() again
      }
      render();
      if (wasHidden) {
        apply();
        placeHighlight();
        // During a tab switch's fade-in, the handle fades in with the screen (it sits outside it). Same start
        // time once the fade has one: copying currentTime alone lags by a frame, and WebKit back-dates a fade
        // started while the page is busy to when it was created, so the handle lagged by the whole mount.
        const fade = screenEl.getAnimations()[0];
        if (fade) {
          const a = clip.animate([{ opacity: 0 }, { opacity: 1 }], fade.effect.getTiming());
          a.currentTime = fade.currentTime;
          fade.ready.then(() => { a.startTime = fade.startTime; });
        }
      }
    },
    unmount() {
      cancelAnimationFrame(anim);
      removeEventListener("resize", onResize);
      tabsObserver.disconnect();
      if (closeLayer) closeLayer();
      scrim.remove();
      clip.remove();
    },
  };
}
