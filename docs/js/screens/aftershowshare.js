// The Aftershow's share images (AfterShowScreen.kt's capture): "All cards" (every card at its end
// state in one tall image, two columns under the map card, twice the screen's width) and the
// "Summary card (9:16)" (SummaryCard: 1080 × 1920 px). Both end with the app logo.
//
// The image is laid out as HTML off screen (built by the same card builders as the pager), then
// drawn into a canvas through an SVG <foreignObject>: the page's style sheets go into the SVG with
// the fonts embedded as data URLs (an SVG image can't load anything), images are replaced by
// data-URL copies, and canvases are painted onto the result afterwards. Usernames reach the markup
// only through esc().
import { esc, $, $$ } from "../ui/dom.js";
import { countryFlag, translateCountry } from "../../i18n.js";
import { CARDS, GLOW, kotlinRandom } from "./aftershowcards.js";
import { summaryTiles, namesLine, balancedColumns } from "../aftershowstats.js";
import { drawHeatMap } from "../ui/heatmap.js";

const ON_SURFACE_VAR = "#B8B0D8";
const SUMMARY_W = 360, SUMMARY_H = 640, SUMMARY_SCALE = 3;   // 360 × 640 dp → 1080 × 1920 px
// iPhone Safari refuses canvases over 16,777,216 pixels; the tall image is scaled down to fit.
const MAX_PIXELS = 16_000_000;
const LOGO = "assets/est_banner_short.png";
const LOGO_TRANSPARENT = "assets/est_banner_short_transparent.png";

/**
 * Renders the image and returns it as a PNG Blob. format: "all" | "summary". ctx: { s, lang, heat,
 * ui } as for the cards (the map's spread is the one set on the screen, so the image matches it).
 */
export async function renderShareImage(format, data, ctx) {
  const host = document.createElement("div");
  host.className = "as-export-host";
  host.setAttribute("aria-hidden", "true");
  document.body.append(host);
  try {
    const built = format === "summary" ? buildSummary(host, data, ctx) : buildAllCards(host, data, ctx);
    await Promise.all($$("img", host).map(img => img.decode().catch(() => {})));
    const { el, width, height, scale, rootPx } = built.finish();
    const { svg, canvases } = await toSvg(el, width, height, scale, rootPx);
    const img = new Image();
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    await img.decode();
    // decode() doesn't wait for the image's embedded fonts (data URLs, decoded after the image
    // loads): drawn at once, the text came out in a fallback font. 50 ms was enough on the test
    // phone; the image updates itself once its fonts are in.
    await new Promise(resolve => setTimeout(resolve, 300));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const g = canvas.getContext("2d");
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    paintCanvases(g, canvases, scale);
    return await new Promise((resolve, reject) =>
      canvas.toBlob(b => b ? resolve(b) : reject(new Error("toBlob failed")), "image/png"));
  } finally {
    host.remove();
  }
}

// ── All cards ────────────────────────────────────────────────────────────────

// AfterShowContent: the map card with both maps, then the other cards in two balanced columns, then
// the logo. Twice the screen's width, so each column is about a phone's width.
function buildAllCards(host, data, ctx) {
  const screen = $(".screen")?.clientWidth || Math.min(innerWidth, 600);
  const width = 2 * screen;
  const c = { ...ctx, export: true, ui: { ...ctx.ui, sort: null }, scale: devicePixelRatio || 1 };
  const el = document.createElement("div");
  el.className = "as-export";
  el.style.width = `${width}px`;
  el.innerHTML = `<div class="as-slot ex-map"></div><div class="ex-cols"><div class="ex-col"></div><div class="ex-col"></div></div>
    <div class="ex-foot"><img src="${LOGO}" alt=""></div>`;
  host.append(el);
  const [left, right] = $$(".ex-col", el);
  const controllers = [CARDS[0].build($(".ex-map", el), data, c)];
  const slots = CARDS.slice(1).map(card => {
    const slot = document.createElement("div");
    slot.className = "as-slot ex-slot";
    left.append(slot);
    controllers.push(card.build(slot, data, c));
    return slot;
  });
  return {
    finish() {
      controllers.forEach(k => k.redraw?.());   // lay out the bars before measuring
      const inRight = balancedColumns(slots.map(s => s.getBoundingClientRect().height));
      slots.forEach((slot, i) => (inRight[i] ? right : left).append(slot));
      const height = Math.ceil(el.getBoundingClientRect().height);
      c.scale = Math.min(devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / (width * height)));
      controllers.forEach(k => k.redraw?.());
      const rootPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      return { el, width, height, scale: c.scale, rootPx };
    },
  };
}

