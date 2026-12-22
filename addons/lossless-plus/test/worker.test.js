import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const jamendoTrack = {
  id: "101",
  name: "Open Skies",
  artist_name: "Example Artist",
  album_name: "First Light",
  duration: 180,
  album_image: "https://images.example/album.jpg",
  audio: "https://audio.example/open-skies.flac",
  license_ccurl: "https://creativecommons.org/licenses/by/4.0/",
};

function mockFetch() {
  return async input => {
    const url = new URL(input);
    if (url.hostname === "api.jamendo.com") {
      return Response.json({ results: [jamendoTrack] });
    }
    if (url.hostname === "api.audius.co") {
      return Response.json({ data: [{
        id: "aud-1",
        title: "Night Drive",
        user: { name: "Audius Artist" },
        duration: 210,
        is_streamable: true,
        artwork: { "480x480": "https://images.example/audius.jpg" },
      }] });
    }
    if (url.hostname === "archive.org" && url.pathname === "/advancedsearch.php") {
      return Response.json({ response: { docs: [{ identifier: "ia-test-item" }] } });
    }
    if (url.hostname === "archive.org" && url.pathname.startsWith("/metadata/")) {
      return Response.json({
        metadata: {
          title: "Archive Recording",
          creator: "Archive Artist",
          collection: ["Test Collection"],
          licenseurl: "https://creativecommons.org/licenses/by-sa/4.0/",
        },
        files: [{ name: "recording.flac", format: "Flac", size: "1000" }],
      });
    }
    throw new Error(`Unexpected upstream request: ${url}`);
  };
}

test("manifest declares the ReChord search and stream protocol", async () => {
  const response = await worker.fetch(new Request("https://addon.example/manifest.json"), {});
  const manifest = await response.json();
  assert.equal(manifest.id, "rechord-lossless-plus");
  assert.deepEqual(manifest.resources, ["search", "stream"]);
  assert.equal(manifest.settings[0].default, "best");
});

test("combined search merges Jamendo FLAC, Archive FLAC and Audius MP3", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = mockFetch();
  try {
    const response = await worker.fetch(
      new Request("https://addon.example/search?q=example"),
      { JAMENDO_CLIENT_ID: "test-client" },
    );
    const { tracks } = await response.json();
    assert.equal(tracks.length, 3);
    assert.deepEqual(tracks.map(track => track.format), ["flac", "flac", "mp3"]);
    assert.ok(tracks.every(track => track.audioQuality !== "LOSSLESS" || track.format === "flac"));
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("FLAC-only quality setting excludes Audius MP3", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = mockFetch();
  try {
    const response = await worker.fetch(
      new Request("https://addon.example/search?q=example&quality=flac"),
      { JAMENDO_CLIENT_ID: "test-client" },
    );
    const { tracks } = await response.json();
    assert.equal(tracks.length, 2);
    assert.ok(tracks.every(track => track.format === "flac"));
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("stream lookup labels Jamendo and Archive as FLAC and Audius as MP3", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = mockFetch();
  try {
    const env = { JAMENDO_CLIENT_ID: "test-client" };
    const archiveId = Buffer.from(JSON.stringify({
      identifier: "ia-test-item",
      filename: "recording.flac",
    })).toString("base64url");
    const jamendo = await worker.fetch(new Request("https://addon.example/stream/jamendo%3A101"), env);
    const archive = await worker.fetch(new Request(`https://addon.example/stream/archive%3A${archiveId}`), env);
    const audius = await worker.fetch(new Request("https://addon.example/stream/audius%3Aaud-1"), env);
    assert.equal((await jamendo.json()).codec, "flac");
    assert.equal((await archive.json()).codec, "flac");
    assert.equal((await audius.json()).codec, "mp3");
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("Internet Archive items without an allowed license are omitted", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(input);
    if (url.hostname === "archive.org" && url.pathname === "/advancedsearch.php") {
      return Response.json({ response: { docs: [{ identifier: "unlicensed-item" }] } });
    }
    if (url.hostname === "archive.org" && url.pathname.startsWith("/metadata/")) {
      return Response.json({
        metadata: { title: "Unlicensed", licenseurl: "https://example.com/unknown" },
        files: [{ name: "audio.flac", format: "Flac", size: "1000" }],
      });
    }
    if (url.hostname === "api.audius.co") return Response.json({ data: [] });
    throw new Error(`Unexpected upstream request: ${url}`);
  };
  try {
    const response = await worker.fetch(new Request("https://addon.example/search?q=test"), {});
    const { tracks } = await response.json();
    assert.equal(tracks.length, 0);
  } finally {
    globalThis.fetch = previousFetch;
  }
});
