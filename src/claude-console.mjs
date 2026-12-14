const PAGE_SIZE = 4_000;

function pageText(text, offset) {
  let end = Math.min(offset + PAGE_SIZE, text.length);
  // Do not split a UTF-16 surrogate pair between pages.
  if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end -= 1;
  return {
    offset,
    text: text.slice(offset, end),
    nextOffset: end < text.length ? end : null,
  };
}

export function formatConsoleResult(name, args, result) {
  const snap = result.structuredContent;
  if (!snap) return result;

  let value;
  if (name === "app_get_snapshot") {
    const { selectedJob, activeSessionId, scope, counts, sessions, jobs, engine, quota, models, settings, update, version } = snap;
    if (args.job_id && selectedJob?.jobId !== args.job_id) {
      return {
        isError: true,
        content: [{ type: "text", text: "Job not found in this scope. For a historical job, pass its session_id from All History." }],
      };
    }
    if (args.detail && args.detail !== "summary") {
      const turns = args.detail === "prompt" ? selectedJob.prompts : selectedJob.responses;
      const turn = args.whip_count === undefined ? turns?.at(-1) : turns?.find((item) => item.whipCount === args.whip_count);
      const text = args.detail === "diff" ? selectedJob.diffText : turn?.text;
      value = {
        jobId: selectedJob.jobId,
        detail: args.detail,
        whipCount: turn?.whipCount,
        availableTurns: turns?.map((item) => item.whipCount),
        ...(args.detail === "diff" ? { changedFiles: selectedJob.changedFiles, live: selectedJob.isLiveWorktreeDiff } : {}),
        ...(typeof text === "string" ? pageText(text, args.offset ?? 0) : { text: null, nextOffset: null }),
      };
    } else if (args.job_id) {
      const { events, prompts, responses, diffText, ...summary } = selectedJob;
      value = summary;
    } else {
      value = {
        activeSessionId, scope, counts, ...(scope === "all" ? { sessions } : {}), engine, quota, models, settings, update, version,
        jobs: jobs.map(({ jobId, sessionId, title, status, whipCount, updatedAt, workspace, lastEventText, canDelete }) =>
          ({ jobId, sessionId, title, status, whipCount, updatedAt, workspace, lastEventText, canDelete })),
      };
    }
  } else if (name === "app_refresh_quota") {
    value = { quota: snap.quota };
  } else if (name === "app_control_engine") {
    value = { models: snap.models, quota: snap.quota, engine: snap.engine };
  } else if (name === "app_update_settings") {
    value = { settings: snap.settings, dragonSpeakContextText: snap.dragonSpeakContextText };
  } else if (name === "app_dismiss_update") {
    value = { update: snap.update };
  }

  return {
    ...result,
    structuredContent: value,
    content: value ? [...result.content, { type: "text", text: JSON.stringify(value) }] : result.content,
  };
}
