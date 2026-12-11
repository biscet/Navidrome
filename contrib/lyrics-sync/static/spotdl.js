const state = {
  busy: false,
  tracks: [],
};

const els = {
  form: document.getElementById("lookupForm"),
  source: document.getElementById("source"),
  format: document.getElementById("format"),
  preload: document.getElementById("preload"),
  lookup: document.getElementById("lookup"),
  cancel: document.getElementById("cancel"),
  download: document.getElementById("download"),
  selectAll: document.getElementById("selectAll"),
  selectNone: document.getElementById("selectNone"),
  resultPanel: document.getElementById("resultPanel"),
  tracks: document.getElementById("tracks"),
  trackCount: document.getElementById("trackCount"),
  lookupMessage: document.getElementById("lookupMessage"),
  settings: document.getElementById("settings"),
  foundTracks: document.getElementById("foundTracks"),
  selectedTracks: document.getElementById("selectedTracks"),
  previewTracks: document.getElementById("previewTracks"),
  spotdlErrors: document.getElementById("spotdlErrors"),
  lookupLogs: document.getElementById("lookupLogs"),
  downloadLogs: document.getElementById("downloadLogs"),
};

function selectedIds() {
  return Array.from(document.querySelectorAll(".track__check:checked")).map((item) => item.value);
}

function updateSelectionStats() {
  const count = selectedIds().length;
  els.selectedTracks.textContent = count;
  els.download.disabled = state.busy || count === 0;
}

function setBusy(data) {
  const busy = data.lookupRunning || data.downloadRunning;
  state.busy = busy;
  els.lookup.disabled = busy;
  els.cancel.disabled = !busy;
  els.source.disabled = busy;
  els.format.disabled = busy;
  els.preload.disabled = busy;
  updateSelectionStats();
}

function appendText(parent, text, className) {
  const node = document.createElement("div");
  if (className) node.className = className;
  node.textContent = text;
  parent.appendChild(node);
}

function renderTracks(tracks) {
  state.tracks = tracks || [];
  els.tracks.replaceChildren();
  els.resultPanel.classList.toggle("panel--hidden", state.tracks.length === 0);
  els.trackCount.textContent = `${state.tracks.length} track${state.tracks.length === 1 ? "" : "s"}`;
  els.foundTracks.textContent = state.tracks.length;
  els.previewTracks.textContent = state.tracks.filter((track) => track.previewUrl).length;

  for (const track of state.tracks) {
    const row = document.createElement("article");
    row.className = "track";

    const checkbox = document.createElement("input");
    checkbox.className = "track__check";
    checkbox.type = "checkbox";
    checkbox.value = track.id;
    checkbox.checked = true;
    checkbox.addEventListener("change", updateSelectionStats);
    row.appendChild(checkbox);

    const cover = document.createElement("img");
    cover.className = "track__cover";
    cover.alt = "";
    if (track.coverUrl) cover.src = track.coverUrl;
    row.appendChild(cover);

    const meta = document.createElement("div");
    meta.className = "track__meta";
    const title = document.createElement("div");
    title.className = "track__title";
    title.textContent = track.title || "Unknown title";
    if (track.explicit) {
      const badge = document.createElement("span");
      badge.className = "track__badge";
      badge.textContent = "E";
      title.appendChild(badge);
    }
    meta.appendChild(title);
    appendText(
      meta,
      `${track.artists || "Unknown artist"} · ${track.album || "Unknown album"} · ${track.durationLabel || "0:00"}`,
      "track__subline",
    );
    if (track.listName) appendText(meta, track.listName, "track__subline");
    row.appendChild(meta);

    const player = document.createElement("div");
    player.className = "track__player";
    if (track.previewUrl) {
      const audio = document.createElement("audio");
      audio.className = "track__audio";
      audio.controls = true;
      audio.preload = "none";
      audio.src = track.previewUrl;
      player.appendChild(audio);
    } else {
      appendText(player, "Preview unavailable", "track__missing-preview");
    }
    row.appendChild(player);

    els.tracks.appendChild(row);
  }

  updateSelectionStats();
}

async function refreshSpotdlStatus() {
  const res = await fetch("/api/spotdl/status");
  const data = await res.json();
  els.lookupMessage.textContent = data.downloadRunning ? data.downloadMessage : data.message;
  const fallback = `${(data.fallbackFormat || "mp3").toUpperCase()} ${data.fallbackBitrate || "320k"}`;
  els.settings.textContent = `${(data.format || "m4a").toUpperCase()} · fallback ${fallback} · ${data.generateLrc ? "LRC on" : "LRC off"} · lookup ${data.lookupTimeoutSeconds || 180}s`;
  els.spotdlErrors.textContent = data.errors ?? 0;
  els.lookupLogs.textContent = (data.logs || []).join("\n");
  els.downloadLogs.textContent = (data.downloadLogs || []).join("\n");

  if (JSON.stringify(state.tracks) !== JSON.stringify(data.tracks || [])) {
    renderTracks(data.tracks || []);
  }

  setBusy(data);
}

els.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const source = els.source.value.trim();
  if (!source) return;

  await fetch("/api/spotdl/lookup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      source,
      format: els.format.value,
      preload: els.preload.checked,
    }),
  });
  await refreshSpotdlStatus();
});

els.download.addEventListener("click", async () => {
  const ids = selectedIds();
  if (ids.length === 0) return;

  await fetch("/api/spotdl/download", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids, format: els.format.value }),
  });
  await refreshSpotdlStatus();
});

els.cancel.addEventListener("click", async () => {
  await fetch("/api/spotdl/cancel", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  await refreshSpotdlStatus();
});

els.selectAll.addEventListener("click", () => {
  for (const item of document.querySelectorAll(".track__check")) item.checked = true;
  updateSelectionStats();
});

els.selectNone.addEventListener("click", () => {
  for (const item of document.querySelectorAll(".track__check")) item.checked = false;
  updateSelectionStats();
});

setInterval(refreshSpotdlStatus, 1500);
refreshSpotdlStatus();