// ── Summary card (9:16) ──────────────────────────────────────────────────────

// SummaryCard: lockup, official podium with the group's ranks, both maps, the top 10 / top 5 overlap
// and the highlight tiles that apply. Fixed size in px (the app fixes density and font scale), with
// any spare height shared out between the panels.
function buildSummary(host, data, ctx) {
  const { s, lang } = ctx;
  const flagOf = order => { const p = data.orderToParticipant.get(order); return p ? countryFlag(p.country) : "🏳️"; };
  const nameOf = order => { const p = data.orderToParticipant.get(order); return p ? translateCountry(lang, p.country) : s.aftershowCountryFallback(order); };
  const countryLine = order => data.orderToParticipant.get(order) ? `${flagOf(order)}  ${nameOf(order)}` : nameOf(order);
  const panel = (accent, body, cls = "") => `<div class="sm-panel ${cls}" style="--accent-border:${rgbaHex(accent, 0.25)}">${body}</div>`;
  const label = (text, color) => `<div class="sm-label" style="color:${color}">${esc(text.toUpperCase())}</div>`;
  const detail = (text, color) => `<div class="sm-detail" style="color:${color}">${esc(text)}</div>`;
  const gap = weight => `<i class="sm-gap" style="flex-grow:${weight}"></i>`;

  const podium = panel(GLOW.green, `<div class="sm-podium">${[[2, "🥈"], [1, "🥇"], [3, "🥉"]].map(([rank, medal]) => {
    const order = data.officialTop3ByRank.get(rank);
    const p = order != null ? data.orderToParticipant.get(order) : null;
    const name = p ? translateCountry(lang, p.country) : order != null ? s.aftershowCountryFallback(order) : "";
    return `<div class="sm-place${rank === 1 ? " winner" : ""}">
      <div class="sm-flag"><span>${p ? countryFlag(p.country) : "🏳️"}</span><span class="sm-medal">${medal}</span></div>
      <div class="sm-country">${esc(name)}</div>
      ${data.hasVotes && order != null ? detail(s.aftershowSummaryGroupRank(data.userRanks.get(order) ?? null), GLOW.orange) : ""}</div>`;
  }).join("")}</div>`);

  const mapPanel = (key, text, color) => `<div class="sm-map${data.hasVotes ? "" : " alone"}" data-map="${key}">
    ${label(text, color)}<canvas class="heatmap"></canvas></div>`;
  const maps = panel(GLOW.indigo, `<div class="sm-maps">${data.hasVotes ? mapPanel("room", s.aftershowMapYourGroup, GLOW.pink) : ""}${
    mapPanel("official", s.aftershowMapOfficial, GLOW.teal)}</div>`);

  const stat = (value, text, color) => `<div class="sm-stat" style="--c:${color}"><b>${value}</b><span>${text}</span></div>`;
  const shared = panel(GLOW.pink, `<div class="sm-shared"><div class="sm-shared-text">${label(s.aftershowSharedFeelings, GLOW.pink)}
    <div class="sm-hint">${esc(s.aftershowSummaryOverlapHint)}</div></div>
    ${stat(`${data.groupOverlap10}/10`, "TOP 10", GLOW.purple)}${stat(`${data.groupOverlap5}/5`, "TOP 5", GLOW.pink)}</div>`);

  const rankDetail = order => `<div class="sm-details">${detail(`${s.aftershowColGroup} #${data.userRanks.get(order) ?? 0}`, GLOW.orange)}${
    detail(`${s.aftershowColOfficial} #${data.officialRanks.get(order) ?? 0}`, ON_SURFACE_VAR)}</div>`;
  const range = ss => ss.points[0] === ss.points.at(-1) ? `${ss.points[0]}` : `${ss.points[0]}–${ss.points.at(-1)}`;
  const tile = t => {
    const [text, accent, headline, more] = {
      bestGuesser: () => [s.aftershowSummaryBestGuesser, GLOW.purple, namesLine(t.names), detail(s.aftershowPts(t.score), GLOW.purple)],
      closest: () => [s.aftershowSummaryClosestMatch, GLOW.pink, t.username, detail(s.aftershowSummaryTop10Match(t.top10), GLOW.pink)],
      surprise: () => [s.aftershowBiggestSurprise, GLOW.orange, countryLine(t.order), rankDetail(t.order)],
      robbed: () => [s.aftershowMostRobbed, GLOW.orange, countryLine(t.order), rankDetail(t.order)],
      divisive: () => [s.aftershowMostDivisive, GLOW.sky, countryLine(t.spread.order), detail(range(t.spread), GLOW.sky)],
      generous: () => [s.aftershowSummaryMostGenerous, GLOW.teal, t.username, detail(s.aftershowPts(t.pts), GLOW.teal)],
    }[t.kind]();
    return panel(accent, `${label(text, accent)}<div class="sm-headline">${esc(headline)}</div>${more}`, "sm-tile");
  };
  const tiles = summaryTiles(data);
  const rows = [];
  for (let i = 0; i < tiles.length; i += 2) rows.push(`<div class="sm-row">${tiles.slice(i, i + 2).map(tile).join("")}</div>`);

  const el = document.createElement("div");
  el.className = "as-summary";
  el.innerHTML = `<canvas class="sm-sparkles"></canvas>
    <div class="as-lockup"><div class="as-word">AFTERSHOW</div><div class="as-sub"><span>${esc(`${s.aftershowResultsLabel} · ${data.year}`)}</span></div></div>
    <i class="sm-spacer"></i>${gap(1)}${podium}${gap(1)}${maps}${data.hasVotes ? gap(1) + shared : ""}${
      tiles.length ? gap(1) + rows.join(`<i class="sm-row-gap"></i>`) : ""}
    <i class="sm-end" style="flex-grow:1.5"></i><img class="sm-logo" src="${LOGO_TRANSPARENT}" alt=""><i class="sm-end" style="flex-grow:1.5"></i>`;
  host.append(el);
  // A tile's heading or rank line too wide for it (in Finnish: "KUKA ANSAITSI ENEMMÄN", "Ryhmä #3
  // Eurooppa #23") is set smaller to fit: with all six tiles the card has no height for a second line.
  $$(".sm-tile .sm-label, .sm-tile .sm-details", el).forEach(box => {
    const texts = box.matches(".sm-label") ? [box] : [...box.children];
    const gaps = (parseFloat(getComputedStyle(box).columnGap) || 0) * (texts.length - 1);
    const fit = Math.floor((box.clientWidth - gaps) / (box.scrollWidth - gaps) * 100) / 100;
    if (fit >= 1) return;
    for (const e of texts) {
      const cs = getComputedStyle(e);
      e.style.fontSize = `${parseFloat(cs.fontSize) * fit}px`;
      e.style.letterSpacing = `${(parseFloat(cs.letterSpacing) || 0) * fit}px`;
    }
  });
  return {
    finish() {
      $$(".sm-map", el).forEach(m =>
        drawHeatMap($("canvas", m), [{ field: ctx.heat[m.dataset.map], alpha: 1 }], 1, SUMMARY_SCALE));
      drawSparkles($(".sm-sparkles", el));
      return { el, width: SUMMARY_W, height: SUMMARY_H, scale: SUMMARY_SCALE, rootPx: 16 };
    },
  };
}

// A still frame of the screen's drifting sparkles, over the two corner glows.
function drawSparkles(canvas) {
  canvas.width = SUMMARY_W * SUMMARY_SCALE;
  canvas.height = SUMMARY_H * SUMMARY_SCALE;
  const g = canvas.getContext("2d");
  const rng = kotlinRandom(42);
  for (let i = 0; i < 70; i++) {
    const x = rng.nextFloat() * canvas.width;
    const y = rng.nextFloat() * canvas.height;
    const r = (rng.nextFloat() * 3.2 + 1.2) * SUMMARY_SCALE / 2.5;
    const alpha = rng.nextFloat() * 0.18 + 0.06;
    g.fillStyle = rgbaHex(GLOW.purple, alpha);
    g.beginPath();
    g.arc(x, y, r, 0, 2 * Math.PI);
    g.fill();
  }
}

function rgbaHex(color, alpha) {
  const n = Number.parseInt(color.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`;
}

