import {AGENT_LIMITS, StreamDelta, UserModelRuntime} from './model-router';
import {buildStaticSystemPrompt} from './skills';
import {JS_TEMPLATES, pickTemplate} from './js-templates';
import {suggestPublicApiHint} from './public-apis';
import {toolReceipt, sanitizeMessages, redactReply, projectReceipts} from './context';
import {boundToolResult, buildAgentRound} from './agent-round';
import {normalizeModelMessage} from './agent-message';
import {prepareChangeset} from './agent-changeset';
import {previewProjectRepair} from './agent-repair';
import {agentProjectSdk, previewAgentSdkMigration, validateAgentSdkWrite} from './agent-sdk';
import {ProjectContractError} from './agent-symbols';
import {appendAgentRecovery, type AgentState, type AgentTargetEvidence, type AgentTargetKey} from './agent-state';
import {agentTargetKey, inspectAgentTargets} from './agent-targets';
import {newFollowUp} from './agent-follow-up';
import {advancePlan, createPlan, trackProjectError, validateSuggestions, type PlanStep} from './project-agent';
import {lockedRegressionCases, parsePlaytestSuite} from './playtest';
import {runPlaytest} from './vm-check';
import {finishError} from './finish-diagnostic';
import {deriveSmartSuggestions, type EinkSuggestionBudget} from './playtest-eink';
import {STARTER_JS} from './compiler';
import {APP_LAYOUT_TOOL, validateAppLayout} from './app-layout';
import {ADAPTER_STARTER_TOOL, adapterStarter} from './adapter-starter';

const projectTools = [
  {name: 'preview_sdk_migration', description: 'Inspect migration of the exact saved JS revision to the current NOTE4 SDK. Returns local evidence and compatibility guidance; never saves or grants approval.',
    parameters: {type: 'object', properties: {work_id: {type: 'string'}, base_rev: {type: 'integer'}, to_abi: {type: 'integer'}},
      required: ['work_id', 'base_rev', 'to_abi']}},
  {name: 'plan', description: 'Define at most six ordered steps. For a unified project, set verify_case to the exact named replay check shared by both targets. Otherwise use a case ID in tests/playtest.json (the case can be added later); only legacy single-file apps may use finish_gate instead. Maintain project.md with goals, invariants and verified milestones.',
    parameters: {type: 'object', properties: {steps: {type: 'array', maxItems: 6, items: {type: 'object',
      properties: {id: {type: 'string'}, title: {type: 'string'}, verify_case: {type: 'string'}, acceptance: {type: 'string', maxLength: 160}}, required: ['id', 'title', 'verify_case']}}}, required: ['steps']}},
  {name: 'apply_changeset', description: 'Apply coordinated virtual-file edits as one revision. Include related logic, UI, notes and regression changes together. All files are checked before saving; on rejection nothing changes.',
    parameters: {type: 'object', properties: {work_id: {type: 'string'}, base_rev: {type: 'integer'},
      changes: {type: 'array', minItems: 1, maxItems: 12, items: {type: 'object',
        properties: {path: {type: 'string'}, action: {enum: ['add', 'edit', 'remove']}, old: {type: 'string'}, new: {type: 'string'}},
        required: ['path', 'action']}}}, required: ['work_id', 'base_rev', 'changes']}},
  {name: 'rollback_changeset', description: 'Restore files before this task’s latest applied changeset as a new revision. Cannot overwrite newer edits.',
    parameters: {type: 'object', properties: {work_id: {type: 'string'}, base_rev: {type: 'integer'}}, required: ['work_id', 'base_rev']}},
  {name: 'plan_step', description: 'Start the next pending step, or verify the active step with the WASM gate and its named Playtest case at the current revision. Supply up to three short next_suggestions on the final step.',
    parameters: {type: 'object', properties: {id: {type: 'string'}, action: {enum: ['start', 'verify']}, base_rev: {type: 'integer'},
      next_suggestions: {type: 'array', maxItems: 3, items: {type: 'string', maxLength: 14}}}, required: ['id', 'action', 'base_rev']}},
  {name: 'next_suggestions', description: 'Propose up to three actions of at most 14 characters for the next green revision, without editing it.',
    parameters: {type: 'object', properties: {items: {type: 'array', maxItems: 3, items: {type: 'string', maxLength: 14}}}, required: ['items']}},
];

function writesNewJs(name: string, args: Record<string, any>, work: any): boolean {
  const isJs = work.spec.kind === 'js';
  if (isJs && (work.spec.js?.files || work.spec.js?.source !== STARTER_JS)) return false;
  if (name === 'edit_source') return isJs && !!args.edits?.length;
  if (name === 'patch_work') return args.spec?.kind === 'js' && (!isJs || !!args.spec.js?.files || args.spec.js?.source !== STARTER_JS);
  if (name !== 'patch_fields' || !args.changes) return false;
  const c = args.changes;
  if ((c.kind ?? work.spec.kind) !== 'js') return false;
  return !isJs || Object.keys(c).some(key => key === 'js.source' || key === 'js.files' || key.startsWith('js.files.')) ||
    (c.js && (Object.hasOwn(c.js, 'source') || Object.hasOwn(c.js, 'files')));
}

function finishGateSummary(report: any) {
  const cases = report.js?.regression_cases;
  return cases?.length ? 'WASM Finish Gate + Playtest regressions passed: ' + cases.join(', ')
    : 'WASM Finish Gate passed; no Playtest regressions declared';
}

type VerifiedPlanStep = PlanStep & {legacy_finish_gate?: true};

