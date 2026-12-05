
const base = (process.argv[2] || process.env.PROBE_BASE_URL || "").replace(/\/$/, "");
if (!base) {
  console.error(
    "Pass the environment to probe:\n" +
      "  node scripts/probe-upload-ceiling.mjs <base-url>\n" +
      "  PROBE_BASE_URL=https://... pnpm upload:probe",
  );
  process.exit(1);
}

const SIZES_KB = [1024, 4096, 4400, 4608, 8192];
const KB = 1024;

const post = async (url, bytes) => {
  const form = new FormData();
  form.append("type", "photo");
  form.append("file", new Blob([Buffer.alloc(bytes, 0x7f)], { type: "image/jpeg" }), "probe.jpg");
  const res = await fetch(url, { method: "POST", body: form });
  return { status: res.status, body: (await res.text()).slice(0, 120) };
};

const mb = kb => (kb / 1024).toFixed(2);

async function main() {
  console.log(`\nProbing ${base}\n`);

  console.log("1. Direct-to-S3 route");
  let presignLive = false;
  try {
    const res = await fetch(`${base}/api/upload/presign`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "photo", contentType: "image/jpeg", size: 8 * 1024 * KB }),
    });
    const body = await res.text();
    presignLive = res.status === 401 && body.includes("Unauthorised");
    const reason = presignLive
      ? " (401 unauthenticated is correct; the route is deployed)"
      : res.status === 404
        ? " (not deployed: this environment still proxies uploads)"
        : res.status === 405
          ? " (the waitlist gate answered, not the route: uploads cannot work here)"
          : ` (expected 401 from the route: ${body.replace(/\s+/g, " ").trim().slice(0, 80) || "no body"})`;
    console.log(`  ${presignLive ? "PASS" : "FAIL"} /api/upload/presign -> ${res.status}${reason}`);
  } catch (err) {
    console.log(`  FAIL /api/upload/presign -> unreachable: ${err.message}`);
  }
  if (!presignLive) process.exitCode = 1;

  console.log("\n2. Compute-runtime payload ceiling (legacy /api/upload)");
  let lastOk = null;
  let firstRejected = null;
  for (const kb of SIZES_KB) {
    let line;
    try {
      const { status, body } = await post(`${base}/api/upload`, kb * KB);
      const reachedHandler = status === 401 && body.includes("Unauthorised");
      if (reachedHandler) lastOk = kb;
      if (status === 413 && firstRejected === null) firstRejected = kb;
      line =
        `  ${String(mb(kb)).padStart(5)} MB -> ${status}` +
        (reachedHandler
          ? "  reached our handler"
          : status === 413
            ? "  killed by the platform, empty body"
            : `  ${body.replace(/\s+/g, " ").trim() || "(no body)"}`);
    } catch (err) {
      line = `  ${String(mb(kb)).padStart(5)} MB -> error: ${err.message}`;
    }
    console.log(line);
  }

  console.log("\n3. Verdict");
  if (lastOk !== null && firstRejected !== null) {
    console.log(
      `  Ceiling sits between ${mb(lastOk)} MB and ${mb(firstRejected)} MB on the compute runtime.`
    );
  }
  if (presignLive) {
    console.log("  PASS Uploads bypass the ceiling: the browser posts straight to S3.");
    console.log("       Now upload a >5 MB photo through the event wizard to confirm end to end.");
  } else {
    console.log("  FAIL The presign route did not answer with its own 401. Either it is missing,");
    console.log("       so uploads route through compute and anything over ~4.5 MB fails, or");
    console.log("       something in front of it (the waitlist gate) is answering instead.");
  }
  console.log("");
}

main().catch(err => {
  console.error(`\nProbe failed: ${err.message}\n`);
  process.exit(1);
});
