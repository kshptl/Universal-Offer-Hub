"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { randomBytes, createHash } = require("node:crypto");
const extension = path.join(__dirname, "../Universal-Offer-Hub");
global.self = global;
const offers = require(extension + "/lib/offers.js");
const categories = require(extension + "/lib/categories.js");
const dir = process.env.OFFER_HUB_AMEX_DIR || path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local/share"), "offer-hub/amex");

function expiryDate(text, now) {
  const us = text.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (us) {
    const year = Number(us[3]) + (us[3].length === 2 ? 2000 : 0);
    const date = new Date(year, Number(us[1]) - 1, Number(us[2]), 23, 59, 59);
    return date.getMonth() === Number(us[1]) - 1 && date.getDate() === Number(us[2]) ? +date : null;
  }
  const wordDate = text.match(/[a-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}/i);
  if (wordDate) {
    const date = new Date(wordDate[0]);
    return Number.isFinite(+date) ? date.setHours(23, 59, 59, 999) : null;
  }
  const relative = text.match(/(\d+)\s*d(?:ays?)?/i);
  if (!relative && !/\btoday\b/i.test(text)) return null;
  const date = new Date(now);
  date.setDate(date.getDate() + (relative ? Number(relative[1]) : 0));
  return date.setHours(23, 59, 59, 999);
}

