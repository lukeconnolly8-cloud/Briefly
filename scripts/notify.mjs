// Sends a push notification to your phone for big stories in your topics.
// Config comes from the BRIEFLY_PUSH secret (a code the app generates in Settings → Notifications).
// Remembers what it already sent in .notify-state/sent.json (kept between runs by the Actions cache).
import webpush from "web-push";
import { readFile, writeFile, mkdir } from "node:fs/promises";

const raw = (process.env.BRIEFLY_PUSH || "").trim();
if (!raw) { console.log("No BRIEFLY_PUSH secret set — notifications off."); process.exit(0); }

let cfg;
try { cfg = JSON.parse(Buffer.from(raw, "base64").toString("utf8")); }
catch { console.log("BRIEFLY_PUSH isn't a valid code — copy it again from the app."); process.exit(0); }

const { sub, pub, priv, topics = [], regions = [], min = 4, quiet = true, tz = "Europe/London", max = 3 } = cfg;
if (!sub?.endpoint || !pub || !priv) { console.log("BRIEFLY_PUSH is missing parts — copy it again from the app."); process.exit(0); }

const STATE = new URL("../.notify-state/sent.json", import.meta.url);
const sent = JSON.parse(await readFile(STATE, "utf8").catch(() => "{}"));
const now = Date.now();
for (const [k, t] of Object.entries(sent)) if (now - t > 3 * 86400e3) delete sent[k]; // forget after 3 days

const hour = +new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: tz }).format(now);
if (quiet && (hour >= 23 || hour < 7)) { console.log(`Quiet hours (${hour}:00 ${tz}) — holding notifications.`); process.exit(0); }

const { items = [] } = JSON.parse(await readFile(new URL("../site/data/news.json", import.meta.url), "utf8"));
const best = new Map(); // one story per cluster
for (const a of items) {
  const k = a.cluster || a.id;
  if ((a.coverage || 1) < min || sent[k]) continue;
  if (now - new Date(a.published) > 3 * 3600e3) continue;        // only fresh news
  if (topics.length && !(a.topics || []).some(t => topics.includes(t))) continue;
  if (regions.length && a.region && a.placeBy !== "source" && !regions.includes(a.region)) continue;
  const b = best.get(k);
  if (!b || (a.summary || "").length > (b.summary || "").length) best.set(k, a);
}
const picks = [...best.values()].sort((a, b) => (b.coverage || 1) - (a.coverage || 1)).slice(0, max);

const owner = (process.env.GITHUB_REPOSITORY || "briefly/app").split("/")[0];
webpush.setVapidDetails(`https://${owner}.github.io`, pub, priv);

let ok = 0;
for (const a of picks) {
  const k = a.cluster || a.id;
  const payload = JSON.stringify({ title: (a.place ? a.place + " · " : "") + a.title, body: `${a.source}${a.coverage > 1 ? ` · ${a.coverage} outlets` : ""}${a.summary ? " — " + a.summary : ""}`.slice(0, 240), url: a.url, tag: k, image: a.image });
  try { await webpush.sendNotification(sub, payload, { TTL: 3600, urgency: "high", topic: k.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) }); sent[k] = now; ok++; }
  catch (e) {
    console.log(`Push failed (${e.statusCode || e.message}).`);
    if (e.statusCode === 404 || e.statusCode === 410) { console.log("Your phone's subscription has expired — turn notifications off and on in the app, then update the secret."); break; }
  }
}
// also mark clusters we skipped for being over the per-run cap? No — they can go out next run if still fresh.
await mkdir(new URL("../.notify-state/", import.meta.url), { recursive: true });
await writeFile(STATE, JSON.stringify(sent));
console.log(`Sent ${ok} notification(s); ${picks.length} candidate(s).`);
