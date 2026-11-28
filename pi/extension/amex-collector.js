"use strict";

function cardOnPage() {
  const combo = document.querySelector('[data-testid="simple_switcher_combobox"]');
  if (!combo) return null;
  const digits = (combo.querySelector('[data-testid="simple_switcher_display_number_val"]')?.textContent ||
    combo.querySelector('[data-testid="simple_switcher_selected_option_display"]')?.getAttribute("aria-label") ||
    "").match(/\b\d{4,5}\b/)?.[0];
  const name = combo.querySelector('[data-testid="simple_switcher_display_name"]')?.textContent.trim();
  return digits ? { digits, name: name || "Amex" } : null;
}

function readAvailable(selector) {
  const buttons = [...document.querySelectorAll(selector)].filter(element => element.getClientRects().length);
  const marker = selector + ', [data-testid="merchantOfferSuccessIcon"]';
  const rows = buttons.map(button => {
    let row = button;
    for (let box = button.parentElement; box && box !== document.body; box = box.parentElement) {
      if (box.querySelectorAll(marker).length > 1 || box.querySelector("h1,h2") ||
          box.querySelectorAll("h3,h4,h5,h6").length > 1) break;
      row = box;
    }
    const boxes = row.querySelectorAll('[data-testid="overflowTextContainer"]');
    const heading = row.querySelector('h3,h4,h5,h6,[role="heading"]');
    const merchant = (heading?.textContent || boxes[0]?.textContent || row.querySelector("img[alt]")?.alt || "").trim();
    const terms = /\b(?:spend|earn|back|points?|miles|credit|off|cash)\b|\$\s?\d|\d\s?%/i;
    const expiry = /\bexpires?\s*(?:on|in)?\s*:?\s*(?:\d{1,2}\/\d{1,2}\/\d{2,4}|[a-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d+\s*days?|today)\b|\b\d+\s*d(?:ays?)?\s*left\b/i;
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    const pieces = [];
    while (walker.nextNode()) {
      const item = walker.currentNode;
      if (!item.parentElement?.closest("button, script, style")) pieces.push(item.textContent.trim());
    }
    const value = (boxes[1]?.textContent || pieces.find(text => text !== merchant && !expiry.test(text) && terms.test(text)) || "").trim();
    return { merchant, value, expiry: (row.innerText.match(expiry) || [])[0] || "" };
  });
  const container = document.querySelector('[data-testid="recommendedOffersContainer"], [data-testid="listViewContainer"]');
  const text = (container?.innerText || "").replace(/\s+/g, " ");
  const count = text.match(/(?:Available|Recommended) Offers\s*\(\s*([\d,]+)\s*\)/i);
  const expected = count ? Number(count[1].replace(/,/g, "")) : null;
  const empty = /\b(?:no (?:available )?offers(?: available)?|(?:available|recommended) offers\s*\(0\))\b/i.test(text);
  return { rows, expected, empty };
}

async function waitFor(read, ready, message, timeout = 15000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (ready(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 500));
  } while (Date.now() < end);
  throw new Error(message);
}

const amexOffers = "https://global.americanexpress.com/offers";
const addButton = 'button[data-testid="merchantOfferListAddButton"]';
const combobox = '[data-testid="simple_switcher_combobox"]';
const optionsSelector = '[data-testid="simple_switcher_listbox"] [role="option"], #simple-switcher-listbox [role="option"]';

function inspectChoices(selectors, action, ending) {
  const combo = document.querySelector(selectors.combo);
  if (!combo) return null;
  const expanded = combo.getAttribute("aria-expanded");
  function click(element) {
    if (!element) return;
    const event = { bubbles: true, cancelable: true, view: window };
    for (const name of ["mousedown", "mouseup", "click"]) element.dispatchEvent(new MouseEvent(name, event));
  }
  if (action === "open" && expanded === "false") click(combo);
  if (action === "close" && expanded === "true") click(combo);
  const controlled = combo.getAttribute("aria-controls") || combo.getAttribute("aria-owns");
  const list = controlled ? document.getElementById(controlled) : null;
  const options = [...(list ? list.querySelectorAll('[role="option"]') : document.querySelectorAll(selectors.options))];
  const endings = options.map(option => {
    const number = option.querySelector('[data-testid="simple_switcher_display_number_val"]');
    for (const value of [number?.textContent, option.getAttribute("aria-label"), option.textContent]) {
      const ending = value?.match(/ending in\s*(\d{4,5})(?!\d)|(?:[•*-]+\s*)(\d{4,5})(?!\d)|\b(\d{4,5})\b/i);
      if (ending) return ending[1] || ending[2] || ending[3];
    }
    return "";
  });
  if (action === "select") click(options[endings.indexOf(ending)]);
  return { expanded, endings, disabled: combo.getAttribute("aria-disabled") === "true" || combo.disabled === true };
}

