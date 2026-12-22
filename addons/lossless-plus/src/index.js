/**
 * ReChord Lossless+ — unified music catalog add-on.
 *
 * Providers:
 * - Jamendo: FLAC stream where the API returns it; requires JAMENDO_CLIENT_ID.
 * - Internet Archive: only items with an explicit public-domain / Creative
 *   Commons license and an actual FLAC file are returned.
 * - Audius: on-demand MP3; never labelled lossless.
 *
 * This is a Cloudflare Worker implementing ReChord's HTTP add-on protocol.
 */

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "access-control-allow-origin": "*",
  "cache-control": "public, max-age=60",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function clean(value, max = 500) {
  return String(value ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
}

function idEncode(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function idDecode(value) {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

function licenseLabel(url) {
  const value = String(url ?? "").toLowerCase();
  const match = value.match(/licenses\/(by(?:-sa|-nc|-nd|-nc-sa|-nc-nd)?|zero)\/(\d+(?:\.\d+)?)/);
  if (match) return `CC ${match[1].toUpperCase()} ${match[2]}`;
  if (value.includes("publicdomain") || value.includes("creativecommons.org/publicdomain")) return "Public Domain";
  return "";
}

function allowedLicense(url) {
  const value = String(url ?? "").toLowerCase();
  return value.includes("creativecommons.org/licenses/") ||
    value.includes("creativecommons.org/publicdomain/");
}

function escapeLucenePhrase(value) {
  return value.replace(/[+\\-!(){}\\[\\]^"~*?:\\\\/]/g, "\\\\function allowedLicense(url) {
  const value = String(url ?? "").toLowerCase();
  return value.includes("creativecommons.org/licenses/") ||
    value.includes("creativecommons.org/publicdomain/");
}");
}

async function fetchJson(url, headers = {}) {
  const response = await fetch(url, { headers, cf: { cacheTtl: 60, cacheEverything: true } });
  if (!response.ok) throw new Error(`Upstream returned HTTP ${response.status}`);
  return response.json();
}

async function searchJamendo(query, env, limit) {
  if (!env.JAMENDO_CLIENT_ID) return [];
  const url = new URL("https://api.jamendo.com/v3.0/tracks/");
  Object.entries({
    client_id: env.JAMENDO_CLIENT_ID,
    format: "json",
    limit: String(limit),
    search: query,
    audioformat: "flac",
    audiodlformat: "flac",
    include: "licenses",
    type: "single albumtrack",
  }).forEach(([key, value]) => url.searchParams.set(key, value));

  const body = await fetchJson(url);
  return (body.results ?? []).filter(track => track.audio).map(track => {
    const license = clean(track.license_ccurl, 250);
    if (!allowedLicense(license)) return null;
    const label = licenseLabel(license);
    return {
      id: `jamendo:${track.id}`,
      title: clean(track.name),
      artist: clean(track.artist_name, 200),
      album: [clean(track.album_name, 180), "Jamendo", label].filter(Boolean).join(" · "),
      duration: Number(track.duration) || undefined,
      artworkURL: clean(track.album_image || track.image, 1000),
      format: "flac",
      audioQuality: "LOSSLESS",
      streamURL: clean(track.audio, 2000),
      provider: "Jamendo",
    };
  });
}

async function searchAudius(query, env, limit) {
  const url = new URL("https://api.audius.co/v1/tracks/search");
  url.searchParams.set("query", query);
  url.searchParams.set("limit", String(limit));
  const headers = env.AUDIUS_API_KEY ? { "x-api-key": env.AUDIUS_API_KEY } : {};
  const body = await fetchJson(url, headers);
  return (body.data ?? []).filter(track => track.is_streamable !== false).map(track => ({
    id: `audius:${track.id}`,
    title: clean(track.title),
    artist: clean(track.user?.name, 200),
    album: "Audius",
    duration: Number(track.duration) || undefined,
    artworkURL: clean(track.artwork?.["480x480"] || track.artwork?.["150x150"], 1000),
    format: "mp3",
    audioQuality: "HIGH",
    provider: "Audius",
  }));
}

async function archiveItem(identifier) {
  const metadata = await fetchJson(`https://archive.org/metadata/${encodeURIComponent(identifier)}`);
  const license = metadata.metadata?.licenseurl || metadata.metadata?.license || "";
  if (!allowedLicense(license)) return null;

  const files = (metadata.files ?? []).filter(file => {
    const name = String(file.name ?? "").toLowerCase();
    const format = String(file.format ?? "").toLowerCase();
    return name.endsWith(".flac") || format === "flac";
  }).sort((a, b) => Number(b.size || 0) - Number(a.size || 0));

  const file = files[0];
  if (!file?.name) return null;
  const title = clean(metadata.metadata?.title || identifier);
  const creator = clean(metadata.metadata?.creator || metadata.metadata?.artist || "Internet Archive", 200);
  const label = licenseLabel(license);
  return {
    id: `archive:${idEncode({ identifier, filename: file.name })}`,
    title,
    artist: creator,
    album: [clean(metadata.metadata?.collection?.[0] || "Internet Archive", 170), "Internet Archive", label].filter(Boolean).join(" · "),
    artworkURL: `https://archive.org/services/img/${encodeURIComponent(identifier)}`,
    format: "flac",
    audioQuality: "LOSSLESS",
    streamURL: `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(file.name)}`,
    provider: "Internet Archive",
  };
}

async function searchArchive(query, limit) {
  const url = new URL("https://archive.org/advancedsearch.php");
  url.searchParams.set("q", `mediatype:audio AND title:"${escapeLucenePhrase(query)}"`);
  url.searchParams.set("fl[]", "identifier");
  url.searchParams.set("fl[]", "title");
  url.searchParams.set("rows", String(Math.min(limit, 8)));
  url.searchParams.set("output", "json");
  const body = await fetchJson(url);
  const docs = body.response?.docs ?? [];
  const items = await Promise.allSettled(docs.map(doc => archiveItem(doc.identifier)));
  return items.filter(item => item.status === "fulfilled" && item.value).map(item => item.value);
}

function sortTracks(tracks) {
  const rank = track => track.format === "flac" ? 0 : 1;
  return tracks.sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title));
}

async function searchAll(query, env) {
  const q = clean(query, 180);
  if (!q) return [];
  const [jamendo, archive, audius] = await Promise.allSettled([
    searchJamendo(q, env, 12),
    searchArchive(q, 8),
    searchAudius(q, env, 12),
  ]);
  const tracks = [];
  for (const result of [jamendo, archive, audius]) {
    if (result.status === "fulfilled") tracks.push(...result.value);
  }
  // Keep cross-provider alternatives visible; a same-title upload is not
  // necessarily the same master recording.
  return sortTracks(tracks).slice(0, 40);
}

async function streamFor(id, env) {
  if (id.startsWith("jamendo:")) {
    const trackId = id.slice("jamendo:".length);
    if (!env.JAMENDO_CLIENT_ID) return null;
    const url = new URL("https://api.jamendo.com/v3.0/tracks/");
    url.searchParams.set("client_id", env.JAMENDO_CLIENT_ID);
    url.searchParams.set("format", "json");
    url.searchParams.set("id", trackId);
    url.searchParams.set("audioformat", "flac");
    url.searchParams.set("include", "licenses");
    const body = await fetchJson(url);
    const track = body.results?.[0];
    if (!track?.audio || !allowedLicense(track.license_ccurl)) return null;
    return { url: track.audio, format: "flac", quality: "LOSSLESS", codec: "flac" };
  }

  if (id.startsWith("audius:")) {
    const trackId = id.slice("audius:".length);
    const url = new URL(`https://api.audius.co/v1/tracks/${encodeURIComponent(trackId)}/stream`);
    if (env.AUDIUS_API_KEY) url.searchParams.set("api_key", env.AUDIUS_API_KEY);
    return { url: url.toString(), format: "mp3", quality: "HIGH", codec: "mp3" };
  }

  if (id.startsWith("archive:")) {
    const { identifier, filename } = idDecode(id.slice("archive:".length));
    const metadata = await fetchJson(`https://archive.org/metadata/${encodeURIComponent(identifier)}`);
    const license = metadata.metadata?.licenseurl || metadata.metadata?.license || "";
    if (!allowedLicense(license)) return null;
    const file = (metadata.files ?? []).find(item => item.name === filename);
    if (!file || !(filename.toLowerCase().endsWith(".flac") || String(file.format).toLowerCase() === "flac")) return null;
    return {
      url: `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(filename)}`,
      format: "flac",
      quality: "LOSSLESS",
      codec: "flac",
    };
  }
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, OPTIONS",
        "access-control-allow-headers": "content-type",
      }});
    }

    if (url.pathname === "/manifest.json") {
      return json({
        id: "rechord-lossless-plus",
        name: "ReChord Lossless+ Unified Catalog",
        version: "0.1.0",
        resources: ["search", "stream"],
        searchMetadata: false,
        settings: [{
          key: "quality",
          default: "best",
          options: [
            { value: "best", label: "Best available (FLAC first)" },
            { value: "flac", label: "FLAC only" },
            { value: "any", label: "Include all available formats" }
          ]
        }],
        allowDownloads: false
      });
    }

    if (url.pathname === "/search") {
      const tracks = await searchAll(url.searchParams.get("q") || "", env);
      const quality = url.searchParams.get("quality") || "best";
      const filtered = quality === "flac"
        ? tracks.filter(track => track.format === "flac")
        : quality === "any" ? tracks : tracks;
      return json({ tracks: filtered.map(({ provider, ...track }) => track) });
    }

    if (url.pathname.startsWith("/stream/")) {
      const id = decodeURIComponent(url.pathname.slice("/stream/".length));
      try {
        const stream = await streamFor(id, env);
        return stream ? json(stream) : json({ error: "No authorized stream is available for this track." }, 404);
      } catch (error) {
        return json({ error: clean(error?.message || "Upstream stream lookup failed", 300) }, 502);
      }
    }

    return json({ error: "Not found" }, 404);
  }
};
