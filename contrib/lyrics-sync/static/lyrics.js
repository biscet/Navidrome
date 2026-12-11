const lyricsIds = ["processed", "total", "updated", "found", "notFound", "errors"];

async function refreshLyricsStatus() {
  const res = await fetch("/api/status");
  const data = await res.json();
  for (const id of lyricsIds) {
    document.getElementById(id).textContent = data[id] ?? 0;
  }
  document.getElementById("plainOnly").textContent = data.skippedPlainOnly ?? 0;
  document.getElementById("message").textContent = data.message || "Idle";
  document.getElementById("logs").textContent = (data.logs || []).join("\n");
  document.getElementById("start").disabled = data.running;

  const pct = data.total ? Math.round((data.processed / data.total) * 100) : 0;
  document.getElementById("fill").style.width = `${pct}%`;
}

document.getElementById("start").addEventListener("click", async () => {
  const limitValue = document.getElementById("limit").value.trim();
  await fetch("/api/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      overwrite: document.getElementById("overwrite").checked,
      dryRun: document.getElementById("dryRun").checked,
      limit: limitValue ? Number(limitValue) : null,
    }),
  });
  await refreshLyricsStatus();
});

setInterval(refreshLyricsStatus, 1200);
refreshLyricsStatus();
