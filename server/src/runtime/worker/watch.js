const EXCEPTION = "exception";

function textOf(value) {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function messageOf(message) {
  const parts = Array.isArray(message) ? message : [message];
  return parts.map(textOf).join(" ");
}

function reportOf(item, runIdHeader) {
  const logs = (item.logs ?? []).map(({ timestamp, level, message }) => ({
    at: timestamp,
    level,
    text: messageOf(message),
  }));
  const exceptions = (item.exceptions ?? []).map((thrown) => ({
    at: thrown.timestamp,
    level: EXCEPTION,
    text: `${thrown.name}: ${messageOf(thrown.message)}`,
  }));
  return {
    runId: item.event?.request?.headers?.[runIdHeader] ?? null,
    outcome: item.outcome,
    lines: [...logs, ...exceptions],
  };
}

export default {
  /** Shares the function's one thread, so no answer means the function is holding it. */
  fetch() {
    return new Response(null, { status: 204 });
  },
  async tail(items, env) {
    const reports = items.map((item) => reportOf(item, env.RUN_ID_HEADER));
    const response = await env.REPORTS.fetch("http://reports/", {
      method: "POST",
      body: JSON.stringify(reports),
    });
    await response.body?.cancel();
  },
};
