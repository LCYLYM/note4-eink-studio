import {projectTree} from '../../shared/unified-app/virtual-project.mjs';

/** Persistent facts are authoritative; transcript compaction never rewrites them. */
export const textBytes = (value: any) => new TextEncoder().encode(JSON.stringify(value)).length;

export function modelWork(work: any) {
  const result = structuredClone(work);
  if (result.spec?.js?.files) {
    const js = result.spec.js;
    js.project = {...projectTree(js.files), project_md: js.files['project.md'] ?? ''};
    delete js.files;
    delete js.source;
  }
  if (result.spec?.js?.secret) {
    delete result.spec.js.secret;
    result.spec.js.stored_secret = true;
  }
  if (result.spec?.js?.relay_url) {
    delete result.spec.js.relay_url;
    result.spec.js.stored_relay = true;
  }
  if (result.spec?.js?.photos) {
    result.spec.js.stored_photos = result.spec.js.photos.length;
    delete result.spec.js.photos;
  }
  for (const page of result.spec?.pages ?? []) {
    if (page.image_data_url) {
      delete page.image_data_url;
      page.stored_image_preserved = true;
    }
  }
  if (result.spec?.reader?.text?.length > 4096) {
    const text = result.spec.reader.text;
    result.spec.reader = {
      stored_text_preserved: true,
      character_count: text.length,
      preview: text.slice(0, 512),
    };
  }
  return result;
}

export function workWriteReceipt(work: any, changedFields: string[], extra: Record<string, any> = {}) {
  return {
    ok: true,
    id: work.id,
    rev: work.rev,
    title: work.spec?.title,
    kind: work.spec?.kind,
    ...(work.spec?.js ? {source_bytes: new TextEncoder().encode(String(work.spec.js.source ?? '')).length} : {}),
    changed_fields: changedFields,
    ...extra,
  };
}

export function toolReceipt(value: any) {
  if (!value || typeof value !== 'object') return value;
  const keep = [
    'ok', 'id', 'rev', 'state', 'revision', 'error', 'code', 'fix_hints', 'next_action',
    'checks', 'results', 'byte_length', 'source_bytes', 'edits_applied',
    'changed_fields', 'build_id', 'service_id', 'fingerprint', 'network', 'hardware',
    'path', 'start', 'end', 'total_lines', 'finish_gate_passed', 'engine_check', 'plan', 'last_green_rev', 'next_suggestions', 'failed_step', 'einkSummary', 'coachingHints', 'changeset',
  ];
  const out: Record<string, any> = Object.fromEntries(
    keep.filter(k => value[k] !== undefined).map(k => [k, value[k]])
  );
  if (value.js && typeof value.js === 'object') {
    out.engine_check = {
      ms: value.js.slowest_handler_ms_estimate,
      keys: value.js.keys,
      net: value.js.net_requests_tested_offline,
      mock_net: value.js.mock_net_tested ?? 0,
      oob: value.js.oob_pixels ?? 0,
      store_keys: value.js.store_keys,
      store_bytes: value.js.store_bytes,
      finish_gate_passed: value.js.finish_gate_passed,
      regression_cases: value.js.regression_cases,
      verified_actions: value.js.verified_actions,
      verified_icons: value.js.verified_icons,
      einkSummary: value.js.einkSummary,
      layout_errors: value.js.layout_errors?.slice(0, 4),
      layout_hints: value.js.layout_hints?.slice(0, 3),
      ...(value.js.fix_hints?.length ? {fix_hints: value.js.fix_hints} : {}),
    };
  }
  if (Array.isArray(value.matches)) {
    out.matched_apis = value.matches.map((m: any) => m.id);
    if (Array.isArray(value.resolved_cities) && value.resolved_cities.length) {
      out.resolved_cities = value.resolved_cities.map((c: any) => c.name);
    }
  } else if (Array.isArray(value.apis)) {
    out.total_apis = value.total ?? value.apis.length;
  }
  return out;
}

/**
 * Self-healing transcript sanitizer:
 * Guarantees every assistant message with tool_calls is immediately followed by
 * matching role:"tool" messages for every tool_call_id, and drops orphan tool
 * messages. Preserves valid prefix messages byte-for-byte so KV prefix cache stays hot.
 */
