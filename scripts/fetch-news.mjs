// Pulls RSS/Atom feeds, tags topics with keyword rules, ranks by how many outlets cover a story,
// and writes site/data/news.json. No AI involved. Run: node scripts/fetch-news.mjs
import { XMLParser } from "fast-xml-parser";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { placeOf } from "./regions.mjs";

const FEEDS = JSON.parse(await readFile(process.env.FEEDS_FILE || new URL("../feeds.json", import.meta.url)));
const OUT = new URL("../site/data/news.json", import.meta.url);
const KEEP_HOURS = 36;      // the app shows today only; a little extra covers time zones
const MAX_ITEMS = 600;

// Keyword rules: a story gets a topic when its title/summary matches. Feed topics are added too.
const RULES = {
  ai: /\b(AI|A\.I\.|artificial intelligence|chatbot|ChatGPT|OpenAI|Anthropic|Claude|Gemini|LLM|machine learning|Nvidia|deepfake)\b/i,
  cyber: /\b(hack(ed|er|ers|ing)?|ransomware|cyber ?attack|cybersecurity|data breach|malware|phishing|vulnerabilit(y|ies)|zero-day)\b/i,
  crypto: /\b(bitcoin|crypto(currency|currencies)?|ethereum|stablecoin|blockchain|binance|coinbase)\b/i,
  space: /\b(NASA|SpaceX|rocket|astronaut|orbit|satellite|moon|Mars|telescope|asteroid|ESA|space station)\b/i,
  climate: /\b(climate|global warming|emissions|net zero|heatwave|wildfire|flood(s|ing)?|drought|El Ni[nñ]o|COP\d*|carbon)\b/i,
  energy: /\b(oil|gas prices?|OPEC|energy|electricity|nuclear power|solar|wind farm|renewable|petrol|fuel)\b/i,
  health: /\b(NHS|health|hospital|cancer|vaccine|virus|disease|outbreak|doctors?|nurses?|medical|drug|obesity|dementia|mental health)\b/i,
  markets: /\b(stocks?|shares|FTSE|Dow|S&P|Nasdaq|markets?|bond yields?|investors?|Wall Street|interest rates?)\b/i,
  economy: /\b(economy|economic|inflation|GDP|recession|unemployment|jobs report|Bank of England|Federal Reserve|the Fed|budget|tariffs?|trade deal)\b/i,
  politics: /\b(election|parliament|MPs?|Labour|Conservatives?|Tory|Tories|Reform UK|Starmer|Senate|Congress|White House|president|prime minister|minister|vote|referendum)\b/i,
  football: /\b(football|Premier League|Champions League|FA Cup|World Cup|Arsenal|Chelsea|Liverpool|Man(chester)? (United|City)|Tottenham|Newcastle|Celtic|Rangers|transfer)\b/i,
  tennis: /\b(tennis|Wimbledon|ATP|WTA|Australian Open|US Open|French Open|Roland Garros)\b/i,
  motorsport: /\b(Formula 1|Formula One|F1|Grand Prix|MotoGP|NASCAR|IndyCar|Verstappen|Hamilton|Norris)\b/i,
  gaming: /\b(video ?games?|gaming|PlayStation|Xbox|Nintendo|Switch 2|Steam|esports?|GTA)\b/i,
  autos: /\b(electric (car|vehicle)s?|EVs?|Tesla|carmaker|car maker|automaker|BYD|self-driving|robotaxi)\b/i,
  startups: /\b(startup|start-up|funding round|Series [A-D]|venture capital|VC|unicorn|IPO)\b/i,
  music: /\b(album|singer|rapper|band|tour|Grammys?|Spotify|concert|chart)\b/i,
  entertainment: /\b(film|movie|box office|Netflix|Disney|HBO|TV series|actor|actress|Oscars?|BAFTA|Hollywood|streaming)\b/i,
  sport: /\b(cricket|rugby|golf|boxing|NFL|NBA|MLB|Olympics?|athletics|cycling|darts|snooker)\b/i,
  science: /\b(scientists?|study finds|researchers?|fossil|species|physics|genome|discovery)\b/i,
};
const SPORT_CHILD = ["football", "tennis", "motorsport"];

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@", textNodeName: "#t", trimValues: true });
const txt = v => (v == null ? "" : typeof v === "object" ? (v["#t"] ?? v["#text"] ?? "") : String(v));
const clean = s => txt(s).replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;|&#8217;/g, "’")
  .replace(/&#8216;/g, "‘").replace(/&#822[01];/g, '"').replace(/&#8211;/g, "–").replace(/&#8212;/g, "—").replace(/&#8230;/g, "…")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/\s+/g, " ").trim();
const short = (s, n = 260) => { if (s.length <= n) return s; const cut = s.slice(0, n); const dot = cut.lastIndexOf(". "); return (dot > 80 ? cut.slice(0, dot + 1) : cut.replace(/\s\S*$/, "") + "…"); };
const arr = v => (v == null ? [] : Array.isArray(v) ? v : [v]);
const hash = s => createHash("sha1").update(s).digest("base64url").slice(0, 12);
const normUrl = u => { try { const x = new URL(u); x.search = ""; x.hash = ""; return x.toString(); } catch { return u; } };

// Pick the biggest image a feed offers, then ask known image CDNs for a full-size version.
function imageOf(it) {
  const cands = [...arr(it["media:content"]), ...arr(it["media:thumbnail"]), ...arr(it.enclosure),
    ...arr(it["media:group"]).flatMap(g => arr(g?.["media:content"]))]
    .filter(c => c && /image|jpe?g|png|webp|^$/i.test((c["@type"] || "") + (c["@medium"] || "")) && /^https:\/\//.test(c["@url"] || c["@href"] || ""));
  cands.sort((a, b) => (+b["@width"] || 0) - (+a["@width"] || 0));
  let u = cands[0]?.["@url"] || cands[0]?.["@href"];
  if (!u) { const m = /<img[^>]+src="(https:[^"]+)"/i.exec(txt(it["content:encoded"]) + txt(it.description)); u = m?.[1]; }
  return u ? upscale(u.replace(/&amp;/g, "&")) : undefined;
}
function upscale(u) {
  return u
    .replace(/(ichef\.bbci\.co\.uk\/(?:ace|news)\/(?:standard|ws|branded_news|branded_sport))\/\d+\//, "$1/976/") // BBC: 240px -> 976px
    .replace(/(ichef\.bbci\.co\.uk\/onesport\/cps)\/\d+\//, "$1/800/")
    .replace(/(365dm\.com\/.*?\/)\d+x\d+\//, "$1768x432/")                                     // Sky News
    .replace(/-\d{2,4}x\d{2,4}(\.(?:jpe?g|png|webp))/i, "$1");                                  // WordPress thumbs (TechCrunch, Electrek)
}

function parseFeed(xml, feed) {
  const doc = parser.parse(xml);
  const items = doc.rss ? arr(doc.rss.channel?.item) : doc.feed ? arr(doc.feed.entry) : doc["rdf:RDF"] ? arr(doc["rdf:RDF"].item) : [];
  return items.map(it => {
    const link = typeof it.link === "string" ? it.link : arr(it.link).find(l => !l["@rel"] || l["@rel"] === "alternate")?.["@href"] || txt(it.guid);
    const title = clean(it.title);
    const summary = short(clean(it.description || it.summary || it["content:encoded"] || it.content || ""));
    const date = new Date(txt(it.pubDate || it.published || it.updated || it["dc:date"]) || Date.now());
    if (!title || !link || !/^https:\/\//.test(link)) return null;
    const text = title + " " + summary;
    const topics = new Set(feed.topics);
    for (const [t, re] of Object.entries(RULES)) if (re.test(text)) topics.add(t);
    if (SPORT_CHILD.some(t => topics.has(t))) topics.add("sport");
    if (topics.has("ai")) topics.add("tech");
    const where = placeOf(title, summary, feed.place ? { place: feed.place, region: feed.region } : null, link, feed.origin ? { place: feed.origin[0], region: feed.origin[1] } : null);
    return { id: hash(normUrl(link)), title, summary: summary === title ? "" : summary, url: link, source: feed.name, topics: [...topics].slice(0, 4), place: where.place, region: where.region, placeBy: where.by, published: isNaN(date) ? new Date().toISOString() : date.toISOString(), image: imageOf(it) };
  }).filter(Boolean);
}

async function get(feed) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(feed.url, { signal: ctrl.signal, headers: { "user-agent": "BrieflyNewsReader/1.0 (personal RSS reader)" } });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return parseFeed(await r.text(), feed);
  } catch (e) { console.warn(`! ${feed.name} (${feed.url}): ${e.message}`); return []; }
  finally { clearTimeout(t); }
}

// "Importance" without AI: how many different outlets are running the same story right now.
const STOP = new Set("the a an and or of to in on for at by with from as is are was were be after over says say said new how why what who it its this that into up out vs than more not".split(" "));
const words = s => new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(" ").filter(w => w.length > 2 && !STOP.has(w)));
function rank(items) {
  const W = items.map(i => words(i.title));
  const parent = items.map((_, i) => i);
  const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  items.forEach((it, i) => {
    const outlets = new Set([it.source.split(" ")[0]]);
    for (let j = 0; j < items.length; j++) {
      if (i === j) continue;
      let shared = 0; for (const w of W[i]) if (W[j].has(w)) shared++;
      if (shared >= 3 || (shared >= 2 && W[i].size <= 6)) { outlets.add(items[j].source.split(" ")[0]); parent[find(i)] = find(j); }
    }
    const breaking = /\b(breaking|live:|live updates|dies|dead|killed|resigns|declares|earthquake|attack)\b/i.test(it.title) ? 1 : 0;
    it.coverage = outlets.size;
    it.importance = Math.min(3, (outlets.size >= 4 ? 3 : outlets.size >= 2 ? 2 : 1) + breaking);
  });
  items.forEach((it, i) => { it.cluster = items[find(i)].id; });
}

const now = Date.now();
const results = (await Promise.all(FEEDS.map(get))).flat();
const seen = new Map();
for (const it of results) {
  if (now - new Date(it.published) > KEEP_HOURS * 3600e3 || new Date(it.published) - now > 3600e3) continue;
  const prev = seen.get(it.id);
  if (prev) { prev.topics = [...new Set([...prev.topics, ...it.topics])].slice(0, 4); continue; }
  seen.set(it.id, it);
}
const items = [...seen.values()].sort((a, b) => b.published.localeCompare(a.published)).slice(0, MAX_ITEMS);
rank(items);
// When did Briefly first see each story? Feeds often add items late or with old dates, so the
// Live list is ordered by arrival ("came through") rather than by the publisher's timestamp.
{ const SEEN = new URL("../.notify-state/seen.json", import.meta.url);
  let seenAt = {}; try { seenAt = JSON.parse(await readFile(SEEN, "utf8")); } catch {}
  const firstRun = !Object.keys(seenAt).length, nowIso = new Date(now).toISOString(), keep = {};
  for (const it of items) {
    let t = seenAt[it.id];
    if (!t) t = firstRun || now - new Date(it.published) < 15 * 60000 ? it.published : nowIso; // fresh items keep their own time
    if (t < it.published) t = it.published;
    it.seen = t; keep[it.id] = t;
  }
  await mkdir(new URL("../.notify-state/", import.meta.url), { recursive: true });
  await writeFile(SEEN, JSON.stringify(keep));
  console.log(`Arrivals: ${items.filter(i => now - new Date(i.seen) < 60000 * 2).length} came through in the last 2 min${firstRun ? " (first run: times taken from feeds)" : ""}`); }
await mkdir(new URL("../site/data/", import.meta.url), { recursive: true });
const updatedAt = new Date().toISOString();
await writeFile(OUT, JSON.stringify({ updated: updatedAt, count: items.length, items }));
// tiny file the phone checks often; it only downloads news.json when this changes (saves mobile data)
await writeFile(new URL("../site/data/stamp.json", import.meta.url), JSON.stringify({ updated: updatedAt, count: items.length }));
console.log(`Wrote ${items.length} stories from ${FEEDS.length} feeds`);
{ const age = m => items.filter(i => now - new Date(i.published) <= m * 60000).length;
  const newest = items[0] ? Math.round((now - new Date(items[0].published)) / 60000) : null;
  const perFeed = {}; for (const i of items) if (now - new Date(i.published) <= 3600e3) perFeed[i.source] = (perFeed[i.source] || 0) + 1;
  console.log(`Flow: newest story ${newest} min old · ${age(10)} in last 10 min · ${age(60)} in last hour · ${age(180)} in last 3h`);
  console.log(`Last hour by feed: ${Object.entries(perFeed).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + " " + v).join(", ") || "none"}`); }