function atomicJson(filename, data) {
  const destination = path.join(dir, filename);
  const temporary = destination + "." + process.pid + ".tmp";
  try {
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, destination);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function readSnapshot() {
  try { return JSON.parse(fs.readFileSync(path.join(dir, "offers.json"), "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; return { offers: [] }; }
}

function snapshot(entries, previous, now, scannedDigits = []) {
  const key = (digits, merchant, value) => JSON.stringify([digits, offers.normalize(merchant), offers.normalize(value)]);
  const firstSeen = new Map(previous.offers.map(row =>
    [key(row.card_last_digits, row.merchant, row.offer), row.first_seen]));
  const records = new Map();
  for (const { card, row } of entries) {
    const id = key(card.digits, row.merchant, row.value);
    const first = firstSeen.get(id);
    records.set(id, {
      m: row.merchant, v: row.value, site: "Amex", status: "available", card: card.name,
      cardId: card.digits, last4: card.digits, expiresTs: expiryDate(row.expiry, now),
      firstSeen: first ? Date.parse(first + "T00:00:00") : now, ts: now,
    });
  }
  const data = offers.toLiveJson([...records.values()], { now, categoryOf: record => categories.categorize(record.m, record.v) });
  data.scanned_card_endings = scannedDigits;
  return data;
}

function unpackedExtensionId() {
  return createHash("sha256").update(fs.realpathSync(extension)).digest("hex").slice(0, 32)
    .replace(/[0-9a-f]/g, nibble => String.fromCharCode(97 + parseInt(nibble, 16)));
}
const jobFile = path.join(dir, "job.json");
const resultFile = path.join(dir, "result.json");
const claimFile = path.join(dir, "claimed");
const maxMessage = 1024 * 1024;

function status(state, details = {}) {
  atomicJson("status.json", { state, checked_at: new Date().toISOString(), ...details });
}

function readJob() {
  try { return JSON.parse(fs.readFileSync(jobFile, "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; return null; }
}

function validReport(report) {
  if (report?.state === "login_required" || report?.state === "failed") return true;
  const validEnding = ending => typeof ending === "string" && /^\d{4,5}$/.test(ending);
  if (report?.state !== "ok" || !Array.isArray(report.digits) || !report.digits.length ||
      report.digits.length > 100 || !report.digits.every(validEnding) ||
      !Array.isArray(report.entries) || report.entries.length > 4000) return false;
  const known = new Set(report.digits);
  const isText = (value, max, allowEmpty = false) =>
    typeof value === "string" && value.length <= max && (allowEmpty || Boolean(value.trim()));
  return report.entries.every(item =>
    known.has(item?.card?.digits) && isText(item.card.name, 100) &&
    isText(item?.row?.merchant, 400) && isText(item.row.value, 2000) &&
    isText(item.row.expiry, 100, true));
}

function handleMessage(message) {
  const job = readJob();
  if (!job || typeof message?.token !== "string" || job.token !== message.token ||
      job.expires < Date.now()) return { ok: false };
  if (message.operation === "claim") {
    try { fs.writeFileSync(claimFile, job.token, { mode: 0o600, flag: "wx" }); }
    catch (error) { if (error.code !== "EEXIST") throw error; return { ok: false }; }
    return { ok: true };
  }
  if (message.operation === "complete" && fs.existsSync(claimFile) && validReport(message.report)) {
    if (fs.existsSync(resultFile)) return { ok: false };
    const report = message.report;
    if (report.state === "ok") {
      const data = snapshot(report.entries, readSnapshot(), Date.now(), report.digits);
      atomicJson("offers.json", data);
      status("ok", { cards: report.digits.length, offers: data.offers.length });
    } else {
      const knownReasons = ["offers_page", "card_list", "card_switch", "offer_list", "browser"];
      const reason = knownReasons.includes(report.reason) ? report.reason : undefined;
      const safePages = /^\/(?:offers|overview|login)(?:\/[a-z-]{1,20})?\/?$|^(?:other-amex-page|outside-amex)$/i;
      const page = typeof report.page === "string" && safePages.test(report.page) ? report.page : undefined;
      const counts = report.counts && Object.fromEntries(
        ["rows", "expected", "incomplete"].map(key => [key,
          Number.isInteger(report.counts[key]) && report.counts[key] >= 0 ? report.counts[key] : undefined]),
      );
      status(report.state, { reason, page, counts });
    }
    atomicJson("result.json", { token: job.token, state: report.state });
    return { ok: true };
  }
  return { ok: false };
}

function nativeMessaging() {
  let data = Buffer.alloc(0);
  process.stdin.on("data", chunk => {
    data = Buffer.concat([data, chunk]);
    if (data.length < 4) return;
    const length = data.readUInt32LE();
    if (length > maxMessage) { process.exitCode = 1; process.stdin.destroy(); return; }
    if (data.length < length + 4) return;
    let reply;
    try { reply = handleMessage(JSON.parse(data.subarray(4, length + 4))); }
    catch { reply = { ok: false }; }
    const bytes = Buffer.from(JSON.stringify(reply));
    const size = Buffer.alloc(4);
    size.writeUInt32LE(bytes.length);
    process.stdout.write(Buffer.concat([size, bytes]));
    process.stdin.destroy();
  });
}

function chromeIsRunning() {
  const root = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  try {
    const pid = fs.readlinkSync(path.join(root, "google-chrome/SingletonLock")).match(/-(\d+)$/)?.[1];
    return !!pid && fs.readlinkSync("/proc/" + pid + "/exe") === "/opt/google/chrome/chrome";
  } catch {
    return false;
  }
}

function startLauncher(token) {
  const route = "/amex/" + token;
  const target = "chrome-extension://" + unpackedExtensionId() + "/amex-collector.html?job=" + token;
  const server = http.createServer((req, res) => {
    if (req.method !== "GET" || req.url !== route) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(302, { Location: target, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).end();
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, url: "http://127.0.0.1:" + server.address().port + route });
    });
  });
}

async function runScheduled() {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const token = randomBytes(20).toString("hex");
  let browser, launcher;
  try {
    fs.rmSync(claimFile, { force: true });
    fs.rmSync(resultFile, { force: true });
    const expires = Date.now() + 180000;
    atomicJson("job.json", { token, expires });
    launcher = await startLauncher(token);
    const running = chromeIsRunning();
    const browserMode = running && process.env.WAYLAND_DISPLAY ? "--ozone-platform=wayland" : "--headless";
    browser = spawn("/usr/bin/google-chrome", [
      browserMode, "--profile-directory=Default", launcher.url,
    ], { stdio: "ignore" });
    let launchError = false;
    browser.on("error", () => { launchError = true; });
    while (Date.now() < expires && !launchError) {
      if (fs.existsSync(resultFile)) {
        const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
        if (result.token !== token) throw new Error("An unexpected refresh response was received.");
        if (result.state === "ok") {
          const current = JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8"));
          console.log(`Amex refresh saved ${current.offers} available offers across ${current.cards} cards.`);
        } else {
          console.error(result.state === "login_required" ?
            "Amex requires sign-in or verification in the shared Chrome profile." :
            "Amex refresh could not read a complete offer list. The last snapshot was preserved.");
          process.exitCode = result.state === "login_required" ? 2 : 1;
        }
        return;
      }
      if ((browser.exitCode !== null && browser.exitCode !== 0) ||
          (!fs.existsSync(claimFile) && Date.now() > expires - 150000)) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error(fs.existsSync(claimFile) ?
      "Chrome did not finish reading the Amex offers in time." :
      "The Offer Hub collector did not open in the shared Chrome profile.");
  } catch (error) {
    status("failed");
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    fs.rmSync(jobFile, { force: true });
    fs.rmSync(claimFile, { force: true });
    fs.rmSync(resultFile, { force: true });
    if (launcher) launcher.server.close();
    if (browser && browser.exitCode === null && browser.signalCode === null) browser.kill("SIGTERM");
  }
}

if (require.main === module) {
  if (process.argv.includes("--native")) nativeMessaging();
  else void runScheduled().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = { expiryDate, snapshot, validReport };