export function sanitizeMessages(raw: any[]): any[] {
  if (!Array.isArray(raw) || !raw.length) return [];
  const out: any[] = [];
  let i = 0;
  while (i < raw.length) {
    const m = raw[i];
    if (!m || typeof m !== 'object' || typeof m.role !== 'string') {
      i++;
      continue;
    }
    if (m.role === 'tool') {
      // Orphan tool message not immediately following its assistant tool_calls
      i++;
      continue;
    }
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      const ids = new Set<string>();
      const validCalls = m.tool_calls.filter((c: any) => {
        if (!c || typeof c.id !== 'string' || !c.id || !c.function?.name || ids.has(c.id)) return false;
        ids.add(c.id);
        return true;
      });
      if (!validCalls.length) {
        if (m.content) out.push({role: 'assistant', content: String(m.content)});
        i++;
        continue;
      }
      const expected = new Set<string>(validCalls.map((c: any) => c.id));
      const collected = new Map<string, any>();
      let j = i + 1;
      while (j < raw.length && raw[j]?.role === 'tool') {
        const tm = raw[j];
        if (typeof tm.tool_call_id === 'string' && expected.has(tm.tool_call_id) && !collected.has(tm.tool_call_id)) {
          collected.set(tm.tool_call_id, {
            role: 'tool',
            tool_call_id: tm.tool_call_id,
            content: typeof tm.content === 'string' ? tm.content : JSON.stringify(tm.content ?? {}),
          });
        }
        j++;
      }
      out.push(validCalls.length === m.tool_calls.length ? m : {...m, tool_calls: validCalls});
      for (const c of validCalls) {
        out.push(
          collected.get(c.id) ?? {
            role: 'tool',
            tool_call_id: c.id,
            content: JSON.stringify({ok: false, code: 'INTERRUPTED', error: 'Tool execution was interrupted before completion.'}),
          }
        );
      }
      i = j;
      continue;
    }
    out.push(m);
    i++;
  }
  return out;
}

/**
 * Smooth tiered compaction:
 * Keeps the static system prompt untouched, packs a concise structured summary
 * + latest work snapshot, and retains the last 2 completed user/assistant turns
 * (stripped of bulky code payloads) so multi-turn nuance is never lost.
 */
export function projectReceipts(steps: any[]) {
  const effective = steps.filter(step => step.result && (step.result.ok === false ||
    !['read_file', 'get_work', 'get_template', 'discover_capabilities'].includes(step.tool)));
  const recent = effective.slice(-4);
  const last = [...effective].reverse().find(step => step.result.ok === false ||
    ['check_work', 'run_playtest', 'platform_final_check'].includes(step.tool) ||
    step.tool === 'plan_step' && step.result.last_green_rev !== undefined);
  const receipt = (step: any) => ({tool: step.tool, result: toolReceipt(step.result)});
  return {recent: recent.map(receipt), last: last ? receipt(last) : undefined,
    history: [...(last && !recent.includes(last) ? [last] : []), ...recent].map(receipt)};
}

export function compactContext(
  system: string,
  canonical: any,
  work: any,
  serviceIds: string[],
  steps: any[],
  oldMessages: any[] = [],
  plan?: unknown,
  layoutSpec?: unknown
) {
  const recentReqs = (canonical?.requirements ?? []).slice(-12);
  const pinned = recentReqs.slice(0, -1).map((r: any) => String(r?.text ?? '').trim().replace(/\s+/g, ' ').slice(0, 320)).filter(Boolean);
  const request = String(recentReqs.at(-1)?.text ?? '').trim();
  if (work.spec?.js?.files) {
    const {project} = modelWork(work).spec.js;
    const {recent, last} = projectReceipts(steps);
    return [
      {role: 'system', content: system},
      {role: 'user', content: JSON.stringify({
        source: 'project-checkpoint',
        work_id: work.id,
        rev: work.rev,
        request,
        pinned_requirements: pinned,
        project,
        plan,
        ...(layoutSpec ? {layout_spec: layoutSpec} : {}),
        recent_results: recent,
        ...(last ? {last_error_or_regression: last} : {}),
      })},
    ];
  }
  // Extract concise recent dialogue turns (user request text + assistant plain reply)
  const recentTurns: Array<{user: string; assistant?: string}> = [];
  for (const m of oldMessages) {
    if (m?.role === 'user') {
      let text = '';
      if (typeof m.content === 'string') {
        try {
          const parsed = JSON.parse(m.content);
          if (parsed?.source === 'persistent-checkpoint' || parsed?.source === 'deterministic-final-check') continue;
          text = String(parsed?.request ?? '').trim();
        } catch {
          text = m.content.trim();
        }
      }
      if (text) recentTurns.push({user: text.slice(0, 240)});
    } else if (m?.role === 'assistant' && !m.tool_calls?.length && m.content && recentTurns.length) {
      recentTurns[recentTurns.length - 1].assistant = String(m.content).slice(0, 240);
    }
  }

  return [
    {role: 'system', content: system},
    {
      role: 'user',
      content: JSON.stringify({
        source: 'persistent-checkpoint',
        work_id: work.id,
        pinned_requirements: request ? [...pinned, request] : pinned,
        recent_dialogue: recentTurns.slice(-3),
        current_work: modelWork(work),
        ...(layoutSpec ? {layout_spec: layoutSpec} : {}),
        service_ids: serviceIds,
        recent_checks: steps.slice(-6).map(s => ({tool: s.tool, result: toolReceipt(s.result)})),
      }),
    },
  ];
}

export function redactReply(text: string): string {
  return String(text ?? '')
    .replace(/sk-[a-zA-Z0-9_-]{16,}/g, '[redacted]')
    .replace(/n4r_[a-f0-9]{20,}/g, '[redacted]')
    .trim();
}
