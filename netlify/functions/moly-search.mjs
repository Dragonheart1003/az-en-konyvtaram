const SEARCH_URL = "https://moly.hu/kereses";
const UA = "Mozilla/5.0 (compatible; AzEnKonyvtaram/1.0; +https://moly.hu/)";

function decodeEntities(value = "") {
  return value
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}
function textOnly(html = "") {
  return decodeEntities(html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).trim();
}
function attr(tag, name) {
  const re = new RegExp(name + "\\s*=\\s*['\\\"]([^'\\\"]*)['\\\"]", "i");
  return decodeEntities(tag.match(re)?.[1] || "");
}
function meta(html, key) {
  const tags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of tags) {
    const k = attr(tag, "property") || attr(tag, "name") || attr(tag, "itemprop");
    if (k.toLowerCase() === key.toLowerCase()) return attr(tag, "content");
  }
  return "";
}
function jsonLd(html) {
  const blocks = [...html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const m of blocks) {
    try {
      const parsed = JSON.parse(m[1]);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      for (const x of arr) {
        const graph = x?.["@graph"] || [x];
        for (const item of graph) if (item && /Book/i.test(String(item["@type"] || ""))) return item;
      }
    } catch {}
  }
  return {};
}
function pickAuthor(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(pickAuthor).filter(Boolean).join(", ");
  return value.name || "";
}
function parseBook(html, url, anchorTitle = "") {
  const ld = jsonLd(html);
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "";
  const title = String(ld.name || meta(html, "og:title") || meta(html, "twitter:title") || textOnly(titleTag).replace(/\s*[·|–-]\s*Moly.*$/i, "") || anchorTitle).trim();
  const author = pickAuthor(ld.author) || meta(html, "book:author") || (() => {
    const m = html.match(/<a\b[^>]*href=["'][^"']*\/tagok\/[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
    return m ? textOnly(m[1]) : "";
  })();
  const publisher = pickAuthor(ld.publisher) || meta(html, "book:publisher") || (() => {
    const m = textOnly(html).match(/(?:Kiad[oó]|Kiad[oó] neve)\s*:?\s*([^|•]{2,100})/i);
    return m?.[1]?.trim() || "";
  })();
  const isbn = String(ld.isbn || meta(html, "book:isbn") || (() => {
    const m = textOnly(html).match(/ISBN(?:-\d+)?\s*:?\s*([0-9Xx-]{10,20})/i);
    return m?.[1] || "";
  })()).trim();
  const pages = Number(ld.numberOfPages || (() => {
    const m = textOnly(html).match(/(?:oldalsz[aá]m|oldal)\s*:?\s*(\d{2,5})/i);
    return m?.[1] || 0;
  })()) || 0;
  const cover = (typeof ld.image === "string" ? ld.image : Array.isArray(ld.image) ? ld.image[0] : ld.image?.url) || meta(html, "og:image");
  const series = pickAuthor(ld.isPartOf) || (() => {
    const m = textOnly(html).match(/Sorozat\s*:?\s*([^|•]{2,100})/i);
    return m?.[1]?.trim() || "";
  })();
  return { title, author, publisher, isbn, pages, cover, series, url };
}

export default async (request) => {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim();
  if (!q) return Response.json({ error: "Hiányzó keresőkifejezés", items: [] }, { status: 400 });
  if (q.length > 120) return Response.json({ error: "Túl hosszú keresőkifejezés", items: [] }, { status: 400 });
  try {
    const searchUrl = new URL(SEARCH_URL);
    searchUrl.searchParams.set("utf8", "✓");
    searchUrl.searchParams.set("query", q);
    const searchResponse = await fetch(searchUrl, { headers: { "User-Agent": UA, "Accept": "text/html" }, redirect: "follow" });
    if (!searchResponse.ok) return Response.json({ error: `A Moly.hu ${searchResponse.status} választ adott`, items: [] }, { status: 502 });
    const html = await searchResponse.text();
    const candidates = new Map();
    const anchorRe = /<a\b([^>]*href=["'](?:https?:\/\/moly\.hu)?(\/konyvek\/[^"'#?]+)[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi;
    for (const match of html.matchAll(anchorRe)) {
      const href = match[2];
      const label = textOnly(match[3]);
      if (!href || !label || label.length < 2) continue;
      const full = new URL(href, "https://moly.hu").href;
      if (!candidates.has(full)) candidates.set(full, label);
      if (candidates.size >= 12) break;
    }
    const items = [];
    for (const [bookUrl, label] of candidates) {
      try {
        const detailResponse = await fetch(bookUrl, { headers: { "User-Agent": UA, "Accept": "text/html" }, redirect: "follow" });
        if (!detailResponse.ok) continue;
        const detailHtml = await detailResponse.text();
        const book = parseBook(detailHtml, bookUrl, label);
        if (book.title) items.push(book);
      } catch (e) { /* Egy hibás adatlap nem állítja le a többi találatot. */ }
      if (items.length >= 10) break;
    }
    return Response.json({ items, count: items.length, source: "Moly.hu" }, { headers: { "Cache-Control": "public, max-age=300" } });
  } catch (error) {
    return Response.json({ error: "A Moly.hu jelenleg nem érhető el", detail: String(error?.message || error), items: [] }, { status: 502 });
  }
};
