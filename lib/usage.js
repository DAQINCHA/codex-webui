import { open } from "node:fs/promises";
import { relative } from "node:path";
import { resolveSafeRegularFile } from "./server-security.js";

function windowData(value, now) {
  if (!value) return null;
  const usedPercent = value.usedPercent ?? value.used_percent;
  const windowDurationMins = value.windowDurationMins ?? value.window_minutes;
  const resetsAt = value.resetsAt ?? value.resets_at;
  if (!Number.isFinite(usedPercent) || ![300, 10080].includes(windowDurationMins)) return null;
  if (Number.isFinite(resetsAt) && resetsAt * 1000 <= now) return null;
  return {usedPercent, windowDurationMins, resetsAt:Number.isFinite(resetsAt) ? resetsAt : null};
}

export function publicLimits(value, now = Date.now()) {
  if (!value || (value.limitId ?? value.limit_id ?? "codex") !== "codex") return null;
  const primary = windowData(value.primary, now);
  const secondary = windowData(value.secondary, now);
  return primary || secondary ? { primary, secondary } : null;
}

// Only inspect the tail of existing Codex rollouts. No transcripts or account
// identifiers leave this function. Never merge snapshots from separate turns.
async function lastReport(root, path, after) {
  const file = resolveSafeRegularFile(root, relative(root, path));
  if (!file) return null;
  const fd = await open(file, "r");
  try {
    const {size, mtimeMs} = await fd.stat();
    if (mtimeMs < after) return null;
    const bytes = Buffer.alloc(Math.min(size, 512 * 1024));
    const {bytesRead} = await fd.read(bytes, 0, bytes.length, size - bytes.length);
    const lines = bytes.toString("utf8", 0, bytesRead).split("\n");
    for (let i = lines.length - 1; i >= 0; --i) {
      if (!lines[i].includes('"rate_limits"')) continue;
      let entry;
      try { entry = JSON.parse(lines[i]); } catch { continue; }
      if (entry.type !== "event_msg" || entry.payload?.type !== "token_count") continue;
      const recordedAt = Date.parse(entry.timestamp);
      if (!Number.isFinite(recordedAt) || recordedAt < after || recordedAt > Date.now()) continue;
      const rateLimits = publicLimits(entry.payload.rate_limits);
      if (rateLimits) return {rateLimits, recordedAt};
    }
    return null;
  } finally { await fd.close(); }
}

export function createUsageReader(request, sessionsRoot) {
  let cached, pending, generation = 0, changedAt = 0, retryAfter = 0;

  function update(value) {
    const rateLimits = publicLimits(value);
    if (rateLimits) cached = {report:{rateLimits}, until:Date.now() + 60000};
  }

  async function recent(version) {
    const {account} = await request("account/read", {refreshToken:false});
    if (account?.type !== "chatgpt") return null;
    const {data} = await request("thread/list", {limit:8, sortKey:"recency_at", sortDirection:"desc"});
    let latest = null;
    const after = Math.max(changedAt, Date.now() - 24 * 60 * 60 * 1000);
    for (const row of data || []) {
      if (!row.path) continue;
      const report = await lastReport(sessionsRoot(), row.path, after).catch(() => null);
      if (report && (!latest || report.recordedAt > latest.recordedAt)) latest = report;
    }
    if (version !== generation) return null;
    return latest;
  }

  async function load(version) {
    // Ask for the local state before a slow network call can occupy app-server.
    const report = await recent(version).catch(() => null);
    if (version !== generation) return {rateLimits:null};
    if (cached?.until > Date.now()) return cached.report;
    if (report) cached = {report, until:Date.now() + 30000};
    const fresh = report && Date.now() - report.recordedAt < 5 * 60000;
    if (!fresh && Date.now() >= retryAfter) {
      retryAfter = Date.now() + 5 * 60000;
      const live = request("account/rateLimits/read").then(result => {
        if (version === generation) update(result.rateLimitsByLimitId?.codex ?? result.rateLimits);
      }).catch(() => {});
      if (!report) await live;
    }
    return version === generation && cached?.until > Date.now() ? cached.report : {rateLimits:null};
  }

  async function read() {
    if (cached?.until > Date.now() && publicLimits(cached.report.rateLimits)) return cached.report;
    const version = generation;
    pending ??= load(version).finally(() => { if (version === generation) pending = null });
    return pending;
  }

  function invalidate() {
    generation++;
    cached = pending = null;
    changedAt = Date.now();
    retryAfter = 0;
  }

  return {read, update, invalidate};
}