function isOffersPage(url) {
  return !!url && new URL(url).origin === new URL(amexOffers).origin && /^\/offers\/?$/.test(new URL(url).pathname);
}

async function openOfferList(tabId, func, args = []) {
  const { url } = await chrome.tabs.get(tabId);
  if (!isOffersPage(url)) return null;
  try {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
    return result ?? null;
  } catch (error) {
    if (/frame|navigation/i.test(error.message)) return null;
    throw error;
  }
}

async function readCard(tabId, ending, diagnostic) {
  let previous = "", repeats = 0;
  return (await waitFor(async () => {
    const card = await openOfferList(tabId, cardOnPage);
    if (card?.digits !== ending) return null;
    const available = await openOfferList(tabId, readAvailable, [addButton]);
    if (!available) return null;
    diagnostic.counts = { rows: available.rows.length, expected: available.expected, incomplete: available.rows.filter(row => !row.merchant || !row.value).length };
    const serialized = JSON.stringify(available);
    repeats = serialized === previous ? repeats + 1 : 0;
    previous = serialized;
    return { card, available };
  }, state => {
    if (!state || repeats < 5) return false;
    const list = state.available;
    return (list.rows.length || list.empty || list.expected === 0) &&
      (list.expected === null || list.expected === list.rows.length) &&
      list.rows.every(row => row.merchant && row.value);
  }, "Amex did not show a complete available-offers list.", 25000));
}

async function collectFromTab(tabId, diagnostic) {
  const displayed = await waitFor(async () => {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete" && tab.url && /^https:\/\/www\.americanexpress\.com\/en-us\/account\/(?:login|two-step-verification)(?:[/?#]|$)/i.test(tab.url)) return "login_required";
    return openOfferList(tabId, cardOnPage);
  }, Boolean, "Amex did not load an offers page or sign-in form.", 25000);
  if (displayed === "login_required") return { state: displayed };

  const choices = (action, ending) => openOfferList(tabId, inspectChoices, [{ combo: combobox, options: optionsSelector }, action, ending ?? null]);
  const chooser = await choices("open");
  let digits = [displayed.digits];
  if (chooser && chooser.expanded !== null && !chooser.disabled) {
    const list = await waitFor(() => choices("read"), result => result?.endings.some(Boolean), "Amex did not list its cards.", 7000);
    digits = [...new Set([...digits, ...list.endings.filter(Boolean)])];
    await choices("close");
  }

  const entries = [];
  for (const ending of digits) {
    if ((await openOfferList(tabId, cardOnPage))?.digits !== ending) {
      await choices("open");
      await waitFor(() => choices("read"), result => result?.endings.includes(ending), "Amex did not show the selected card.", 7000);
      await choices("select", ending);
    }
    const { card, available } = await readCard(tabId, ending, diagnostic);
    entries.push(...available.rows.map(row => ({ card, row })));
  }
  return { state: "ok", digits, entries };
}

const host = "com.universal_offer_hub.amex";
async function run() {
  const token = new URL(location.href).searchParams.get("job");
  const closeController = () => chrome.tabs.getCurrent().then(tab => tab ? chrome.tabs.remove(tab.id) : undefined);
  const result = await chrome.runtime.sendNativeMessage(host, { operation: "claim", token });
  if (!result.ok) {
    document.querySelector("#status").textContent = "No scheduled Amex refresh is waiting.";
    await closeController();
    return;
  }
  let tabId, report;
  const diagnostic = {};
  try {
    ({ id: tabId } = await chrome.tabs.create({ url: amexOffers, active: false }));
    report = await collectFromTab(tabId, diagnostic);
  } catch (error) {
    const safeReasons = new Map([
      ["Amex did not load an offers page or sign-in form.", "offers_page"],
      ["Amex did not list its cards.", "card_list"],
      ["Amex did not show the selected card.", "card_switch"],
      ["Amex did not show a complete available-offers list.", "offer_list"],
    ]);
    report = { state: "failed", reason: safeReasons.get(error.message) || "browser", counts: diagnostic.counts };
    const tab = tabId === undefined ? null : await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.url) {
      const url = new URL(tab.url);
      report.page = url.hostname.endsWith(".americanexpress.com")
        ? (url.pathname.match(/^\/(?:offers|overview|login)(?:\/[a-z-]{1,20})?\/?$/i)?.[0] || "other-amex-page")
        : "outside-amex";
    }
  } finally {
    if (tabId !== undefined) await chrome.tabs.remove(tabId).catch(() => {});
  }
  await chrome.runtime.sendNativeMessage(host, { operation: "complete", token, report });
  await closeController();
}

void run().catch(() => {
  document.querySelector("#status").textContent = "Offer Hub could not reach the local refresh service.";
});