async function verifyPlanAtRevision(s: any, plan: VerifiedPlanStep[], work: any, report: any, live: () => void,
    rememberBudget: (revision: number, budget: EinkSuggestionBudget) => void) {
  const files = work.spec.js?.files;
  const suite = parsePlaytestSuite(files?.['tests/playtest.json']);
  const passed = new Set<string>(report.js?.regression_cases ?? []);
  let verifiedTargets: [AgentTargetKey, AgentTargetKey & {digest: string}] | undefined;
  let note4Replay: AgentTargetEvidence | undefined;
  if (work.spec.unified_project && plan.some(step => step.status === 'done')) {
    const targets = await inspectAgentTargets(work, s.inspectTargetState);
    const note4 = targets?.['note4-nd4a']?.semantic_state;
    const next = targets?.['next-zxa'];
    if (!note4 || note4.digest !== next?.semantic_state?.digest || note4.schema_version !== next.semantic_state.schema_version) {
      throw Error('Shared semantic state could not be verified for both targets at this revision.');
    }
    const evidence = next.evidence;
    if (evidence?.level !== 'browser_wasm' && evidence?.level !== 'native_device') {
      throw Error('Next acceptance requires exact-revision execution evidence; NOTE4 or static proof does not count.');
    }
    for (const step of plan) {
      if (step.status === 'done' && !evidence.checks.some(check => check.id === step.verify_case && check.status === 'pass')) {
        throw Error('Next acceptance has no passing evidence for ' + step.verify_case);
      }
    }
    if (evidence.checks.some(check => check.status === 'fail')) throw Error('Next acceptance is blocked by a failed replay check.');
    if (next.checks_blocked) throw Error('Next acceptance is blocked by incomplete replay checks.');
    const note4Target = targets?.['note4-nd4a'];
    const note4Evidence = note4Target?.evidence;
    if (note4Evidence?.level === 'simulated' || note4Evidence?.level === 'native_device') {
      if (note4Evidence.checks.some(check => check.status === 'fail')) throw Error('NOTE4 acceptance is blocked by a failed replay check.');
      if (note4Target?.checks_blocked) throw Error('NOTE4 acceptance is blocked by incomplete replay checks.');
      note4Replay = note4Evidence;
    }
    verifiedTargets = [
      agentTargetKey(work, 'note4-nd4a'),
      {...agentTargetKey(work, 'next-zxa'), digest: evidence.digest},
    ];
  }
  for (const step of plan) {
    if (!verifiedTargets && step.status === 'done' && step.verified_rev === work.rev && !step.legacy_finish_gate) passed.add(step.verify_case);
  }
  const verified = [];
  for (const step of plan) {
    if (step.status !== 'done') {
      verified.push(step);
      continue;
    }
    if (!verifiedTargets && step.verify_case === 'finish_gate') {
      const previousJs = files && !step.legacy_finish_gate && step.verified_rev !== undefined && step.verified_rev !== work.rev
        ? s.get('revision', work.id + ':' + step.verified_rev)?.spec.js : undefined;
      if (!files || step.legacy_finish_gate || (previousJs && !previousJs.files)) {
        verified.push({...step, verified_rev: work.rev, verified_targets: undefined, legacy_finish_gate: true as const});
        continue;
      }
    }
    if (!passed.has(step.verify_case)) {
      const test = suite.find(test => test.id === step.verify_case);
      if (!test) {
        if (verifiedTargets && note4Replay?.checks.some(check => check.id === step.verify_case && check.status === 'pass')) {
          verified.push({...step, verified_rev: work.rev, verified_targets: [
            {...verifiedTargets[0], digest: note4Replay.digest}, verifiedTargets[1],
          ]});
          continue;
        }
        throw Error('Unknown plan verify_case: ' + step.verify_case);
      }
      live();
      const outcome = await runPlaytest(work.spec, test.steps);
      if (!outcome.ok) throw finishError('Playtest verify_case ' + test.id + ' failed at step ' + outcome.failed_step + ': ' + outcome.error,
        ...(outcome.fix_hints ?? []));
      rememberBudget(work.rev, outcome.einkSummary);
      passed.add(test.id);
    }
    verified.push({...step, verified_rev: work.rev, verified_targets: verifiedTargets});
  }
  return verified;
}

const isPureQuestion = (m: string) => {
  const s = String(m || '').trim();
  if (!s || s.length > 60) return false;
  if (/做|写|建|生成|改|加|删|换|把|调|修复|接入|设计/.test(s) && !/可以做|能做|能干|可以干|支持做/.test(s)) return false;
  return /你可以|你能|你会|干什么|做什么|干啥|做啥|怎么用|如何使用|有哪些功能|支持什么|是什么|介绍|推荐几个|怎么玩|怎么连|怎么发/.test(s);
};