// ── HTML → SVG ───────────────────────────────────────────────────────────────

// The canvases (maps, chart lines, dot strips) stay out of the SVG: an empty image of the same size
// holds their place, and they're painted onto the result afterwards (paintCanvases). WebKit
// (iPhone) loads images inside an SVG image late, and the large ones were still blank when drawn.
async function toSvg(el, width, height, scale, rootPx) {
  const clone = el.cloneNode(true);
  const sources = $$("canvas", el);
  const origin = el.getBoundingClientRect();
  const canvases = [];
  $$("canvas", clone).forEach((canvas, i) => {
    const src = sources[i];
    const img = document.createElement("img");
    img.className = canvas.className;
    img.setAttribute("style", canvas.getAttribute("style") ?? "");
    img.style.width = `${src.clientWidth}px`;
    img.style.height = `${src.clientHeight}px`;
    img.alt = "";
    img.src = EMPTY_PNG;
    canvas.replaceWith(img);
    if (src.width && src.height) {
      const r = src.getBoundingClientRect();
      canvases.push({ src, x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height,
        radius: Number.parseFloat(getComputedStyle(src).borderTopLeftRadius) || 0 });
    }
  });
  await Promise.all($$("img", clone).filter(img => !img.getAttribute("src").startsWith("data:"))
    .map(async img => { img.setAttribute("src", await dataUrl(new URL(img.getAttribute("src"), location.href).href)); }));
  const css = await pageCss();
  const html = new XMLSerializer().serializeToString(clone);
  // Scaled by CSS zoom inside a full-size foreignObject. WebKit (iPhone) doesn't apply an SVG
  // viewBox's scaling to foreignObject content (it drew it at 1/scale in the top-left corner), and
  // under transform:scale it drew the glows (box-shadow) as shifted hard-edged blocks.
  const w = Math.round(width * scale), h = Math.round(height * scale);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" style="font-size:${rootPx}px">`
    + `<style><![CDATA[${css}]]></style>`
    + `<foreignObject x="0" y="0" width="${w}" height="${h}"><div xmlns="http://www.w3.org/1999/xhtml" `
    + `style="width:${width}px;height:${height}px;zoom:${scale}">${html}</div></foreignObject></svg>`;
  return { svg, canvases };
}

function paintCanvases(g, canvases, scale) {
  for (const { src, x, y, w, h, radius } of canvases) {
    g.save();
    if (radius) {
      g.beginPath();
      g.roundRect(x * scale, y * scale, w * scale, h * scale, radius * scale);
      g.clip();
    }
    g.drawImage(src, x * scale, y * scale, w * scale, h * scale);
    g.restore();
  }
}

const EMPTY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const dataUrl = async url => {
  const blob = await (await fetch(url)).blob();
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
};

// The page's style sheets as text, with every url() in them (the fonts) inlined. Their source text,
// not their rules' cssText: Chrome serialises a shorthand that uses var() as empty values when another
// declaration in the rule overrides part of it. Linked sheets are fetched again (from the browser's
// cache). A font that can't be fetched is left out (the image then uses a system font for that
// text). Built once per page.
let cssPromise = null;
const pageCss = () => cssPromise ??= (async () => {
  const parts = await Promise.all([...document.styleSheets].map(async sheet => {
    const base = sheet.href ?? location.href;
    let text;
    try {
      if (sheet.href) {
        text = await (await fetch(sheet.href)).text();
      } else {
        // A <style> element; one filled through the CSSOM has no source text.
        text = sheet.ownerNode?.textContent || [...sheet.cssRules].map(r => r.cssText).join("\n");
      }
    } catch { return ""; }
    return inlineUrls(text, base);
  }));
  return parts.join("\n").replaceAll("]]>", "]]\\>");
})();

async function inlineUrls(css, base) {
  const urls = [...new Set([...css.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/g)].map(m => m[2]).filter(u => !u.startsWith("data:")))];
  const inlined = new Map(await Promise.all(urls.map(async u => {
    try { return [u, await dataUrl(new URL(u, base).href)]; } catch { return [u, null]; }
  })));
  // A face whose font couldn't be fetched is dropped, so the browser doesn't try to load it.
  return css.replace(/@font-face\s*\{[^}]*\}/g, face => {
    const missing = [...face.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/g)].some(m => !m[2].startsWith("data:") && !inlined.get(m[2]));
    return missing ? "" : face;
  }).replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (all, q, u) => inlined.get(u) ? `url("${inlined.get(u)}")` : all);
}