export async function runAgent(s: any, task: any, auth: any, userRuntime?: UserModelRuntime) {
  const control = new AbortController();
  s.controllers.set(task.id, control);
  const timer = setTimeout(() => control.abort(), AGENT_LIMITS.wall_ms);
  let tokens = task.tokens ?? 0;
  let cachedTokens = task.cached_tokens ?? 0;
  let tools = task.tools_used ?? 0;
  let calls = task.model_calls ?? 0;
  let unknownUsage = task.usage_unknown ?? false;
  const initial = s.work(auth.id, task.work_id, auth.works);
  const originalRequest = task.original_request ?? s.get('work_context', task.work_id)?.original_request;
  const resumesApprovedRepair = task.finalize_repair_rev === initial.rev && initial.last_green_rev !== initial.rev;
  const serviceIds: string[] = task.service_ids ?? [];
  let promptKind = initial.spec.kind;
  let staticSystem = buildStaticSystemPrompt(promptKind);
  let messages: any[] = sanitizeMessages(task.context?.messages ?? []);
  let summary = task.context?.summary;
  let restart = !!initial.spec.js?.files && !!task.parent_id && !task.is_resume && !task.started_from_project_checkpoint;
  const agentState: AgentState = task.agent_state ??= {round: calls, recovery: []};
  let pinnedSdk = (task.context?.sdk ?? agentState.sdk ?? agentState.project_wiki?.sdk) as AgentState['sdk'];
  const recovery = (kind: AgentState['recovery'][number]['kind'], code?: string, target?: AgentTargetKey) =>
    appendAgentRecovery(agentState, kind, calls, code, target);
  const refreshWiki = async (work: any, round?: number) => {
    const wiki = await s.getProjectWiki(work, round);
    if (agentState.sdk_migration?.target.revision !== work.rev) delete agentState.sdk_migration;
    agentState.project_wiki = wiki;
    agentState.targets = wiki?.targets;
    agentState.wiki = wiki && {revision: wiki.revision, files: wiki.files.length,
      has_notes: wiki.documents.some((doc: {path: string}) => doc.path === 'project.md')};
    return wiki;
  };
  const touched = new Set<string>(task.changed_service_ids ?? []);
  const canonical = {
    requirements: task.requirements ?? [{id: 'request', text: task.message}],
    scope: {owner: auth.id, work_id: task.work_id},
    pending_effects: task.inherited_facts?.pending_effects ?? [],
    safety: {stop: 'hold down preserves USB', fixed: true},
  };

  let truncatedRetries = 0;
  let truncatedRev: number | undefined;
  let verifiedStarterRev: number | undefined;
  let verifiedChangesetRev: number | undefined;
  let malformedRetries = 0;
  let lastNoProgress = '';
  let noProgressCount = 0;
  let pasteGuardCount = 0;
  let lastFailSig = '';
  let sameSigCount = 0;
  let lastFailErr = '';
  let sameErrCount = 0;
  let lastStreamEmit = 0;
  let lastStreamSnapshot = '';
  let projectFailure = task.project_failure;
  const combineBudget = (a?: EinkSuggestionBudget, b?: EinkSuggestionBudget) => a && b ? {
    fullCount: Math.max(a.fullCount, b.fullCount),
    sparseFullCount: Math.max(a.sparseFullCount, b.sparseFullCount),
    ghostingRisk: a.ghostingRisk || b.ghostingRisk,
  } : a ?? b;
  let playtestEvidence: {revision: number; budget: EinkSuggestionBudget} | undefined;
  const rememberBudget = (revision: number, budget: EinkSuggestionBudget) => {
    if (playtestEvidence?.revision === revision) {
      playtestEvidence.budget = combineBudget(playtestEvidence.budget, budget) ?? budget;
    } else {
      playtestEvidence = {revision, budget};
    }
  };
  const fallbackSuggestions = (work: any, report: any) => deriveSmartSuggestions(
    combineBudget(playtestEvidence?.revision === work.rev ? playtestEvidence?.budget : undefined, report.js?.einkSummary),
    work.spec.js?.files?.['manifest.json'] ? work.spec.js.files['levels.json'] !== undefined : false);

  const live = () => {
    const t = s.get('task', task.id);
    if (!t || t.state === 'cancelled' || control.signal.aborted) throw Error('CANCELLED');
    return t;
  };

  const emitLive = (patch: {live_reply?: string; live_tool?: string; live_bytes?: number}) => {
    const nowMs = Date.now();
    task.live_reply = patch.live_reply ?? '';
    task.live_tool = patch.live_tool ?? '';
    task.live_bytes = patch.live_bytes ?? 0;
    const snapshot = JSON.stringify([task.live_reply, task.live_tool, task.live_bytes]);
    if (snapshot === lastStreamSnapshot) return;
    if (nowMs - lastStreamEmit < 120) return;
    lastStreamEmit = nowMs;
    lastStreamSnapshot = snapshot;
    s.notify('task', {...task, tokens, cached_tokens: cachedTokens, tools_used: tools, model_calls: calls});
  };

  const checkpoint = (state = 'running') => {
    live();
    const revision = s.work(auth.id, task.work_id, auth.works).rev;
    if (agentState.project_wiki?.revision !== revision) delete agentState.targets;
    agentState.checkpoint = {revision, at: Date.now()};
    agentState.round = calls;
    agentState.plan = task.plan;
    Object.assign(task, {
      state,
      tokens,
      cached_tokens: cachedTokens,
      tools_used: tools,
      model_calls: calls,
      service_ids: serviceIds,
      changed_service_ids: [...touched],
      context: {messages: sanitizeMessages(messages), summary, sdk: pinnedSdk},
      checkpoint: {
        canonical,
        work_rev: revision,
        service_ids: serviceIds,
        at: Date.now(),
      },
      updated_at: Date.now(),
      ...(state === 'completed' ? {completed_at: Date.now(), live_reply: '', live_tool: '', live_bytes: 0} : {}),
    });
    s.put('task', task);
  };

  try {
    task.state = 'running';
    task.started_at ??= Date.now();
    task.live_reply = '';
    task.live_tool = '';
    task.live_bytes = 0;
    delete task.error;
    if (task.is_resume) recovery('resumed');

    const pureQ = isPureQuestion(task.message);
    const publicApis = !pureQ && initial.spec.kind === 'js' ? suggestPublicApiHint(task.message) : undefined;
    const wantsRelay = /\b(?:relay|push.doc)\b|推送(?:文档|通道|数据)/i.test(task.message);
    const wantsReplay = /\b(?:playtest|regression)\b|锁定回归/i.test(task.message);
    const starterAdapter = wantsRelay && /\b(?:title|document|push.doc)\b|文档/.test(task.message)
      ? 'relay' : publicApis?.apis[0]?.id === 'github_repo' ? 'github_repo' : undefined;
    const flashcards = pickTemplate(task.message) === 'flashcards';
    const timer = /倒计时|计时器|专注|\btimer\b/i.test(task.message);
    const hints = {
      intent_hint: pureQ ? 'User appears to be asking about capabilities/usage rather than requesting code edits. Answer directly without calling tools.' : undefined,
      voice_component_enabled: task.voice_component && !pureQ
        ? '请围绕本应用独立设计专属界面（切勿套用待办列表样式），启用 js.voice={mode:"both",long_trigger:"double_click",tts:"stella",search:true} 并用内置无头组件 var V=voice({role,state,tools}) 定义本应用专属工具（保留上下/单击确认/挥手原交互）。'
        : undefined,
      available_public_apis_hint: publicApis,
      reference_template: !pureQ && initial.spec.kind === 'js' && !initial.spec.js?.files && String(initial.spec.js?.source ?? '').length < 1500
        ? JS_TEMPLATES[pickTemplate(task.message)] : undefined,
    };

    checkpoint();

    const toolPayload = s
      .toolDefs()
      .filter((v: any) => v.name !== 'create_work')
      .map((v: any) => ({type: 'function', function: {name: v.name, description: v.description, parameters: v.inputSchema}}))
      .concat([...projectTools, APP_LAYOUT_TOOL, ...(starterAdapter ? [ADAPTER_STARTER_TOOL] : [])]
        .map(tool => ({type: 'function', function: tool})));

    while (calls < AGENT_LIMITS.max_calls && tools < AGENT_LIMITS.max_tools) {
      live();
      const work = s.work(auth.id, task.work_id, auth.works);
      const roundSdk = agentProjectSdk(work.spec);
      if (pinnedSdk && JSON.stringify(pinnedSdk) !== JSON.stringify(roundSdk)) {
        messages = [];
        summary = undefined;
        recovery('resumed', 'SDK_CONTEXT_REBUILT');
        delete agentState.sdk_migration;
      }
      agentState.sdk = pinnedSdk = roundSdk;
      if (work.spec.kind !== promptKind) {
        promptKind = work.spec.kind;
        staticSystem = buildStaticSystemPrompt(promptKind);
      }
      const backends = userRuntime
        ? [{context_tokens: 131072, max_output_tokens: 16384}]
        : s.router.backends();
      const context = Math.min(AGENT_LIMITS.context_tokens, ...backends.map((b: any) => b.context_tokens));
      const output = Math.min(AGENT_LIMITS.max_output_tokens, ...backends.map((b: any) => b.max_output_tokens));
      const threshold = Math.min(Math.floor(context * 0.70), context - output - 2048);
      const wiki = await refreshWiki(work);
      live();
      const remaining = Math.min(AGENT_LIMITS.total_tokens, task.token_budget ?? AGENT_LIMITS.total_tokens) - tokens;
      const budget = Math.min(threshold, remaining - 1);
      const recoveringOutput = truncatedRev === work.rev;
      const verifiedStarter = verifiedStarterRev === work.rev;
      const starterFinish = 'This saved revision already passed Finish Gate and locked replay. If the request is satisfied, reply with a short confirmation now. Do not read code or run checks again unless a specific requested feature is missing.';
      const unfinishedPlan = task.plan?.some((step: any) => step.status !== 'done');
      const verifiedChangeset = verifiedChangesetRev === work.rev && !unfinishedPlan;
      const changesetFinish = 'The saved changeset passed Finish Gate, including locked regression cases. If the requested edit is done, reply now; final verification is automatic. Only use another tool for a specific unmet requirement.';
      const focused = recoveringOutput || malformedRetries >= 2;
      const planningStarter = !pureQ && !task.layout_spec && work.spec.js?.source === STARTER_JS && !work.spec.js?.files;
      const useAdapterStarter = planningStarter && starterAdapter;
      const splittingStarter = recoveringOutput && !planningStarter && work.spec.js?.source === STARTER_JS && !work.spec.js?.files;
      const adapterWork = !pureQ && work.spec.kind === 'js' && (publicApis || wantsRelay ||
        ['public', 'relay'].includes(work.spec.js?.conn_mode));
      const buildingAdapter = adapterWork && !planningStarter && !work.spec.js?.files && work.spec.js?.source === STARTER_JS;
      const adapterStage = buildingAdapter ? [
        publicApis && 'Call lookup_public_api once with the exact adapter id from the hint. The matched card is sufficient; no template or SDK read is needed.',
        wantsRelay && 'For relay GET use N4_RELAY guarded by typeof; read the requested field from JSON state. No public API lookup.',
        'Draw the loading frame before requesting. Use net.result(status); measure and shorten remote text before drawing.',
        wantsReplay && 'Save only the short runtime first: patch_fields changes {"js.conn_mode":"public or relay","js.files":{"ui.js":"<complete ES5>"}}. Do not include tests in that write.',
      ].filter(Boolean).join(' ') : adapterWork && wantsReplay && work.spec.js?.files?.['tests/playtest.json'] === undefined && work.spec.js?.files
        ? 'Add only tests/playtest.json with apply_changeset action:add and new containing {"cases":[{"id":"network","regression":true,"steps":[...]}]}. Start with a net_mock for the pending on_start request; after changing fixtures, trigger another request (e.g. tick) before asserting its response. Use the same request key; status -100 is stale. Do not rewrite ui.js unless replay identifies a defect.'
        : undefined;
      const focusTools = work.spec.js?.files ? ['read_file', 'apply_changeset', 'check_work']
         : ['get_work', 'check_work', work.spec.kind === 'js' ? 'edit_source' : 'patch_fields',
            ...(buildingAdapter && publicApis ? ['lookup_public_api'] : []),
            ...(buildingAdapter && wantsReplay ? ['patch_fields'] : []),
            ...(useAdapterStarter ? [ADAPTER_STARTER_TOOL.name] : []),
            ...(!task.layout_spec && work.spec.js?.source === STARTER_JS ? [APP_LAYOUT_TOOL.name] : [])];
      if (unfinishedPlan) focusTools.push('plan_step');
      const offered = focused ? toolPayload.filter((tool: any) => focusTools.includes(tool.function.name)) : toolPayload;
      const correctionHint = recoveringOutput && verifiedStarter
        ? starterFinish + ' The truncated response did not change the saved revision.'
        : splittingStarter && buildingAdapter && wantsReplay
        ? 'The truncated write was discarded. Save only a short ES5 ui.js with patch_fields; add the regression file in a separate turn. Do not read or copy a full template.'
        : splittingStarter
        ? 'The truncated write was discarded. Use one edit_source with one short replacement of the starter on_start function. Write complete ES5 functions, only the essential UI. On the next turn, replace the empty on_key and add handlers in separate short edits. Do not paste a full template or SDK. Verify only after the handlers are in place.'
        : focused ? 'Use one tool per response. Make short exact replacements instead of rewriting files. Keep dependent virtual-file edits in one changeset.'
          : undefined;
      const round = buildAgentRound({system: staticSystem, work, wiki, transcript: messages, summary,
        requirements: canonical.requirements, originalRequest,
        hints: {...hints, reference_template: calls || planningStarter || adapterWork ? undefined : hints.reference_template,
          adapter_stage: adapterStage},
        layoutSpec: task.layout_spec,
        generationStage: useAdapterStarter
          ? `Call start_adapter with adapter="${useAdapterStarter}" first. It saves a compact editable runtime, two-screen navigation and locked offline network replay; no template or capability reads are needed. Then customize only what the user still needs.`
          : verifiedStarter ? starterFinish
          : verifiedChangeset ? changesetFinish
          : planningStarter ? 'Only submit layout_spec. Use the one-board example for each screen and omit separate title, icon and footer boxes.' +
            (flashcards ? ' Use distinct front and answer screens: ok flips front → answer and back to front; up/down select previous/next from either side and show that card’s front. Declare each action on both screens. Wrap at deck ends so every action visibly changes the frame.' : ' Declare only keys that change the initial frame.')
            + (timer ? ' For a start/pause-only timer declare only ok; reset at the starting value is a no-op.' : '')
          : work.spec.js?.source === STARTER_JS && !work.spec.js?.files && output <= 4096
            ? 'Write the smallest complete app first. For icons copy and call the matching recipe: play/pause for timers, next/flip for cards, plus for scoring. Define any helper you call. Keep each write short; never copy the whole template or SDK.'
            : undefined,
        plan: task.plan, services: serviceIds, budget, tools: offered, restart, correctionHint});
      if (restart) {
        task.started_from_project_checkpoint = true;
        restart = false;
      }
      messages = round.transcript;
      summary = round.memory;
      if (round.compacted) {
        task.compactions = (task.compactions ?? 0) + 1;
        recovery('context_compacted');
      }
      agentState.context = {used_tokens: round.used, budget_tokens: Math.max(0, budget),
        compactions: task.compactions ?? 0, pinned: !!wiki, deduped_tokens: round.deduped || undefined};
      if (round.used > budget) throw Object.assign(Error(budget < threshold ? 'TOKEN_BUDGET' : 'CONTEXT_REQUIRES_SLICES'), {pauseInsteadOfFail: true});
      calls++;
      task.live_reply = '';
      task.live_tool = '';
      task.live_bytes = 0;
      checkpoint();

      let data: any;
      let route: any;
      try {
        const res = await s.router.complete(
          auth.id + ':' + task.work_id,
          {
            messages: round.messages,
            tools: offered,
            max_tokens: Math.min(output, remaining - round.used),
            temperature: 0.2,
          },
          control.signal,
          Math.min(AGENT_LIMITS.request_ms, Math.max(1000, AGENT_LIMITS.wall_ms - (Date.now() - task.started_at))),
          (delta: StreamDelta) => emitLive({live_reply: delta.content, live_tool: delta.toolName, live_bytes: delta.toolArgBytes}),
          userRuntime
        );
        data = res.data;
        route = res.route;
      } catch (e: any) {
        if (e?.code === 'MODEL_TRUNCATED') {
          tokens += e.known_tokens ?? 0;
          cachedTokens += e.cached_tokens ?? 0;
          unknownUsage ||= e.usage_unknown ?? false;
          task.http_requests = (task.http_requests ?? 0) + (e.request_attempts ?? 0);
          if (truncatedRetries++ >= 2) throw e;
          truncatedRev = work.rev;
          recovery('model_retry', 'MODEL_TRUNCATED');
          messages.push({
            role: 'user',
            content: JSON.stringify({
              source: 'output-truncated-guard',
              error: 'Previous response hit max_tokens and was truncated before finishing.',
              next_action: verifiedStarter ? starterFinish : unfinishedPlan && work.rev !== initial.rev
                ? 'If the saved edit is complete, use plan_step to verify it at the current revision; do not rewrite it just to retry.'
                : work.spec.js?.files ? 'Use apply_changeset with short exact replacements, including any dependent edits.'
                : 'Use edit_source for one small complete function at a time. Never resend the full source.',
            }),
          });
          task.steps.push({tool: 'output_truncated', result: {ok: false, error: '输出超长截断，正在改用增量修改重试'}, at: Date.now()});
          checkpoint();
          continue;
        }
        throw e;
      }

      tokens += route.known_tokens;
      cachedTokens += route.cached_tokens ?? 0;
      unknownUsage ||= route.usage_unknown;
      task.http_requests = (task.http_requests ?? 0) + route.request_attempts;
      live();
      task.routes = [...(task.routes ?? []).slice(-31), route];
      if (route.switches?.length || route.request_attempts > 1) recovery('model_retry', 'PROVIDER_RETRY');
      task.live_reply = '';
      task.live_tool = '';
      task.live_bytes = 0;
      if (JSON.stringify(roundSdk) !== JSON.stringify(agentProjectSdk(s.work(auth.id, task.work_id, auth.works).spec))) {
        continue;
      }
      let msg: ReturnType<typeof normalizeModelMessage>;
      try {
        msg = normalizeModelMessage(data?.choices?.[0]?.message, offered, focused ? 1 : AGENT_LIMITS.tools_per_reply);
      } catch (error: any) {
        recovery('model_retry', 'MALFORMED_RESPONSE');
        if (++malformedRetries >= 3) {
          throw Object.assign(Error('Model repeatedly returned an invalid response'), {code: 'MALFORMED_RESPONSE', pauseInsteadOfFail: true});
        }
        messages.push({role: 'user', content: 'No calls from your last response ran. ' + error.message + ' Correct the response and try again.'});
        checkpoint();
        continue;
      }
      malformedRetries = 0;
      truncatedRetries = 0;

      if (!msg.tool_calls?.length) {
        messages.push(msg);
        let checkingJsEdit = false;
        try {
          const actual = s.work(auth.id, task.work_id, auth.works);
          const editedInThisTask = actual.rev !== initial.rev;
          const contentStr = String(msg.content ?? '');
          const pastesSource = /```(?:js|javascript)\s*\n[\s\S]{360,}?```/i.test(contentStr) || (contentStr.length >= 240 && /function\s+on_start\s*\(/.test(contentStr));
          if (!editedInThisTask && pastesSource) {
            pasteGuardCount = (pasteGuardCount ?? 0) + 1;
            if (pasteGuardCount >= 3) {
              throw Object.assign(Error('LOOP_GUARD_PAUSED: Model repeatedly pasted source instead of calling edit tools'), {code: 'LOOP_GUARD_PAUSED', pauseInsteadOfFail: true});
            }
            throw Error('Do not print source code in chat; apply the change with edit_source or patch_fields and verify with check_work.');
          }
          // Auto-provision Cloud Relay channel if the Agent switched the work to conn_mode='relay' or used RELAY outside the KIT header
          const bodySrc = String(actual.spec?.js?.source ?? '').replace(/^.*typeof\s+N4_RELAY.*$/gm, '');
          const usesRelay =
            actual.spec?.js?.conn_mode === 'relay' ||
            /\/\/\s*RELAY_JSON\s*:/.test(bodySrc) ||
            (/\bRELAY\b/.test(bodySrc) && /\bnet\.request\b/.test(bodySrc));
          if (!auth.works && !actual.spec.unified_project && actual.spec?.kind === 'js' && usesRelay && !actual.spec.js.relay_url && task.origin) {
            await s.relay.ensure(auth.id, actual.id, task.origin, false);
          }
          // Auto-enable default non-intrusive Voice+Agent hardware spec if source invokes voice({...}) or agent.config({...})
          const strippedVoiceShim = bodySrc.replace(/function\s+voice\s*\([\s\S]*?return\s+V;\s*\}/g, '');
          const usesVoiceComp = /\b(?:voice|agent\.config)\s*\(\s*\{/.test(strippedVoiceShim);
          if (!auth.works && !actual.spec.unified_project && actual.spec?.kind === 'js' && usesVoiceComp && (!actual.spec.js.voice || actual.spec.js.voice.mode === 'off')) {
            const nextSpec = structuredClone(actual.spec);
            nextSpec.js.voice = {mode: 'both', long_trigger: 'double_click', tts: 'stella', search: true, thinking: false};
            s.save(auth.id, nextSpec, actual.id, actual.rev);
          }
          if (task.plan?.some((step: any) => step.status !== 'done')) throw Error('Verify every step in the project plan before finishing');
          const latest = s.work(auth.id, task.work_id, auth.works);
          const changedNow = latest.rev !== initial.rev || resumesApprovedRepair;
          // For pure Q&A (no edit made and no code block), don't fail the conversation if the user's pre-existing manual draft had an error
          let checked: any = null;
          if (editedInThisTask || changedNow || task.plan?.length) {
            checkingJsEdit = latest.spec.kind === 'js';
            checked = await s.checkWork(auth.id, latest.id, latest.rev, auth.works, undefined, task.layout_spec);
            if (checked?.js && checked.js.finish_gate_passed === false) {
              throw finishError('Finish Gate layout check failed: ' + (checked.js.layout_errors ?? []).slice(0, 4).join(' | '), ...(checked.js.fix_hints ?? []));
            }
            checkingJsEdit = false;
          } else {
            checked = await s.checkWork(auth.id, latest.id, latest.rev, auth.works, undefined, task.layout_spec).catch(() => null);
          }
          if (task.plan?.length) {
            if (!checked?.ok) throw Error('Finish Gate failed for the project plan');
            task.plan = await verifyPlanAtRevision(s, task.plan, latest, checked, live, rememberBudget);
            live();
          }
          for (const serviceId of touched) {
            const service = s.hosted.get(auth.id, serviceId);
            const fingerprint = await s.hosted.fingerprint(service);
            const prior = s
              .owned('service_review', auth.id)
              .find((x: any) => x.service_id === serviceId && x.rev === service.rev && x.fingerprint === fingerprint && x.state === 'passed');
            const review = prior ?? (await s.hosted.check(auth.id, serviceId, service.rev, control.signal));
            live();
            task.steps.push({tool: 'platform_final_service_check', result: toolReceipt(review), at: Date.now()});
          }
          const cleanReply = redactReply(msg.content);
          const fallbackReply = changedNow && checked?.ok === true ? '已保存并通过本地核验，未验证真机。' : changedNow ? '已保存更新。' : '';
          if (!cleanReply && !fallbackReply) {
            throw Error('Empty reply; answer the user directly or apply the requested edit.');
          }
          if (changedNow && latest.spec.js?.files && checked?.ok === true) {
            task.steps.push({tool: 'platform_final_check', result: toolReceipt(checked), at: Date.now()});
            const green = await s.recordProjectGate(auth.id, latest.id, latest.rev, auth.works, 'green',
              task.message, finishGateSummary(checked), task.next_suggestions ?? fallbackSuggestions(latest, checked));
            task.last_green_rev = green.rev;
          }
          await refreshWiki(s.work(auth.id, task.work_id, auth.works));
          live();
          task.state = 'completed';
          task.actual_rev = latest.rev;
          task.changed = changedNow;
          task.reply = cleanReply || fallbackReply;
          task.check = checked;
          task.usage_unknown = unknownUsage;
          delete agentState.repair;
          if (changedNow && checked?.ok === true) agentState.follow_up = newFollowUp(latest);
          checkpoint('completed');
          if (agentState.follow_up) s.queueAlarm();
          return;
        } catch (e: any) {
          if (e?.pauseInsteadOfFail || e?.message === 'CANCELLED') throw e;
          live();
          if (checkingJsEdit || task.plan || initial.spec.js?.files || s.work(auth.id, task.work_id, auth.works).spec.js?.files) {
            projectFailure = task.project_failure = trackProjectError(projectFailure, e.message);
          }
          messages.push({
            role: 'user',
            content: JSON.stringify({
              source: 'deterministic-final-check',
              error: e.message,
              ...(e.fix_hints?.length ? {fix_hints: e.fix_hints} : {}),
              next_action: projectFailure?.next_action ?? 'Repair the concrete error with edit_file, edit_source or patch_fields and check_work; do not claim completion.',
            }),
          });
          task.steps.push({tool: 'platform_final_check', result: {ok: false, error: e.message}, at: Date.now()});
          checkpoint();
          if (projectFailure?.count >= 3) throw Object.assign(Error('LOOP_GUARD_PAUSED: ' + e.message), {code: 'LOOP_GUARD_PAUSED', pauseInsteadOfFail: true});
          continue;
        }
      }

      // Transactional tool batch execution: ensure every tool_call_id gets a matching tool reply even if cancelled mid-batch!
      messages.push(msg);
      const pendingToolIds = new Set<string>(msg.tool_calls.map(c => c.id));
      const repeatedRead = msg.tool_calls.every(call =>
        ['get_work', 'read_file', 'get_template', 'get_ui_kit', 'lookup_public_api', 'discover_capabilities', 'check_work', 'run_playtest', 'get_service'].includes(call.function.name));
      const readSignature = repeatedRead ? JSON.stringify([work.rev, msg.tool_calls.map(call => call.function)]) : '';
      noProgressCount = readSignature && readSignature === lastNoProgress ? noProgressCount + 1 : 1;
      lastNoProgress = readSignature;
      const layoutBeforeBatch = task.layout_spec;
      let inReply = 0;
      try {
        for (const call of msg.tool_calls) {
          live();
          let result: any;
          let callSig = call.function.name;
          try {
            if (++inReply > AGENT_LIMITS.tools_per_reply || tools >= AGENT_LIMITS.max_tools) throw Error('TOOL_BUDGET');
            tools++;
            const args = JSON.parse(call.function.arguments);
            callSig = call.function.name + ':' + JSON.stringify(args);
            if (args.work_id && args.work_id !== task.work_id) throw Error('TASK_SCOPE');
            const liveSdk = agentProjectSdk(s.work(auth.id, task.work_id, auth.works).spec);
            if (roundSdk && JSON.stringify(roundSdk) !== JSON.stringify(liveSdk)) {
              throw Object.assign(Error('SDK target changed during this round; rebuild context and retry.'), {code: 'SDK_CONTEXT_STALE'});
            }
            if (args.service_id && !serviceIds.includes(args.service_id)) {
              throw Error('To create a new service OMIT service_id and base_rev; the server generates the ID. Updates require a returned service_id.');
            }
            if (call.function.name === ADAPTER_STARTER_TOOL.name) {
              const current = s.work(auth.id, task.work_id, auth.works);
              if (pureQ || current.spec.unified_project || current.spec.js?.source !== STARTER_JS || current.spec.js?.files) {
                throw Error('Adapter starter only applies to an untouched JS starter');
              }
              const {layout, title, files, conn_mode} = adapterStarter(args.adapter, args.repository);
              const spec = {...current.spec, title, js: {...current.spec.js, conn_mode, files}};
              const report = await s.checkWorkCandidate(current, spec, undefined, layout);
              if (!report.ok) throw finishError('Adapter starter failed: ' + report.js?.layout_errors?.join(' | '), ...(report.js?.fix_hints ?? []));
              live();
              const updated = s.save(auth.id, spec, current.id, current.rev, auth.works);
              task.layout_spec = layout;
              verifiedStarterRev = updated.rev;
              result = {ok: true, rev: updated.rev, finish_gate_passed: true, verified_actions: report.js?.verified_actions,
                regression_cases: report.js?.regression_cases,
                next_action: starterFinish};
            } else if (call.function.name === APP_LAYOUT_TOOL.name) {
              task.layout_spec = validateAppLayout(args);
              result = {ok: true, layout_spec: task.layout_spec, next_action: 'Write minimal ES5 now. Copy just the matching pictogram helper; no duplicate key legend. Each declared key must change its initial frame immediately. Return the actual screen ID in on_playtest_state. Check once; hints do not block finishing.'};
            } else if (call.function.name === 'preview_sdk_migration') {
              const current = s.work(auth.id, task.work_id, auth.works);
              if (args.work_id !== current.id || args.base_rev !== current.rev) throw Error('Revision conflict (current_rev=' + current.rev + ')');
              const proposal = await previewAgentSdkMigration(current, args.to_abi, s.inspectSdkMigration);
              live();
              if (s.work(auth.id, task.work_id, auth.works).rev !== current.rev) throw Error('SDK migration target changed; preview again at the new revision');
              agentState.sdk_migration = proposal;
              result = {ok: true, sdk_migration: proposal};
            } else if (projectTools.some(tool => tool.name === call.function.name)) {
              if (initial.spec.kind !== 'js') throw Error('Project tools require a JS work');
              if (call.function.name === 'apply_changeset' || call.function.name === 'rollback_changeset') {
                const current = s.work(auth.id, task.work_id, auth.works);
                if (args.work_id !== current.id || current.rev !== args.base_rev) throw Error('Revision conflict (current_rev=' + current.rev + ')');
                if (!current.spec.js?.files) throw Error('Work has no virtual files');
                const spec = structuredClone(current.spec);
                const rollback = call.function.name === 'rollback_changeset';
                if (current.spec.unified_project) validateAgentSdkWrite(current.spec, spec);
                if (rollback) {
                  const applied = task.applied_changeset;
                  if (!applied || applied.revision !== current.rev) throw Error('No rollback available at the current revision');
                  const before = s.get('revision', current.id + ':' + applied.base_rev);
                  if (!before?.spec.js?.files) throw Error('Checkpoint no longer available');
                  spec.js.files = before.spec.js.files;
                  agentState.changeset = {...applied, base_rev: current.rev, status: 'checking', revision: undefined,
                    files: applied.files.map((item: any) => ({...item, action: item.action === 'add' ? 'remove' : item.action === 'remove' ? 'add' : 'edit'}))};
                } else {
                  agentState.changeset = {base_rev: current.rev, status: 'checking', files: []};
                  let candidate;
                  try {
                    candidate = prepareChangeset(spec.js.files, args.changes, current.rev);
                  } catch (error) {
                    if (!(error instanceof ProjectContractError)) throw error;
                    const {proposal, recipe} = await previewProjectRepair(s, task, current, args.changes, error);
                    live();
                    if (s.work(auth.id, task.work_id, auth.works).rev === current.rev) {
                      if (recipe) s.repairs.keepRecipe(task, proposal, recipe);
                      agentState.repair = proposal;
                    }
                    throw error;
                  }
                  spec.js.files = candidate.files;
                  agentState.changeset = candidate.manifest;
                }
                validateAgentSdkWrite(current.spec, spec);
                checkpoint();
                if (rollback) {
                  const locked = s.lockedPlaytest(current);
                  if (parsePlaytestSuite(locked).some(test => test.regression)) {
                    lockedRegressionCases(spec.js.files['tests/playtest.json'], locked);
                  }
                } else {
                  const report = await s.checkWorkCandidate(current, spec, undefined, task.layout_spec);
                  if (!report.ok) throw finishError('Finish Gate failed: ' + (report.js?.layout_errors ?? []).slice(0, 4).join(' | '), ...(report.js?.fix_hints ?? []));
                }
                live();
                const manifest: NonNullable<AgentState['changeset']> = {...agentState.changeset!,
                  status: rollback ? 'rolled_back' : 'applied', revision: current.rev + 1};
                const updated = s.save(auth.id, spec, current.id, current.rev, auth.works, {task_id: task.id, manifest});
                agentState.changeset = manifest;
                delete agentState.repair;
                if (rollback) {
                  delete task.applied_changeset;
                  recovery('changeset_rolled_back', undefined, agentTargetKey(updated, 'note4-nd4a'));
                } else {
                  task.applied_changeset = manifest;
                  verifiedChangesetRev = updated.rev;
                }
                result = {ok: true, rev: updated.rev, changeset: manifest,
                  ...(rollback ? {} : {finish_gate_passed: true, ...(!unfinishedPlan ? {next_action: changesetFinish} : {})})};
              } else if (call.function.name === 'plan') {
                if (task.plan?.length) throw Error('This round already has a plan');
                task.plan = createPlan(args.steps, !!work.spec.unified_project);
                result = {ok: true, plan: task.plan};
              } else if (call.function.name === 'next_suggestions') {
                task.next_suggestions = validateSuggestions(args.items);
                result = {ok: true, next_suggestions: task.next_suggestions};
              } else {
                const current = s.work(auth.id, task.work_id, auth.works);
                if (current.rev !== args.base_rev) throw Error('Revision conflict (current_rev=' + current.rev + ')');
                if (!task.plan?.length || !['start', 'verify'].includes(args.action)) throw Error('Expected a plan and a start or verify action');
                let plan = advancePlan(task.plan, args.id, args.action, true);
                if (args.action === 'verify') {
                  const suggestions = args.next_suggestions === undefined ? task.next_suggestions : validateSuggestions(args.next_suggestions);
                  const step = plan.find(step => step.id === args.id)!;
                  const report = await s.checkWork(auth.id, current.id, current.rev, auth.works, undefined, task.layout_spec);
                  if (!report.ok) throw Error('Finish Gate failed: ' + (report.js?.layout_errors ?? []).slice(0, 4).join(' | '));
                  plan = await verifyPlanAtRevision(s, plan, current, report, live, rememberBudget);
                  live();
                  const named = current.spec.unified_project ? 'Target verify_case passed: ' + step.verify_case + '; '
                    : current.spec.js?.files ? 'Playtest verify_case passed: ' + step.verify_case + '; ' : '';
                  const green = await s.recordProjectGate(auth.id, current.id, current.rev, auth.works, 'green',
                    step.title, named + finishGateSummary(report), suggestions ?? (current.spec.js?.files ? fallbackSuggestions(current, report) : undefined));
                  task.last_green_rev = green.rev;
                  delete task.project_failure;
                  projectFailure = undefined;
                }
                task.plan = plan;
                result = {ok: true, plan, last_green_rev: task.last_green_rev};
              }
            } else {
              if ((!layoutBeforeBatch || layoutBeforeBatch !== task.layout_spec) &&
                  writesNewJs(call.function.name, args, s.work(auth.id, task.work_id, auth.works))) {
                throw Error('Submit a valid layout_spec before writing a new JS app. Wait for the accepted spec, then resend this edit.');
              }
              result = await s.callTool(call.function.name, args, {...auth, task_work_id: task.work_id, origin: task.origin, app_layout: task.layout_spec}, control.signal);
              if (call.function.name === 'run_playtest' && args.work_id === task.work_id && result.ok && result.einkSummary) {
                rememberBudget(result.revision, result.einkSummary);
              }
              if (call.function.name === 'check_work') {
                if (result.ok === false && (task.plan || s.work(auth.id, task.work_id, auth.works).spec.js?.files)) {
                  throw finishError('Finish Gate failed: ' + (result.js?.layout_errors ?? []).slice(0, 4).join(' | '), ...(result.js?.fix_hints ?? []));
                }
                delete task.project_failure;
                projectFailure = undefined;
              }
            }
            live();
            if (result?.ok === false) {
              recovery('tool_failed', 'TOOL_RESULT_FAILED');
            }
            const changed = s.work(auth.id, task.work_id, auth.works);
            await refreshWiki(changed, changed.rev === work.rev ? undefined : calls);
            live();
            if (['draft_service', 'update_service'].includes(call.function.name)) {
              touched.add(result.id);
              if (!serviceIds.includes(result.id)) serviceIds.push(result.id);
            }
            // Reset loop counters on any successful tool call
            lastFailSig = '';
            sameSigCount = 0;
            lastFailErr = '';
            sameErrCount = 0;
          } catch (e: any) {
            if (e?.message === 'CANCELLED') throw e;
            if (['apply_changeset', 'rollback_changeset'].includes(call.function.name) && agentState.changeset?.status === 'checking') {
              agentState.changeset.status = 'rejected';
              recovery('changeset_rejected', undefined, agentTargetKey({id: task.work_id, rev: agentState.changeset.base_rev}, 'note4-nd4a'));
            }
            const errStr = String(e?.message ?? 'Validation error');
            recovery('tool_failed', errStr === 'TOOL_BUDGET' ? 'TOOL_BUDGET' : 'TOOL_VALIDATION');
            if (errStr === 'TOOL_BUDGET') {
              result = {
                ok: false,
                code: 'TOOL_BUDGET',
                error: `At most ${AGENT_LIMITS.tools_per_reply} tool calls per reply (max ${AGENT_LIMITS.max_tools} per task); resend any remaining calls in the next turn.`,
              };
            } else {
              sameSigCount = callSig === lastFailSig ? sameSigCount + 1 : 1;
              lastFailSig = callSig;
              sameErrCount = errStr === lastFailErr ? sameErrCount + 1 : 1;
              lastFailErr = errStr;
              const latest = s.work(auth.id, task.work_id, auth.works);
              if (task.plan || latest.spec.js?.files) projectFailure = task.project_failure = trackProjectError(projectFailure, errStr);
              const latestRev = latest.rev;
              result = {
                ok: false,
                error: errStr,
                code: e?.code ?? 'VALIDATION',
                ...(e?.fix_hints?.length ? {fix_hints: e.fix_hints} : {}),
                ...(e instanceof ProjectContractError ? {diagnostics: e.diagnostics} : {}),
                ...(latestRev !== undefined ? {current_rev: latestRev} : {}),
                next_action:
                  projectFailure?.next_action ?? (sameSigCount >= 2
                    ? 'You repeated the exact same failing call. Change your approach, inspect get_work if needed, or simplify the layout.'
                    : 'Fix the specific error using the current_rev and capability contract.'),
              };
            }
          }
          const safe = boundToolResult(result);
          messages.push({role: 'tool', tool_call_id: call.id, content: JSON.stringify(safe)});
          pendingToolIds.delete(call.id);
          task.steps.push({tool: call.function.name, result: toolReceipt(safe), at: Date.now()});
          checkpoint();
          if (agentState.repair?.status === 'pending') {
            throw Object.assign(Error('Cross-file repair verified; awaiting explicit approval'), {code: 'REPAIR_APPROVAL_REQUIRED', pauseInsteadOfFail: true});
          }
        }
      } finally {
        // Fill any unexecuted tool_call_ids so persisted work_context NEVER contains dangling tool_calls!
        for (const missingId of pendingToolIds) {
          messages.push({
            role: 'tool',
            tool_call_id: missingId,
            content: JSON.stringify({ok: false, code: 'INTERRUPTED', error: 'Cancelled or interrupted before execution.'}),
          });
        }
      }

      // Smarter, gentle loop guard: pause cleanly instead of crashing on 2nd retry
      if (noProgressCount === 2 && repeatedRead) {
        messages.push({role: 'user', content: 'The last read/check repeated without new evidence. Use the result already in context and make the requested edit now, or answer if no more work is needed.'});
      }
      if (sameSigCount >= 3 || sameErrCount >= 4 || projectFailure?.count >= 3 || (repeatedRead && noProgressCount >= 4)) {
        throw Object.assign(Error('LOOP_GUARD_PAUSED: ' + (lastFailErr || 'Repeated identical reads without progress')),
          {code: 'LOOP_GUARD_PAUSED', pauseInsteadOfFail: true});
      }
    }
    throw Object.assign(Error('TASK_BUDGET_REACHED'), {code: 'TASK_BUDGET_REACHED', pauseInsteadOfFail: true});
  } catch (e: any) {
    tokens += e.known_tokens ?? 0;
    cachedTokens += e.cached_tokens ?? 0;
    unknownUsage ||= e.usage_unknown ?? false;
    task.http_requests = (task.http_requests ?? 0) + (e.request_attempts ?? 0);
    const current = s.get('task', task.id);
    if (current?.state !== 'cancelled') {
      if (e.code === 'LOOP_GUARD_PAUSED' || e.code === 'TASK_BUDGET_REACHED') recovery('stalled', e.code);
      if (e.code === 'MODELS_UNAVAILABLE') recovery('model_retry', 'MODELS_UNAVAILABLE');
      const shouldPause = control.signal.aborted || e.code === 'MODELS_UNAVAILABLE' || e.pauseInsteadOfFail === true;
      task.state = shouldPause ? 'paused' : 'failed';
      task.error = e.message;
      task.tokens = tokens;
      task.cached_tokens = cachedTokens;
      task.tools_used = tools;
      task.model_calls = calls;
      task.live_reply = '';
      task.live_tool = '';
      task.live_bytes = 0;
      task.context = {messages: sanitizeMessages(messages), summary};
      agentState.plan = task.plan;
      agentState.round = calls;
      agentState.checkpoint = {revision: s.work(auth.id, task.work_id, auth.works).rev, at: Date.now()};
      task.checkpoint = {
        canonical,
        work_rev: s.work(auth.id, task.work_id, auth.works).rev,
        service_ids: serviceIds,
        at: Date.now(),
      };
      task.service_ids = serviceIds;
      task.usage_unknown = unknownUsage;
      task.completed_at = Date.now();
      const draft = s.work(auth.id, task.work_id, auth.works);
      if (agentState.project_wiki?.revision !== draft.rev) delete agentState.targets;
      if (draft.rev !== task.base_rev && draft.spec.js?.files && draft.last_green_rev !== draft.rev) {
        try {
          await s.recordProjectGate(auth.id, draft.id, draft.rev, auth.works, 'draft', task.message, e.message);
          task.last_green_rev = draft.last_green_rev;
        } catch {}
      }
      s.put('task', task);
    }
  } finally {
    clearTimeout(timer);
    s.controllers.delete(task.id);
    const saved = s.get('task', task.id);
    const cleanMessages = sanitizeMessages(saved?.context?.messages ?? messages);
    if (saved?.state === 'cancelled') {
      saved.tokens = tokens;
      saved.cached_tokens = cachedTokens;
      saved.usage_unknown = unknownUsage;
      saved.http_requests = task.http_requests ?? 0;
      saved.live_reply = '';
      saved.live_tool = '';
      saved.live_bytes = 0;
      saved.completed_at = Date.now();
      s.put('task', saved);
    }
    if (saved?.checkpoint) {
      let latestRev: number | undefined;
      let virtual = false;
      try {
        const work = s.work(auth.id, task.work_id, auth.works);
        latestRev = work.rev;
        virtual = !!work.spec.js?.files;
      } catch {}
      const prior = s.get('work_context', task.work_id);
      const acceptedLayout = saved.state === 'completed' && saved.changed && saved.check?.ok ? saved.layout_spec : undefined;
      s.put('work_context', {
        id: task.work_id,
        owner: auth.id,
        requirements: task.requirements,
        canonical: saved.checkpoint.canonical,
        messages: cleanMessages,
        summary: saved.context?.summary ?? summary,
        sdk: saved.context?.sdk,
        original_request: prior?.original_request ?? (virtual && saved.changed ? originalRequest ?? task.message : undefined),
        ...(virtual ? {project_receipts: projectReceipts(task.steps).history} : {}),
        ...(acceptedLayout ? {layout_spec: acceptedLayout, layout_rev: saved.check.revision}
          : prior?.layout_spec ? {layout_spec: prior.layout_spec, layout_rev: prior.layout_rev} : {}),
        last_model_rev: latestRev ?? saved.checkpoint.work_rev,
        last_task_id: task.id,
        updated_at: Date.now(),
      });
    }
    if (task.reservation_id) {
      const charge = s.get('charge', task.reservation_id);
      if (charge?.state === 'reserved') {
        // 0.2x credit discount for KV-cached prompt tokens
        const billableTokens = Math.max(0, tokens - cachedTokens) + Math.round(cachedTokens * 0.2);
        s.budget.settle(task.reservation_id, Math.min(charge.credits, Math.ceil(billableTokens / 1000)));
      }
    }
  }
}
