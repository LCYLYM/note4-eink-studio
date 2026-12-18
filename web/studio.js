// NOTE4 Studio v2.3: Minimalist Paper-Style E-Ink Co-Pilot, Streaming Harness & AI Push-Doc Relay.
import {Note4Vm} from './vm.js?v=27';
import {Note4USB} from './usb.js?v=24';
import {showFlasher, flashApp, pickPort} from './flasher.js?v=23';
import {CLIPBOARD_IMPORT, typedShareReference, watchShareClipboard} from './share-reference.js?v=2';
import {adapterSdkStatus, sdkPreamble} from './sdk-compat.js';
import {lineageHtml} from './lineage.js?v=2';
import {createApiAdapter} from './api-adapter.js';
import {createDevicePublisher} from './device-publish.js?v=2';
import {createStudioEcosystem} from './studio-ecosystem.js?v=2';
import {createStudioTargets} from './studio-targets.js?v=1';
import {createTargetPackageImporter} from './studio-target-import.js?v=1';
import {verifyPublishArtifact} from './device-transfer.js';
import {openVoiceCredDialog, runSimulatorVoiceTurn, setSimLed, readLocalVoiceCred, clearLocalVoiceCred, verifyLocalVoiceCred, createSimHardwareVoice, interruptSimulatorVoice, voiceCredHeaders, syncVoiceCredOverUsb} from './voice-ui.js?v=43';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const kb = n => (n / 1024 < 10 ? (n / 1024).toFixed(1) : Math.round(n / 1024)).toString();
const tokFmt = n => (!n || n <= 0 ? '' : n < 1000 ? `${n} tok` : `${(n / 1000).toFixed(1)}K`);
const renderReplyHtml = text => esc(text ?? '').replace(/`([^`\n]{1,80})`/g, '<code>$1</code>').replace(/\n/g, '<br>');
function friendlyTaskError(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '制作未完成，请点「继续修复」重试';
  if (/LOOP_GUARD_PAUSED|REPEATED_TOOL_FAILURE/.test(s)) return 'AI 遇到反复报错已自动暂停，可点「继续修复」或补充一句调整方向';
  if (/TASK_BUDGET_REACHED/.test(s)) return '本轮修改步骤较多已自动暂停，草稿已保存，点「继续修复」可接着完成';
  if (/TOKEN_BUDGET/.test(s)) return '本轮额度上限已到，草稿已保留，可点「新开对话」继续轻量修改';
  if (/CONTEXT_REQUIRES_SLICES/.test(s)) return '对话内容偏长，建议点「新开对话」清空旧上下文后再继续（代码会完整保留）';
  if (/MODEL_TRUNCATED/.test(s)) return '模型单次输出过长被截断，点「继续修复」会改为小步增量修改';
  if (/Service restarted/.test(s)) return '服务刚刚重启更新，草稿已保留，点「继续修复」即可接着做';
  if (/AI_CRED_REVOKED/.test(s)) return '你的 DeepSeek 登录态已在官网退出或失效，已自动清理本地登录态，请点击右上角重新登录';
  return s;
}
const bytes = s => new TextEncoder().encode(String(s ?? '')).length;
const ACTIVE = ['queued', 'running'];
const PHASES = ['理解需求', '编写代码', '真机核验'];
const STEPS = {
  get_work: ['理解需求', '读取当前应用'],
  get_template: ['理解需求', '参考已有模板'],
  lookup_public_api: ['理解需求', '检索内置免费公开接口'],
  discover_capabilities: ['理解需求', '核对屏幕边界'],
  edit_source: ['编写代码', '精准微调代码'],
  patch_fields: ['编写代码', '更新应用代码'],
  patch_work: ['编写代码', '写入应用代码'],
  output_truncated: ['编写代码', '改为增量微调重试'],
  check_work: ['真机核验', '在设备同款引擎试跑核验'],
  build_work: ['真机核验', '编译设备安装包'],
  draft_service: ['编写代码', '起草后台服务'],
  update_service: ['编写代码', '更新后台服务'],
  check_service: ['真机核验', '验证后台服务'],
};

const HERO_PICKS = [
  {id: 'voice_board', label: '语音待办管家'},
  {id: 'muyu', label: '赛博木鱼'},
  {id: 'relay_board', label: '云端桌贴'},
  {id: 'claude_hud', label: 'AI 任务盯盘'},
  {id: 'pomodoro', label: '种树番茄钟'},
  {id: 'iching', label: '周易六十四卦'},
];

const STARTER_CHIPS = [
  {label: '语音饮水咖啡管家', prompt: '做一个桌面饮水与咖啡因管家，单击确定喝水+250ml，挥手记美式，接入语音+Agent组件支持直接说话记毫升、记拿铁或改每日目标'},
  {label: '电脑任务盯盘', prompt: '做一个电脑任务盯盘看板，通过数据推送通道接收我的电脑任务名、进度和状态，按确定键回传确认'},
  {label: '25 分钟种树番茄钟', prompt: '做一个 25 分钟种树番茄钟，随专注进度长出一棵像素小树，挥手暂停或继续，记录本周专注次数'},
  {label: '语音冰箱食材管家', prompt: '做一个冰箱食材保质期管家，上下选食材、单击确定标为已吃掉，接入语音+Agent组件支持开口放进新食材和保质天数'},
];

const MODEL_PRESETS = [
  {label: 'DeepSeek', url: 'https://api.deepseek.com/v1', model: 'deepseek-chat'},
  {label: 'OpenAI', url: 'https://api.openai.com/v1', model: 'gpt-4.1'},
  {label: '硅基流动', url: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-Coder-32B-Instruct'},
  {label: '本地 Ollama', url: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder:14b'},
];

const SYNC = [
  [5, '每 5 分钟'],
  [15, '每 15 分钟'],
  [30, '每 30 分钟'],
  [60, '每 1 小时（推荐）'],
  [360, '每 6 小时'],
  [1440, '每天一次'],
  [0, '仅手动检查更新'],
];
const syncName = m => m === undefined || m === null ? '每 1 小时' : m === 0 ? '仅手动' : m === 65535 ? '持久连接' : m < 60 ? `每 ${m} 分钟` : m < 1440 ? `每 ${m / 60} 小时` : '每天';
function ago(t) {
  if (!t) return '尚未同步';
  const m = Math.floor((Date.now() - new Date(t).getTime()) / 60000);
  return m < 1 ? '刚刚' : m < 60 ? `${m} 分钟前` : m < 1440 ? `${Math.floor(m / 60)} 小时前` : `${Math.floor(m / 1440)} 天前`;
}
function clockFmt(t) {
  if (!t) return '--:--';
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}
const UPDATE_TIP = '长按设备音量加，选「立即检查更新」可马上同步';
const INK = [36, 35, 31], PAPER = [236, 231, 218];

const S = {
  devices: [],
  user: null,
  view: 'home',
  works: [],
  templates: null,
  tplCache: new Map(),
  heroId: 'voice_board',
  heroStore: {},
  wantVoiceComp: false,
  catFilter: '全部',
  search: '',
  work: null,
  relay: null,
  inspectorTab: 'code',
  inspectorFile: '',
  agentOpen: false,
  agentTab: 'plan',
  mobilePane: 'create',
  openDet: {settings: false, code: false},
  simTextOpen: false,
  netLogs: [],
  adapterResults: {},
  task: null,
  pendingMsg: '',
  cancelling: false,
  liveDraftRev: 0,
  config: null,
  openSteps: false,
  error: '',
  revisions: [],
  tasks: [],
  push: '',
  store: {},
};

const usb = new Note4USB();
let vm, tickTimer, elapsedTimer, pollTimer, taskES = null, frameCache, inAutoTick = false, projectTargets, targetPackageImporter;
let followUpTimer, followUpDeadlineTimer, repairExpiryTimer, followUpGeneration = 0, workOpenGeneration = 0;
let devicePublisher;
let heroStarting = false;
const previewAutoNetAt = new Map();
const simHwVoice = createSimHardwareVoice({
  getCtx: () => ({vm, work: S.work, voiceMode: S.view === 'app' && !voiceSimulationBlocked() ? (S.work?.spec?.js?.voice?.mode || 'off') : 'off'}),
  onKeyOk: () => press('ok'),
  onRevoked: () => { S.aiCred = null; render(); },
  api, paint, tell, usb,
});
function autoGrowPrompt(el = $('#prompt')) {
  if (!el || el.tagName !== 'TEXTAREA') return;
  el.style.height = 'auto';
  const next = Math.min(132, Math.max(44, el.scrollHeight));
  el.style.height = next + 'px';
  el.style.overflowY = el.scrollHeight > 132 ? 'auto' : 'hidden';
}

// Every API call is time-limited so a hung server becomes a readable Chinese error instead of an endless spinner.
const API_TIMEOUT_MS = 90000;
async function api(path, method = 'GET', body) {
  const extra = path.startsWith('/ai-cred') || path.startsWith('/ai/tasks') ? voiceCredHeaders() : {};
  const timeout = /\/targets\/(?:note4-nd4a|next-zxa)\/build$/.test(path) ? 260000 : API_TIMEOUT_MS;
  let r;
  try {
    r = await fetch('/api' + path, {
      method,
      headers: body === undefined ? extra : {'Content-Type': 'application/json', ...extra},
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeout) : undefined,
    });
  } catch (e) {
    const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError';
    throw Object.assign(Error(timedOut ? '请求超时，服务暂时没有响应，请稍后重试' : '无法连接创作台服务，请检查网络或确认本地服务仍在运行'), {status: 0, code: timedOut ? 'CLIENT_TIMEOUT' : 'NETWORK_ERROR'});
  }
  const data = await r.json().catch(() => ({error: 'HTTP ' + r.status}));
  if (!r.ok) throw Object.assign(Error(data.error || data.message || data.detail || 'HTTP ' + r.status), {status: r.status, code: data.code, preflight: data.preflight, snapshot: data.snapshot, fix_hints: data.fix_hints, current_rev: data.current_rev});
  return data;
}

function promoteToastTopLayer() {
  const t = $('#toast');
  if (!t || typeof t.showPopover !== 'function') return;
  try { if (t.matches(':popover-open')) t.hidePopover(); } catch {}
  try { t.showPopover(); } catch {}
}

function tell(m) {
  const t = $('#toast');
  if (!t) return;
  t.textContent = m;
  clearTimeout(tell.t);
  clearTimeout(tell.h);
  promoteToastTopLayer();
  void t.offsetWidth;
  t.classList.add('show');
  tell.t = setTimeout(() => {
    t.classList.remove('show');
    if (typeof t.hidePopover === 'function') {
      tell.h = setTimeout(() => {
        try { if (t.matches(':popover-open')) t.hidePopover(); } catch {}
      }, 220);
    }
  }, 3600);
}

const PROMO_VIDEO_RAW = 'https://raw.githubusercontent.com/LCYLYM/note4-eink-studio/main/docs/video/note4-promo.mp4';
const PROMO_VIDEO_CDN = 'https://cdn.jsdelivr.net/gh/LCYLYM/note4-eink-studio@main/docs/video/note4-promo.mp4';
const PROMO_POSTER_RAW = 'https://raw.githubusercontent.com/LCYLYM/note4-eink-studio/main/docs/screenshots/note4-promo-poster.jpg';
const PROMO_POSTER_CDN = 'https://cdn.jsdelivr.net/gh/LCYLYM/note4-eink-studio@main/docs/screenshots/note4-promo-poster.jpg';

function releaseVideos(root = document) {
  root.querySelectorAll('video').forEach(v => {
    try { v.pause(); v.removeAttribute('src'); v.innerHTML = ''; v.load(); } catch {}
  });
}

function promoVideoPlayerHtml(autoplay = true) {
  return `<video class="film-video" controls ${autoplay ? 'autoplay' : ''} playsinline preload="metadata" poster="${PROMO_POSTER_CDN}">
    <source src="${PROMO_VIDEO_CDN}" type="video/mp4">
    <source src="${PROMO_VIDEO_RAW}" type="video/mp4" data-fallback-exhausted="1">
    当前浏览器不支持内嵌播放，<a href="${PROMO_VIDEO_CDN}" target="_blank" rel="noopener noreferrer">点此打开 GitHub 视频直链</a>。
  </video>`;
}

function openPromoVideoDialog() {
  releaseVideos();
  const d = $('#dialog');
  d.className = 'cinema';
  d.innerHTML = `<div class="dlg-head cinema-head">
    <div class="cinema-title">
      <span class="film-kicker mono">FILM · 01:02 · 1080P</span>
      <h2>NOTE4 墨水屏对话创作台 · 实机与语音全链路演示</h2>
    </div>
    <button type="button" class="dlg-close cinema-close" data-act="close" aria-label="关闭">×</button>
  </div>
  <div class="cinema-stage">${promoVideoPlayerHtml(true)}</div>
  <div class="cinema-foot">
    <span class="cinema-note">对话生成 · Finish Gate 零越界核验 · 16 灰液态玻璃 · 端侧按住说话闭环</span>
    <a class="cinema-ext" href="${PROMO_VIDEO_CDN}" target="_blank" rel="noopener noreferrer">GitHub 直链播放 ↗</a>
  </div>`;
  if (!d.open) d.showModal();
  if ($('#toast')?.classList.contains('show')) promoteToastTopLayer();
}

function openModal(title, html, narrow = false) {
  const d = $('#dialog');
  releaseVideos(d);
  d.className = narrow ? 'narrow' : '';
  d.innerHTML = `<div class="dlg-head"><h2>${esc(title)}</h2><button type="button" class="dlg-close" data-act="close" aria-label="关闭">×</button></div>${html}`;
  if (!d.open) d.showModal();
  if ($('#toast')?.classList.contains('show')) promoteToastTopLayer();
  requestAnimationFrame(() => syncClipPills(d));
}
function dialog(title, html) {
  openModal(title, `${html}<p style="margin-top:16px"><button class="link under" data-act="close">关闭</button></p>`, true);
}

const recall = k => { try { return JSON.parse(localStorage.getItem('note4.' + k)); } catch { return null; } };
const remember = (k, v) => { try { localStorage.setItem('note4.' + k, JSON.stringify(v)); } catch {} };

async function copyText(text, label = '已复制到剪贴板') {
  try {
    await navigator.clipboard.writeText(text);
    tell(label);
  } catch {
    // Fallback for non-secure contexts (plain http LAN address). Append inside an open <dialog>,
    // otherwise the modal makes the rest of the page inert and select()/copy silently fails.
    const host = $('#dialog')?.open ? $('#dialog') : document.body;
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    host.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    ta.remove();
    tell(ok ? label : '浏览器未允许自动复制，请手动选中文本后复制');
  }
}

function syncClipPills(root = document) {
  root.querySelectorAll('.clip-tabs').forEach(bar => {
    const active = bar.querySelector('.clip-tab[aria-selected="true"]');
    let pill = bar.querySelector('.clip-pill');
    if (!active) { if (pill) pill.style.opacity = '0'; return; }
    const firstMount = !pill;
    if (!pill) {
      pill = document.createElement('span');
      pill.className = 'clip-pill';
      bar.prepend(pill);
    }
    if (firstMount) pill.style.transition = 'none';
    pill.style.opacity = '1';
    pill.style.width = `${active.offsetWidth}px`;
    pill.style.transform = `translate3d(${active.offsetLeft}px, 0, 0)`;
    if (firstMount) requestAnimationFrame(() => { pill.style.transition = ''; });
  });
}

const stripKit = src => String(src ?? '').replace(/^.*typeof\s+N4_RELAY.*$/gm, '');
const templateMeta = id => (S.templates ?? []).find(t => t.id === id) || null;

function resolveConnMode(specJs, tpl) {
  if (!specJs) return tpl?.conn_mode || 'local';
  if (specJs.conn_mode && specJs.conn_mode !== 'auto') return specJs.conn_mode;
  if (specJs.relay_url) return 'relay';
  if (tpl?.conn_mode) return tpl.conn_mode;
  if (specJs.secret_label) return /地址|链接|URL|订阅|Webhook/i.test(specJs.secret_label) ? 'url' : 'apikey';
  const body = stripKit(specJs.source);
  if (/\/\/\s*RELAY_JSON\s*:/.test(body) || (/\bRELAY\b/.test(body) && /\bnet\.request\b/.test(body))) return 'relay';
  if (/\bKEY\b|\bSECRET\b/.test(body) && /\bnet\.request\b/.test(body)) return 'apikey';
  if (/\bnet\.request\b/.test(body)) return 'public';
  return 'local';
}

function usesRelayCode(src) {
  const body = stripKit(src);
  return /\bnet\.request\b/.test(body) && /\b(RELAY|N4_RELAY|KEY)\b/.test(body);
}

// ---- WASM Device Engine ----
async function engine() {
  if (vm) return vm;
  const [w, f, af] = await Promise.all([
    fetch('vendor/note4_vm.wasm?v=29'),
    fetch('vendor/font16.bin'),
    fetch('vendor/fonts_aa.bin?v=30').catch(() => null),
  ]);
  if (!w.ok || !f.ok) throw Error('真机预览引擎加载失败，请刷新重试');
  const aaBytes = af && af.ok ? new Uint8Array(await af.arrayBuffer()) : undefined;
  return vm = await Note4Vm.create(await w.arrayBuffer(), new Uint8Array(await f.arrayBuffer()), 300, aaBytes);
}

// 16 gray levels -> packed RGBA (little-endian ABGR), computed once. One reusable ImageData
// avoids allocating 480 KB and running 360k float blends on every tick repaint.
const GRAY_LUT = new Uint32Array(16);
for (let g = 0; g < 16; g++) {
  const ch = n => Math.round(INK[n] + (PAPER[n] - INK[n]) * g / 15);
  GRAY_LUT[g] = (255 << 24 | ch(2) << 16 | ch(1) << 8 | ch(0)) >>> 0;
}
let paintImg = null, paintBuf = null;
function paintCanvas(canvasId, fastMode) {
  const c = $(canvasId);
  if (!c || !vm) return;
  const px = vm.pixels(fastMode), ctx = c.getContext('2d');
  if (!paintImg) {
    paintImg = ctx.createImageData(400, 300);
    paintBuf = new Uint32Array(paintImg.data.buffer);
  }
  for (let i = 0; i < 120000; i++) paintBuf[i] = GRAY_LUT[px[i] & 15];
  ctx.putImageData(paintImg, 0, 0);
}

function paint() {
  if (S.view === 'home') {
    const tpl = S.tplCache.get(S.heroId);
    paintCanvas('#heroScreen', (tpl?.refresh ?? 'fast') !== 'clear');
  } else if (S.work) {
    paintCanvas('#screen', S.work.spec.js.refresh !== 'clear');
  }
}

async function attachFrames(j) {
  if (!j?.asset && !j?.photos?.length) { vm.onFrame = null; return; }
  if (j.asset) {
    frameCache ??= new Uint8Array(await (await fetch('assets/ink-reveal.n4f?v=22')).arrayBuffer());
    const data = frameCache;
    vm.onFrame = (i, to) => {
      for (let n = 0; n < 30000; n++) {
        const b = data[i * 30000 + n];
        to[n * 2] = ((b >> 6) * 5) << 4 | ((b >> 4 & 3) * 5);
        to[n * 2 + 1] = ((b >> 2 & 3) * 5) << 4 | ((b & 3) * 5);
      }
    };
  } else {
    vm.onFrame = (i, to) => {
      const s = atob(j.photos[i]);
      for (let n = 0; n < 60000; n++) to[n] = s.charCodeAt(n);
    };
  }
}

function afterRun(code, where) {
  if (S.view === 'home') {
    S.heroStore = vm.store();
    paint();
    return;
  }
  const off = vm.oob();
  S.error = code !== 0
    ? `${where}出错：` + vm.log().trim().slice(0, 600)
    : off.count
      ? `画面超出 400x300 边界（约 x=${off.x}, y=${off.y}），点右侧「让 AI 修复」即可`
      : '';
  if (!S.recording?.active && !S.recording?.stopping) S.store = vm.store();
  paint();
  renderLive();
}

let previewRequest;
async function pump(q) {
  // In browser preview, throttle background on_tick() auto-GETs to at most once per 5 min so open tabs never burn quota.
  if (inAutoTick && q.method === 'GET') {
    const last = previewAutoNetAt.get(q.url) || 0;
    if (Date.now() - last < 300000) return;
    previewAutoNetAt.set(q.url, Date.now());
  }
  const started = performance.now();
  const headers = Object.fromEntries(q.headers.split('\n').filter(line => line.includes(':')).map(line => {
    const index = line.indexOf(':');
    return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
  }));
  const registered = S.view === 'app' && S.work?.spec.js?.conn_mode === 'public';
  const result = await (previewRequest ??= createApiAdapter())({...q, headers, registered});
  const {status: st, body, error, stale} = result;
  if (q.gen !== vm.gen) return;
  if (registered) {
    S.adapterState = result.state === 'fresh' ? '' : result.state || (stale ? 'stale' : error ? 'unavailable' : '');
    if (typeof result.adapter_id === 'string') S.adapterResults = {...S.adapterResults,
      [result.adapter_id]: {state: result.state, last_success_at: result.last_success_at}};
    ecosystem?.paint();
  }
  const note = ({'too-large': '响应超过 128KB 上限', 'timeout': '接口 15 秒内未响应',
    'invalid-url': '接口地址无效', 'unregistered-api': '未注册的公开接口', 'rate-limit': '接口调用过快',
    'response-shape': '接口响应格式不符', 'network': '浏览器跨域拦截或网络不通（真机联网不受跨域影响）'})[error] ?? '';
  const ms = Math.round(performance.now() - started);
  if (S.view === 'app') {
    S.netLogs.unshift({at: Date.now(), key: q.key, method: q.method, url: q.url, status: st, bytes: bytes(body), ms, note});
    S.netLogs = S.netLogs.slice(0, 20);
  }
  afterRun(vm.net(q.key, registered ? adapterSdkStatus(result) : st, body), '网络回调');
  vm.dirty();
  if (S.view === 'app' && S.work && q.method === 'POST' && q.url.includes('/api/relay/')) {
    loadRelay().then(() => {
      renderDataBar();
      if ($('#dialog')?.open && $('#relayModalRoot')) renderRelayModalBody();
      tell('已向推送通道回传屏幕动作');
    }).catch(() => {});
  }
}

const VOICE_SHIM_WEB = "function voice(o){function _vw(s){var t=String(s);return typeof ui==='object'&&ui&&ui.measure?ui.measure(t,1):t.length*20;}function _vc(s,w){s=String(s);if(_vw(s)<=w)return s;while(s.length>1&&_vw(s+'..')>w)s=s.slice(0,-1);return s+'..';}var V={st:'就绪',msg:'',off:0,badge:function(){return V.st;},reply:function(fb){var t=V.msg||fb||'';return V.off>0&&t.length>V.off?t.slice(V.off):t;},bar:function(x,y,w,fb,g){var t=V.reply(fb);if(t)ui.text(x,y,_vc(t,w),1,g===undefined?5:g);},box:function(x,y,w,fb,g){var t=V.reply(fb);if(t)ui.text(x,y,_vc(t,w*2-10),1,g===undefined?5:g,w);},step:function(){var t=V.msg||'';if(t.length>18){V.off=(V.off+12>=t.length)?0:(V.off+12);return true;}return false;}};if(typeof agent==='object'&&agent&&typeof agent.config==='function'){var raw=o&&o.tools||[],ts=[],i;for(i=0;i<raw.length;i++)(function(t){ts.push({name:t.name,desc:t.desc||t.description||t.name,params:t.params||{},run:function(a){var r=t.run(a||{});if(typeof draw==='function')draw();return r===undefined?{ok:true}:r;}});})(raw[i]);agent.config({role:String(o&&o.role||'贴心干练的墨水屏随身搭档'),state:o&&o.state||function(){return typeof S!=='undefined'?S:{};},tools:ts,on_event:function(ev){var p=ev&&ev.phase||'idle',tx=ev&&ev.text||'';V.st=p==='listening'?(tx.indexOf('长录')===0?'长录中':'录音中'):p==='uploading'?'识别中':p==='thinking'?'思考中':p==='speaking'?'播报中':p==='error'?'请重试':'就绪';if((p==='speaking'||p==='done'||p==='error')&&tx){V.msg=tx;V.off=0;if(tx.length>18&&typeof ui==='object'&&ui.tick)ui.tick(3800);}if(o&&o.on_event)o.on_event(ev,V);if(typeof draw==='function')draw();}});if(typeof globalThis==='object'&&typeof globalThis.on_tick!=='function')globalThis.on_tick=function(){if(V.step()&&typeof draw==='function')draw();};}return V;}\n";

function buildPreamble(j) {
  const effSecret = j.secret || (j.conn_mode === 'relay' && j.relay_url ? j.relay_url : '');
  const needVoiceShim = /\bvoice\s*\(/.test(j.source || '') && !/function\s+voice\s*\(/.test(j.source || '');
  const fontPre = j.font && ['sans', 'serif', 'pixel'].includes(j.font)
    ? `(function(_f){if(typeof ui==='object'&&typeof ui.font==='function'){var _o=ui.font;_o(_f);ui.font=function(n,s){if(!arguments.length)return _o();if(n==='display'||n==='display_lg')return _o(n,s);return _o(_f);};}})(${JSON.stringify(j.font)});\n`
    : '';
  return (j.relay_url ? `var N4_RELAY=${JSON.stringify(j.relay_url)};\n` : '') +
         (effSecret ? `var SECRET=${JSON.stringify(effSecret)};\n` : '') +
         fontPre +
         (needVoiceShim ? VOICE_SHIM_WEB : '');
}

async function runHero(id = S.heroId, keepStore = false) {
  S.heroId = id;
  if (!keepStore) S.heroStore = {};
  await engine();
  let tpl = S.tplCache.get(id);
  if (!tpl) {
    tpl = await api('/templates/' + encodeURIComponent(id));
    S.tplCache.set(id, tpl);
  }
  if (S.view !== 'home' || S.heroId !== id) return;
  await attachFrames(tpl);
  if (S.view !== 'home' || S.heroId !== id) return;
  vm.setClock(undefined);
  vm.onNet = q => pump(q);
  vm.start(tpl.source, keepStore ? S.heroStore : {}, tpl.refresh ?? 'fast', tpl.asset ? 64 : 0);
  S.heroStore = vm.store();
  heroStarting = false;
  vm.dirty();
  paint();
  updateHeroMeta();
  animateLoop();
}

async function run(keepStore, recording) {
  if (S.work?.spec.kind !== 'js') return;
  const work = S.work;
  if (!recording && S.recording?.active) {
    S.recording = null;
    drawRecorder();
  }
  await engine();
  const store = keepStore ? S.store : {};
  if (!keepStore) S.netLogs = [];
  const j = work.spec.js;
  await attachFrames(j);
  if (S.work !== work || (recording && (!recording.active || currentRecording() !== recording))) return;
  vm.setClock(recording ? Date.UTC(2026, 0, 1) : undefined);
  vm.onNet = recording || j.conn_mode === 'local' ? null : q => pump(q);
  const preamble = buildPreamble(recording ? {...j, secret: undefined, relay_url: undefined} : j);
  const code = vm.start(sdkPreamble(j.sdk_abi) + preamble + j.source, store, j.refresh ?? 'fast', j.asset ? 64 : j.photos?.length ?? 0);
  if (!recording && S.recording?.stopping) S.recording.stopping = false;
  if (!recording) syncRecorderVoice();
  afterRun(code, '启动');
  const presented = vm.dirty();
  if (recording && presented) recording.submittedPixels = vm.pixels(false);
  if (recording) clearTimeout(tickTimer);
  else animateLoop();
}

function animateLoop() {
  clearTimeout(tickTimer);
  const step = () => {
    if (!vm || S.recording?.active || S.recording?.stopping) return;
    if (S.view === 'app' && (projectTargets?.usesTargetPublish || projectTargets?.state.compare)) return;
    const ms = vm.tickMs();
    if (ms && !document.hidden) {
      inAutoTick = true;
      let r = 0;
      try { r = vm.tick(); } finally { inAutoTick = false; }
      if (r !== 0) return afterRun(r, '定时刷新');
      if (S.view === 'app') S.store = vm.store();
      else if (S.view === 'home') S.heroStore = vm.store();
      if (vm.dirty()) paint();
    }
    tickTimer = setTimeout(step, document.hidden ? 2000 : Math.max(ms || 250, 250));
  };
  tickTimer = setTimeout(step, 250);
}

function press(k) {
  if (S.view === 'app' && (projectTargets?.usesTargetPublish || projectTargets?.state.compare)) return;
  if (!vm || S.recording?.stopping || (S.recording?.active && !currentRecording())) return;
  if (S.view === 'app') {
    if (k === 'wave' && !S.work?.spec.js.wave) return;
    const code = ['up', 'down', 'ok', 'back', 'long_ok'].includes(k)
      ? recordPreviewInput({type: 'key', key: k}, () => vm.key(k)) : currentRecording()?.active ? 0 : vm.key(k);
    afterRun(code, '按键 ' + k);
    vm.dirty();
  } else if (S.view === 'home') {
    if (heroStarting) return;
    vm.key(k);
    S.heroStore = vm.store();
    vm.dirty();
    paint();
  }
  const btn = document.querySelector(`[data-key="${k}"]`);
  if (btn) {
    btn.classList.add('pressed');
    setTimeout(() => btn.classList.remove('pressed'), 130);
  }
}

// ---- Data Loading & Agent Co-Pilot ----
async function loadWorks() {
  const [tpls, works] = await Promise.all([S.templates ? null : api('/templates'), api('/works')]);
  if (tpls) S.templates = tpls.templates;
  S.works = works.works.sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0));
}

async function loadRelay() {
  if (!S.work || S.work.spec.kind !== 'js') { S.relay = null; return null; }
  S.relay = await api(`/works/${S.work.id}/relay`).catch(() => null);
  return S.relay;
}

async function ensureRelay(rotate = false) {
  await discardActiveRecording();
  const res = await api(`/works/${S.work.id}/relay${rotate ? '/rotate' : ''}`, 'POST', {});
  S.relay = res;
  S.work = await api('/works/' + S.work.id);
  await history();
  return res;
}

async function history() {
  if (!S.work) return;
  const workId = S.work.id;
  const [r, t] = await Promise.all([api(`/works/${workId}/revisions`), api('/ai/tasks')]);
  if (S.work?.id !== workId || S.view !== 'app') return;
  S.revisions = r.revisions.sort((a, b) => b.rev - a.rev).slice(0, 12);
  S.tasks = t.tasks.filter(x => x.work_id === workId).sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0));
}

async function openWork(id, known, {keepStore = false} = {}) {
  devicePublisher?.close();
  captureAgentView();
  const opening = ++workOpenGeneration;
  releaseVideos();
  stopFollow();
  if (S.task && S.task.work_id !== id) {
    S.task = null;
  }
  const work = known ?? await api('/works/' + id);
  if (opening !== workOpenGeneration) return;
  keepStore = keepStore && S.work?.id === id;
  S.pendingMsg = '';
  S.cancelling = false;
  S.work = work;
  S.view = 'app';
  S.push = '';
  if (!keepStore) S.store = {};
  S.netLogs = [];
  S.adapterResults = {};
  S.adapterState = '';
  S.error = '';
  S.revisions = [];
  S.tasks = [];
  S.inspectorFile = '';
  S.agentOpen = false;
  S.agentTab = 'plan';
  S.mobilePane = 'create';
  S.recording = null;
  S.relay = null;
  S.openDet = {settings: false, code: false};
  S.liveDraftRev = S.work.rev;
  const savedView = readAgentView();
  if (savedView) {
    S.agentOpen = savedView.open === true;
    S.agentTab = savedView.tab;
    S.mobilePane = savedView.pane;
  }
  location.hash = id;
  render();
  Promise.all([run(keepStore), history(), loadRelay()])
    .then(() => {
      if (S.work?.id === id && opening === workOpenGeneration && S.view === 'app') {
        const running = S.tasks.find(t => ACTIVE.includes(t.state));
        if (running && (!S.task || S.task.id !== running.id)) follow(running);
        if (!running) {
          S.task = S.tasks.at(-1) ?? null;
          if (S.task?.agent_state?.follow_up?.status === 'pending') watchFollowUp(S.task);
        }
        render();
        restoreAgentView(savedView);
        paint();
        scrollChatBottom();
      }
    })
    .catch(e => tell(e.message));
}

async function save(mut) {
  await discardActiveRecording();
  const attempt = async () => {
    const spec = structuredClone(S.work.spec);
    mut(spec);
    S.work = await api('/works/' + S.work.id, 'PATCH', {base_rev: S.work.rev, spec});
    S.liveDraftRev = S.work.rev;
  };
  try {
    await attempt();
  } catch (e) {
    if (e.status !== 409) throw e;
    S.work = await api('/works/' + S.work.id);
    await attempt();
  }
  await history();
}

async function reload(keepStore) {
  await discardActiveRecording();
  S.work = await api('/works/' + S.work.id);
  S.liveDraftRev = S.work.rev;
  await Promise.all([history(), loadRelay()]);
  render();
  await run(keepStore);
  paint();
}

function parseSteps(t) {
  return (t?.steps ?? []).map(s => {
    const [phase, text] = STEPS[s.tool] ?? ['编写代码', s.tool];
    const r = s.result, bad = r?.ok === false || !!r?.error;
    return {
      tool: s.tool,
      phase,
      text: bad ? `${text}（修正中：${String(r.error ?? '').slice(0, 120)}）` : text,
      bad,
    };
  });
}

function startTaskClock() {
  clearInterval(elapsedTimer);
  elapsedTimer = setInterval(() => {
    const el = $('#taskTimer');
    if (!el || !S.task || !ACTIVE.includes(S.task.state)) {
      clearInterval(elapsedTimer);
      return;
    }
    const sec = Math.max(0, (Date.now() - (S.task.created_at || Date.now())) / 1000);
    el.textContent = `${sec.toFixed(1)}s`;
  }, 200);
}

let pollVisHandler;
function stopFollow() {
  clearTimeout(pollTimer);
  clearTimeout(followUpTimer);
  clearTimeout(followUpDeadlineTimer);
  clearTimeout(repairExpiryTimer);
  followUpGeneration++;
  clearInterval(elapsedTimer);
  if (taskES) {
    try { taskES.close(); } catch {}
    taskES = null;
  }
  if (pollVisHandler) {
    document.removeEventListener('visibilitychange', pollVisHandler);
    pollVisHandler = null;
  }
}

// Completed tasks close SSE. Observe only the saved revision without editing
// files, adding chat replies, or rebuilding the editor and device preview.
function watchFollowUp(task) {
  const initial = task?.agent_state?.follow_up;
  const deadline = Math.min(initial?.observe_until, Date.now() + 300000);
  if (S.view !== 'app' || task?.state !== 'completed' || initial?.status !== 'pending' ||
      !Number.isFinite(deadline) || deadline <= Date.now() || currentAgentTask()?.id !== task.id ||
      initial.target?.work_id !== S.work?.id || initial.target?.revision !== S.work?.rev) return;
  stopFollow();
  const generation = followUpGeneration;
  let latest = task, inFlight = false, failures = 0;
  const current = () => generation === followUpGeneration && S.view === 'app' &&
    S.work?.id === task?.work_id && currentAgentTask()?.id === task?.id &&
    initial?.target?.work_id === S.work.id && initial?.target?.revision === S.work.rev && !S.pendingMsg;
  const finishObserver = () => {
    if (generation !== followUpGeneration) return;
    stopFollow();
    renderAgentWorkspace();
  };
  const schedule = () => {
    clearTimeout(followUpTimer);
    const value = latest;
    const check = value?.agent_state?.follow_up;
    if (!current() || value.state !== 'completed' || check?.status !== 'pending' ||
        check.target?.work_id !== S.work?.id || check.target?.revision !== S.work?.rev || Date.now() >= deadline) {
      finishObserver();
      return;
    }
    if (document.hidden) return;
    const next = Number.isFinite(check.next_check_at) ? check.next_check_at - Date.now() : 15000;
    const backoff = Math.min(30000, 5000 * 2 ** Math.min(failures, 3));
    followUpTimer = setTimeout(poll, Math.min(deadline - Date.now(), Math.max(backoff, Math.min(next, 30000))));
  };
  const poll = async () => {
    if (!current() || document.hidden || inFlight) return;
    if (Date.now() >= deadline) return finishObserver();
    inFlight = true;
    try {
      const updated = await api(`/ai/tasks/${encodeURIComponent(task.id)}`);
      if (!current() || document.hidden || Date.now() >= deadline || updated?.id !== task.id || updated.work_id !== task.work_id) return;
      const check = updated.agent_state?.follow_up;
      if (check?.target?.work_id !== initial.target.work_id || check.target?.revision !== initial.target.revision) return;
      failures = 0;
      notifyFollowUpOutcome(latest, updated);
      latest = updated;
      S.task = updated;
      S.tasks = S.tasks.map(item => item.id === updated.id ? updated : item);
      renderAgentWorkspace();
    } catch { failures++; } finally {
      inFlight = false;
      if (generation === followUpGeneration) schedule();
    }
  };
  if (current() && task.state === 'completed' && initial?.status === 'pending' && Number.isFinite(deadline) && deadline > Date.now()) {
    if (pollVisHandler) document.removeEventListener('visibilitychange', pollVisHandler);
    pollVisHandler = () => {
      clearTimeout(followUpTimer);
      if (!document.hidden && current()) {
        if (Date.now() >= deadline) finishObserver();
        else void poll();
      }
    };
    document.addEventListener('visibilitychange', pollVisHandler);
    schedule();
    // Expiry must not wait for a pending HTTP request or its client timeout.
    followUpDeadlineTimer = setTimeout(finishObserver, deadline - Date.now());
  }
}

function notifyFollowUpOutcome(previous, updated) {
  const before = previous?.agent_state?.follow_up, check = updated?.agent_state?.follow_up;
  if (!check || before?.status === check.status || !['verified', 'blocked'].includes(check.status) || document.hidden) return;
  const key = `${S.user?.id || ''}:${updated.id}:${check.target.revision}:${check.status}`;
  const saved = recall('followUpOutcomes');
  const seen = Array.isArray(saved) ? saved.filter(value => typeof value === 'string').slice(-63) : [];
  if (seen.includes(key)) return;
  remember('followUpOutcomes', [...seen, key]);
  tell(`v${check.target.revision} ${check.status === 'verified' ? '复核通过' : '复核需要处理，请查看制作记录'}`);
}

function scrollChatBottom() {
  const list = $('.chat-list');
  if (list) list.scrollTop = list.scrollHeight;
}

function updateTimelineOnly() {
  const mount = $('#timelineMount');
  if (mount) {
    mount.innerHTML = renderTimelineHtml();
    scrollChatBottom();
  }
}

function follow(t) {
  stopFollow();
  S.task = t;
  S.pendingMsg = '';
  S.cancelling = false;
  S.openSteps = false;
  renderStream();
  renderLive();
  if (!ACTIVE.includes(t.state)) return finish(t);
  startTaskClock();

  let syncingDraft = false;
  let handledTerminal = false;
  const handleUpdate = async v => {
    if (!v || (S.task && S.task.id !== v.id)) return false;
    S.task = v;
    renderStream();
    if (S.work?.id === v.work_id && ACTIVE.includes(v.state) && !syncingDraft) {
      const patchedRev = [...(v.steps ?? [])]
        .reverse()
        .find(s => ['edit_source', 'edit_file', 'patch_fields', 'patch_work'].includes(s.tool) && s.result?.rev)?.result?.rev;
      if (patchedRev && patchedRev > S.liveDraftRev) {
        S.liveDraftRev = patchedRev;
        syncingDraft = true;
        try {
          const w = await api('/works/' + v.work_id);
          if (S.work?.id === w.id) {
            S.work = w;
            renderAgentWorkspace();
            if (w.spec.js?.files) renderInspectorBody();
            await run(true);
          }
        } catch {} finally {
          syncingDraft = false;
        }
      }
    }
    if (!ACTIVE.includes(v.state)) {
      if (handledTerminal) return true;
      handledTerminal = true;
      stopFollow();
      S.cancelling = false;
      finish(v);
      return true;
    }
    return false;
  };

  // Fallback adaptive polling (only activated if SSE EventSource fails or is unsupported)
  const nextDelay = () => {
    const elapsed = Date.now() - (S.task?.created_at || Date.now());
    return elapsed < 15000 ? 1800 : elapsed < 45000 ? 2800 : 4000;
  };
  let pollingStarted = false;
  const poll = async () => {
    if (S.task?.id !== t.id || !ACTIVE.includes(S.task.state)) return;
    if (document.hidden) return;
    try {
      const v = await api(`/ai/tasks/${t.id}`);
      if (!(await handleUpdate(v))) pollTimer = setTimeout(poll, nextDelay());
    } catch {
      pollTimer = setTimeout(poll, 4000);
    }
  };
  const startPollingFallback = () => {
    if (pollingStarted || handledTerminal) return;
    pollingStarted = true;
    if (taskES) {
      try { taskES.close(); } catch {}
      taskES = null;
    }
    pollTimer = setTimeout(poll, 1200);
  };

  pollVisHandler = () => {
    if (!document.hidden && S.task?.id === t.id && ACTIVE.includes(S.task.state)) {
      if (pollingStarted) {
        clearTimeout(pollTimer);
        poll();
      } else if (!taskES || taskES.readyState === 2) {
        startPollingFallback();
      }
    }
  };
  document.addEventListener('visibilitychange', pollVisHandler);

  // Primary: true real-time SSE stream for instant token/step/reply streaming
  if (typeof EventSource !== 'undefined') {
    try {
      const es = new EventSource(`/api/ai/tasks/${encodeURIComponent(t.id)}/events`);
      taskES = es;
      es.onmessage = ev => {
        try {
          const v = JSON.parse(ev.data);
          // Never leave the rejection dangling: on a terminal event the ES is
          // already torn down, so a failed follow-up reload must not strand the UI.
          void handleUpdate(v).catch(() => {});
        } catch {}
      };
      es.onerror = () => {
        if (!handledTerminal && S.task?.id === t.id && ACTIVE.includes(S.task.state)) {
          startPollingFallback();
        }
      };
      return;
    } catch {}
  }
  startPollingFallback();
}

async function finish(t) {
  if (t?.state === 'failed' && /AI_CRED_REVOKED/.test(t.error || '') && S.aiCred?.configured) {
    clearLocalVoiceCred();
    S.aiCred = null;
    if (usb?.port) usb.command({op: 'set_ai_cred', clear: true, rev: Math.floor(Date.now() / 1000)}, 'set_ai_cred').catch(() => {});
    tell('检测到 DeepSeek 账号已在官网退出或失效，已自动清除本地登录态，请重新登录');
  }
  if (S.work?.id === t.work_id) {
    try {
      await reload(true);
    } catch {}
    scrollChatBottom();
    if (t.state === 'completed' && t.actual_rev && t.actual_rev !== t.base_rev) tell('已完成制作并通过核验');
    watchFollowUp(t);
  } else {
    renderStream();
  }
}

async function ask(text, opts = {}) {
  const hasModel = S.config?.model?.status === 'CONFIGURED' || !!S.aiCred?.configured;
  if (!hasModel) {
    ACTS.voiceCred();
    return;
  }
  if (ACTIVE.includes(S.task?.state)) {
    tell('AI 正在回复或制作中，请稍候或先点停止');
    return;
  }
  const voiceComp = !!(opts.voiceComp || S.wantVoiceComp);
  stopFollow();
  setWorkspacePane('create');
  // Optimistic UI: show user's clean message & streaming indicator immediately
  S.pendingMsg = text;
  updateTimelineOnly();
  renderStream();

  const sendTask = async () => {
    await discardActiveRecording();
    const fresh = await api('/works/' + S.work.id);
    S.work = fresh;
    S.liveDraftRev = fresh.rev;
    return api('/ai/tasks', 'POST', {work_id: S.work.id, base_rev: S.work.rev, message: text, ...(voiceComp ? {voice_component: true} : {})});
  };
  let task;
  try {
    task = await sendTask();
  } catch (e) {
    S.pendingMsg = '';
    if (e.status === 409) {
      try {
        task = await sendTask();
      } catch (e2) {
        const p = $('#prompt'); if (p && !p.value) p.value = text;
        updateTimelineOnly(); renderStream();
        throw e2;
      }
    } else if (e.status === 429) {
      const running = (await api('/ai/tasks').catch(() => ({tasks: []}))).tasks.find(t => ACTIVE.includes(t.state));
      if (running && running.work_id === S.work.id) {
        follow(running);
        render();
      } else {
        updateTimelineOnly(); renderStream();
      }
      tell(running ? '已有 AI 任务正在运行，请稍候或先点停止' : e.message);
      return;
    } else {
      const p = $('#prompt'); if (p && !p.value) p.value = text;
      updateTimelineOnly(); renderStream();
      throw e;
    }
  }
  follow(task);
  await history();
  render();
  scrollChatBottom();
}

async function create(text) {
  const hasModel = S.config?.model?.status === 'CONFIGURED' || !!S.aiCred?.configured;
  if (text && !hasModel) {
    remember('pendingPrompt', text);
    ACTS.voiceCred();
    return;
  }
  const w = await api('/works', 'POST', {kind: 'js'});
  await openWork(w.id, w);
  if (text) await ask(text, {voiceComp: S.wantVoiceComp});
  loadWorks().catch(() => {});
}

// ---- USB & Device Provisioning ----
async function connect() {
  if (!navigator.serial) throw Error('USB 连接需要电脑端 Chrome 或 Edge 浏览器');
  try {
    if (!usb.port) await usb.connect();
    const identity = await again(() => usb.command({op: 'usb_identity'}, 'identity', 3000)), status = await usb.status();
    const attached = usb.device = await api('/usb/attach', 'POST', {identity, status});
    if (attached?.cred_clear_rev) await usb.command({op: 'set_ai_cred', clear: true, rev: attached.cred_clear_rev}, 'set_ai_cred').catch(() => {});
    usb.firmware = status.firmware;
    renderTopbar();
    renderLive();
    if ($('#dialog')?.open) $('#dialog').close();
    tell(`USB 已连接（固件 ${usb.firmware || '就绪'}），可以直接写入设备`);
  } catch (e) {
    if (/设备未确认/.test(e.message)) {
      throw Error('未收到 NOTE4 固件响应。如果是首次使用或固件较旧，请点顶部「连接设备」进入「备份与首次刷机」。');
    }
    throw e;
  }
}
const device = () => {
  const wanted = recall('activeDeviceId');
  return (wanted && S.devices.find(d => d.id === wanted)) || S.devices.find(d => d.wifi) || S.devices[0];
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const again = async f => { for (let i = 0; ; i++) try { return await f(); } catch (e) { if (i >= 3) throw e; await sleep(1000); } };
async function loadDevices() { S.devices = (await api('/devices')).devices; }

const SETUP_STEPS = ['连接设备', '检查固件', '写入 2.4GHz WiFi', '等待联网'];
const setupStep = p => p < 5 ? 0 : p < 85 ? 1 : p < 92 ? 2 : 3;
const wifiHelp = r => r === 201 ? '找不到该 WiFi。NOTE4 仅支持 2.4GHz，手机热点请开启「最大兼容性」。' : [2, 15, 204, 205].includes(r) ? 'WiFi 密码不正确，请核对后重试。' : `无法连接该 WiFi（错误码 ${r}），请换一个 2.4GHz 网络重试。`;
function setupHelp(e) {
  if (e.name === 'NotFoundError') return '未选中串口设备。请使用数据线并在弹窗选择 USB JTAG/serial debug unit。';
  if (e.name === 'SecurityError') return '浏览器拦截了串口选择窗口，请再点一次重试。';
  if (e.name === 'NetworkError' || e.name === 'InvalidStateError' || /打不开|already open|Failed to open/i.test(e.message)) return '串口正被其他页面或终端占用，请关闭后重新插拔 USB 线。';
  return e.message || '配网未完成，请重新插拔 USB 线后重试。';
}

function deviceDialog() {
  const d = device();
  const form = `<form data-form="device" class="wifi"><label>2.4GHz WiFi 名称<input id="ssid" required maxlength="32" autocomplete="off" value="${esc(recall('ssid') ?? '')}"></label><label>WiFi 密码<input id="wifipw" type="password" maxlength="64" autocomplete="off" value="${esc(recall('wifipw') ?? '')}"></label><label>自动同步频率<select id="syncMin">${SYNC.map(([m, t]) => `<option value="${m}"${m === (recall('syncMin') ?? 60) ? ' selected' : ''}>${t}</option>`).join('')}</select></label><button class="btn solid" id="setupBtn">连接并配网</button><ol class="steps" id="setupSteps" hidden>${SETUP_STEPS.map(t => `<li>${t}</li>`).join('')}</ol><progress id="setupBar" max="100" value="0" hidden></progress><p id="setupState" class="small" role="status"></p></form><p class="small">仅首次配网需要插一次 USB 线。WiFi 密码只保存在浏览器和硬件本地，不上传云端。</p>`;
  const how = `<ol class="how"><li>用支持数据传输的 USB-C 线连接 NOTE4 与电脑</li><li>填写 2.4GHz WiFi 名称和密码，点击「连接并配网」</li><li>在弹窗中选择 <code>USB JTAG/serial debug unit</code></li></ol>`;
  const firstFlashTip = `<div class="notice-bar" style="margin-top:10px"><span class="small">全新出厂设备首次接入，请先备份原厂固件并完成首次刷机，再进行配网。</span><button type="button" class="btn sm soft" data-act="flash">备份与首次刷机</button></div>`;
  const devRows = S.devices.map(item => {
    const active = d && item.id === d.id;
    const tag = item.id.slice(-8);
    return `<div class="kv-row" style="gap:8px;align-items:center;flex-wrap:wrap">
      <div><strong class="mono" style="font-size:12.5px">NOTE4-${esc(tag)}</strong>${active && S.devices.length > 1 ? ' <span class="badge">当前</span>' : ''}<div class="small">${item.wifi ? esc(ago(item.last_seen)) + '同步 · ' + esc(syncName(item.sync_minutes)) : '仅 USB'} · 固件 ${esc(item.firmware?.version ?? '未知')}</div></div>
      <div class="row" style="gap:6px;margin-left:auto">${!active && S.devices.length > 1 ? `<button type="button" class="btn sm soft" data-act="selectDevice" data-id="${esc(item.id)}">切换</button>` : ''}<button type="button" class="del" data-act="unbindDevice" data-id="${esc(item.id)}">解绑</button></div>
    </div>`;
  }).join('');
  if (S.config?.dev_mode) {
    const usbCard = usb.device
      ? `<div class="notice-bar accent"><div><div style="font-weight:600;font-size:13.5px">USB 设备已连接</div><div class="small">固件 ${esc(usb.firmware || '已就绪')} · 可在应用页直接点击「写入设备」</div></div><button type="button" class="btn sm soft" data-act="disconnect">断开连接</button></div>`
      : `<div style="display:flex;flex-direction:column;gap:10px"><ol class="how"><li>用可传数据的 USB-C 线将 NOTE4 连到电脑</li><li>点击下方按钮，在串口弹窗选择 <code>USB JTAG/serial debug unit</code></li><li>连接后在任意应用页点「写入设备」即可上屏</li></ol><div class="row"><button type="button" class="btn solid" data-act="connect">通过 USB 连接设备</button><button type="button" class="btn soft" data-act="flash">首次刷机与备份</button></div></div>`;
    return openModal('连接 NOTE4 设备', `<div style="display:flex;flex-direction:column;gap:12px">${usbCard}${devRows ? `<div style="display:flex;flex-direction:column;gap:8px;padding-top:8px;border-top:1px solid var(--line)">${devRows}</div>` : ''}<details style="padding-top:8px;border-top:1px solid var(--line)"><summary style="cursor:pointer;font-size:13px;font-weight:500">高级：WiFi 配网或刷入最新系统</summary><div style="margin-top:10px">${how}${form}<p style="margin-top:10px"><button class="link under" data-act="flash">打开固件备份与首次安装</button></p></div></details></div>`, true);
  }
  if (!d?.wifi) return openModal('添加设备', `${devRows ? `<div style="display:flex;flex-direction:column;gap:8px;margin-bottom:10px">${devRows}</div>` : ''}${how}${form}${firstFlashTip}`, true);
  openModal('我的设备', `<div style="display:flex;flex-direction:column;gap:8px">${devRows}</div><p class="small" style="margin-top:8px">发布新应用或推送新数据后，设备会在下次同步时更新；也可长按设备音量加选「立即检查更新」。如需转交他人或换账号绑定，请先点击上方「解绑」。</p><details style="margin-top:10px"><summary style="cursor:pointer;font-weight:500">通过 USB 修改 WiFi、添加新设备或升级固件</summary>${how}${form}</details><p style="margin-top:10px"><button class="link under" data-act="flash">高级：固件备份与首次刷机</button></p>`, true);
}

async function ensureFirmware(say) {
  if (!usb.port && !(await navigator.serial.getPorts()).some(p => p.getInfo().usbVendorId === 0x303a)) say('请在弹窗中选择 USB JTAG/serial debug unit 并点击连接', 2);
  const chosen = await pickPort(usb);
  const manifest = await api('/firmware/usb/manifest');
  say('正在核对固件版本', 3);
  try {
    const now = await Promise.race([usb.connect(chosen), sleep(8000).then(() => { throw Error('timeout'); })]);
    if (now.firmware === manifest.version && !/initializing/.test(now.startup_error || '')) { say('固件已是最新', 84); return; }
  } catch {}
  await usb.disconnect().catch(() => {});
  const wrote = await flashApp({usb, manifest, port: chosen, say: (m, p) => say(m, p === undefined ? undefined : 5 + p * 0.75)});
  say(wrote ? '新固件已写入，等待重启...' : '固件就绪，等待重启...', 82);
  const end = Date.now() + 40000;
  while (Date.now() < end) {
    await sleep(1500);
    try {
      const port = (await navigator.serial.getPorts()).find(p => p.getInfo().usbVendorId === 0x303a);
      if (!port) continue;
      const now = await usb.connect(port);
      if (/initializing/.test(now.startup_error || '')) continue;
      if (now.firmware === manifest.version) { say('系统就绪', 84); return; }
      throw Error('VERSION');
    } catch (e) { if (e.message === 'VERSION') throw Error('固件版本未更新，请通过「高级：固件备份与首次刷机」重试'); }
  }
  throw Error('设备重启超时，请重新插拔 USB 线后重试');
}

async function setupDevice() {
  if (!navigator.serial) throw Error('配网需要电脑端 Chrome 或 Edge');
  const ssid = $('#ssid').value.trim(), password = $('#wifipw').value, sync_minutes = Number($('#syncMin').value), btn = $('#setupBtn'), bar = $('#setupBar');
  const mark = (at, failed) => { const list = $('#setupSteps'); list.hidden = false; [...list.children].forEach((li, i) => { li.className = i < at ? 'done' : i > at ? '' : failed ? 'bad' : 'now'; }); };
  let reached = 0;
  const report = (m, p) => { $('#setupState').textContent = m; if (p !== undefined) { reached = setupStep(p); bar.hidden = false; bar.value = p; mark(reached); } };
  if (!ssid) throw Error('请填写 2.4GHz WiFi 名称');
  btn.disabled = true;
  try {
    report('正在连接设备...', 2);
    await ensureFirmware(report);
    const identity = await again(() => usb.command({op: 'usb_identity'}, 'identity', 3000)), status = await usb.status();
    const d = usb.device = await api('/usb/attach', 'POST', {identity, status});
    let cred_cleared = !d?.cred_clear_rev;
    if (d?.cred_clear_rev) {
      if (status?.ai_cred_kind !== undefined) {
        await usb.command({op: 'set_ai_cred', clear: true, rev: d.cred_clear_rev}, 'set_ai_cred');
        cred_cleared = true;
      } else {
        await usb.command({op: 'set_ai_cred', clear: true, rev: d.cred_clear_rev}, 'set_ai_cred').catch(() => {});
        cred_cleared = true;
      }
    }
    report('正在写入 WiFi 信息...', 88);
    const grant = await api('/usb/wifi', 'POST', {identity, cred_cleared});
    const reply = await usb.command({op: 'provision', ssid, password, base_url: grant.base_url, device_token: grant.device_token, device_id: grant.device_id, sync_minutes}, 'reply');
    if (!reply.provisioned) throw Error('设备未接受配网参数');
    remember('ssid', ssid); remember('syncMin', sync_minutes); remember('wifipw', password);
    await usb.disconnect();
    report('设备正在重启并连接 WiFi（约 15-45 秒）...', 92);
    for (let i = 0; i < 12; i++) {
      await sleep(5000);
      try { const port = (await navigator.serial.getPorts()).find(p => p.getInfo().usbVendorId === 0x303a); const s = port && await usb.connect(port); if (s?.wifi_error) throw Object.assign(Error(wifiHelp(s.wifi_error)), {wifi: true}); else await usb.disconnect(); } catch (e) { if (e.wifi) throw e; }
      await loadDevices();
      const now = S.devices.find(x => x.id === d.id);
      if (now?.online && now.boot_id !== d.boot_id) { report('配网成功，现在可以拔下 USB 线无线使用。', 100); await loadDevices(); renderTopbar(); return; }
      report('正在等待设备联网...', 92 + i * 0.6);
    }
    throw Error('1 分钟内未收到设备联网，请确认 WiFi 为 2.4GHz 且密码无误');
  } catch (e) {
    await usb.disconnect().catch(() => {});
    mark(reached, true); $('#setupState').textContent = setupHelp(e); btn.textContent = '重试'; renderTopbar();
  } finally { btn.disabled = false; }
}

async function transferDevicePackage(publish, isCurrent, legacy = false) {
  const {manifest, command_id, device_id} = publish;
  if (!isCurrent() || !usb.port || usb.device?.id !== device_id) throw Error('USB 设备或作品已切换');
  if (publish.transfer?.received_bytes > 0 && publish.transfer.resumable) throw Error('当前 USB 传输未实现断点协商，请保持原设备连接并查询回执');
  const artifact = new URL(publish.artifact_url, location.origin);
  if (artifact.origin !== location.origin || artifact.pathname !== '/api/builds/' + manifest.build_id + '/artifact') throw Error('安装包地址不匹配');
  const file = await fetch(artifact.href, {signal: AbortSignal.timeout(API_TIMEOUT_MS)});
  if (!file.ok) throw Error('安装包下载失败');
  const data = new Uint8Array(await file.arrayBuffer());
  if (!legacy) await verifyPublishArtifact(manifest, data);
  if (!isCurrent() || sourceDirty() || usb.device?.id !== device_id) throw Error('USB 设备或作品已切换');
  try {
    if (S.work?.spec?.js?.voice?.mode && S.work.spec.js.voice.mode !== 'off') {
      await syncVoiceCredOverUsb(usb).catch(() => {});
    }
    if (!isCurrent() || usb.device?.id !== device_id) throw Error('USB 设备或作品已切换');
    const state = await usb.upload(data, {buildId: manifest.build_id, commandId: command_id, ...(!legacy ? {deviceId: device_id, manifest} : {})});
    await api('/usb/observed', 'POST', {device_id, command_id, status: state});
    return state;
  } catch (e) {
    if (!publish.transfer?.resumable) await api('/usb/observed', 'POST', {device_id, command_id, error: e.message}).catch(() => {});
    throw e;
  }
}
async function legacyDeviceInstall(target, isCurrent) {
  if (!isCurrent() || sourceDirty() || S.error || S.pendingMsg || ACTIVE.includes(currentAgentTask()?.state)) return;
  S.push = '正在提交旧版写入…'; renderLive();
  try {
    const built = await api(`/works/${encodeURIComponent(target.work_id)}/build`, 'POST', {base_rev: target.rev});
    if (!isCurrent() || sourceDirty() || target.transport === 'usb' && usb.device?.id !== target.device_id) return;
    const op = await api(`/devices/${encodeURIComponent(target.device_id)}/install`, 'POST', {build_id: built.build_id});
    if (target.transport === 'usb') {
      await transferDevicePackage({device_id: target.device_id, command_id: op.command_id, artifact_url: built.artifact_url,
        manifest: {build_id: built.build_id}}, isCurrent, true);
      if (isCurrent()) tell('旧版设备已确认运行');
    } else if (isCurrent()) tell(`旧版写入已排队，${UPDATE_TIP}`);
  } finally {
    if (S.work?.id === target.work_id && S.work.rev === target.rev) { S.push = ''; renderLive(); }
  }
}
async function publish() {
  devicePublisher ||= createDevicePublisher({api: (...args) => api(...args), openModal, connect, settings: deviceDialog,
    legacy: legacyDeviceInstall, transfer: transferDevicePackage,
    changed: async () => { await loadDevices(); renderTopbar(); renderLive(); },
    getContext: () => ({view: S.view, userId: S.user?.id, work: S.work, deviceId: device()?.id, devices: S.devices,
      usbDeviceId: usb.device?.id, usbReady: !!usb.port, canUsb: !!navigator.serial,
      dirty: sourceDirty(), error: S.error, busy: !!S.pendingMsg || ACTIVE.includes(currentAgentTask()?.state)})});
  return devicePublisher.open();
}
async function push() { return projectTargets?.usesTargetPublish ? projectTargets.openPublish() : publish(); }
let ecosystem;
function studioEcosystem() {
  return ecosystem ||= createStudioEcosystem({api: (...args) => api(...args), openModal,
    getContext: () => ({view: S.view, userId: S.user?.id, work: S.work, adapterResults: S.adapterResults,
      dirty: sourceDirty(), busy: !!S.pendingMsg || ACTIVE.includes(currentAgentTask()?.state)}),
    changed: async (work, action) => {
      await openWork(work.id, work, {keepStore: action === 'migration'});
      await loadWorks();
    }});
}

function openWishImport(ref) {
  if (sourceDirty()) return tell('请先保存源码草稿，再打开轻量作品导入');
  if (ref) {
    try { sessionStorage.setItem(CLIPBOARD_IMPORT, String(Date.now())); } catch {}
    location.href = './wish.html#paste=' + encodeURIComponent(ref.link ?? ref.code);
  } else location.href = './wish.html#import';
}
usb.addEventListener('disconnected', () => { usb.device = null; render(); });

// ---- Dithered Photos ----
function photoBytes(im) {
  const c = document.createElement('canvas'); c.width = 400; c.height = 300; const x = c.getContext('2d', {willReadFrequently: true}); x.drawImage(im, 0, 0, 400, 300);
  const d = x.getImageData(0, 0, 400, 300).data, g = new Float32Array(120000), out = new Uint8Array(60000);
  for (let i = 0; i < 120000; i++) g[i] = d[i * 4];
  for (let y = 0; y < 300; y++) for (let a = 0; a < 400; a++) { const i = y * 400 + a, v = Math.max(0, Math.min(15, Math.round(g[i] / 17))), e = g[i] - v * 17; if (a < 399) g[i + 1] += e * 7 / 16; if (y < 299) { if (a) g[i + 399] += e * 3 / 16; g[i + 400] += e * 5 / 16; if (a < 399) g[i + 401] += e / 16; } out[i >> 1] |= i & 1 ? v : v << 4; }
  let s = ''; for (let i = 0; i < 60000; i += 6000) s += String.fromCharCode(...out.subarray(i, i + 6000));
  return btoa(s);
}
function randomPhotos(n = 6) {
  const seed = Date.now();
  return Promise.all(Array.from({length: n}, (_, i) => new Promise((ok, no) => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => ok(photoBytes(im)); im.onerror = () => no(Error('随机图片拉取失败，请再试一次')); im.src = `https://picsum.photos/seed/${seed + i}/400/300?grayscale`; })));
}

// ---- Modals: AI Push Doc, Secret / URL & Model Config ----
function renderRelayModalBody() {
  const root = $('#relayModalRoot');
  if (!root || !S.relay) return;
  const r = S.relay;
  const wired = usesRelayCode(S.work?.spec?.js?.source);
  const outbox = r.outbox ?? [];

  root.innerHTML = `<div style="display:flex;flex-direction:column;gap:14px">
    ${!wired ? `<div class="notice-bar warn"><span class="small">当前应用代码还未读取推送数据，点击右侧让 AI 自动接入。</span><button type="button" class="btn sm solid" data-act="agentWireRelay">让 AI 接入</button></div>` : ''}
    <p class="small">把下面这份文档直接发给你的 AI（如 Claude、Cursor），让它在本机写一个定时小服务，往这个带 Token 的公网链接发 JSON 即可。</p>
    <div class="link-bar">
      <code title="${esc(r.url)}">${esc(r.url)}</code>
      <button type="button" class="btn sm soft" data-act="copy" data-text="${esc(r.url)}">复制链接</button>
    </div>
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <button type="button" class="btn solid" data-act="copyAiDoc">一键复制推送文档</button>
      <span class="small num">已推送 ${r.push_count} 次${r.last_push_at ? ` · 最近 ${esc(ago(r.last_push_at))}` : ''}</span>
      <button type="button" class="del" data-act="relayRotate" style="margin-left:auto">重置链接</button>
    </div>
    <pre class="doc-preview">${esc(r.ai_doc || '')}</pre>
    <form class="quick-send" data-form="relayQuickSend">
      <input id="quickPushText" maxlength="400" placeholder="发一句话或 JSON 直接测试上屏（留空发送示例数据）">
      <button class="btn sm soft">发送测试</button>
    </form>
    ${outbox.length ? `<div style="display:flex;flex-direction:column;gap:8px;padding-top:10px;border-top:1px solid var(--line)">
      <div style="display:flex;align-items:center;justify-content:space-between">
        <span class="small">屏幕按键回传（${outbox.length} 条）</span>
        <span><button type="button" class="link under" data-act="relayRefresh">刷新</button> <button type="button" class="link" data-act="relayClearOutbox">清空</button></span>
      </div>
      ${outbox.slice(0, 5).map(item => `<div class="kv-row"><span>${esc(item.text)}</span><span class="small num">${esc(clockFmt(item.at))}</span></div>`).join('')}
    </div>` : ''}
  </div>`;
}

async function openRelayDialog() {
  if (!S.relay?.enabled) {
    await ensureRelay(false);
    render();
    await run(true);
  } else {
    await loadRelay();
  }
  openModal(`获取推送文档 · ${S.work.spec.title}`, `<div id="relayModalRoot"></div>`);
  renderRelayModalBody();
}

function secretDialog() {
  const j = S.work.spec.js;
  const tpl = templateMeta(j.gallery);
  const mode = resolveConnMode(j, tpl);
  const guide = tpl?.secret_guide;
  const isUrl = mode === 'url' || /地址|链接|URL|订阅|Webhook/i.test(j.secret_label ?? '');
  const label = j.secret_label || (isUrl ? '订阅或接口链接' : '第三方平台密钥');

  openModal(isUrl ? '填写数据链接' : '填写接口密钥', `<div style="display:flex;flex-direction:column;gap:12px">
    <p class="small">${esc(guide?.what || label)}${guide?.where ? ' ' + esc(guide.where) : ''}</p>
    <div class="field-grid">
      <label>${esc(label)}
        <div style="display:flex;gap:8px">
          <input id="secretVal" type="${isUrl ? 'url' : 'password'}" autocomplete="off" maxlength="2048" placeholder="${esc(guide?.placeholder || (isUrl ? 'https://...' : '粘贴 Token，留空保存可清除'))}" value="${esc(j.secret ?? '')}">
          ${!isUrl ? `<button type="button" class="btn sm soft" data-act="toggleSecretVis">显示</button>` : ''}
        </div>
      </label>
    </div>
    <p class="small">凭证仅加密保存在你的账号中，打包时写入你的设备，AI 无法读取。</p>
    <div style="display:flex;align-items:center;gap:10px">
      <button type="button" class="btn solid" data-act="secretSave">保存并刷新</button>
    </div>
  </div>`, true);
}

async function modelDialog(fromPrompt = false) {
  let m = S.config?.model ?? {};
  if (S.user?.role === 'admin') {
    const detail = await api('/admin/models').catch(() => null);
    if (detail) m = {...m, ...detail};
  }
  const curBase = m.base_url || '';
  const curModel = m.backends?.[0]?.model || '';
  openModal('配置 AI 模型', `<form data-form="modelConfig" style="display:flex;flex-direction:column;gap:12px">
    ${fromPrompt ? `<div class="notice-bar warn"><span class="small">先配置好模型接口即可开始制作，你刚才的想法已自动暂存。</span></div>` : ''}
    <p class="small">兼容任意 OpenAI 格式接口，可点选下方常用预设：</p>
    <div class="prompt-chips">
      ${MODEL_PRESETS.map((p, idx) => `<button type="button" class="chip" data-act="modelPreset" data-idx="${idx}">${esc(p.label)}</button>`).join('')}
    </div>
    <div class="field-grid">
      <label>接口地址 (Base URL)<input id="mBaseUrl" required placeholder="https://api.deepseek.com/v1" value="${esc(curBase)}"></label>
      <label>模型名称 (Model ID)<input id="mModel" required placeholder="deepseek-chat" value="${esc(curModel)}"></label>
      <label>API Key ${m.status === 'CONFIGURED' ? '（已配置，留空保持不变）' : ''}<input id="mApiKey" type="password" autocomplete="off" placeholder="sk-..." ${m.status === 'CONFIGURED' ? '' : 'required'}></label>
    </div>
    <p id="modelProbeMsg" class="small"></p>
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <button class="btn solid" id="modelSaveBtn">测试并保存</button>
      <span class="small">仅保存于服务端数据库，绝不返回前端</span>
    </div>
  </form>`, true);
}

// ---- Renderers ----
function topbarHtml() {
  const d = device();
  const modelOk = S.config?.model?.status === 'CONFIGURED';
  const devBtn = S.config?.dev_mode
    ? `<button class="pill-btn" data-act="device"><span class="dot ${usb.device ? 'on' : ''}"></span>${usb.device ? 'USB 已连接' : '连接设备'}</button>`
    : `<button class="pill-btn" data-act="device"><span class="dot ${d?.wifi && d.online ? 'on' : d?.wifi ? 'warn' : ''}"></span>${!d ? '添加设备' : !d.wifi ? '待配网' : `设备 · ${ago(d.last_seen)}`}</button>`;
  const modelBtn = S.user?.role === 'admin'
    ? `<button class="pill-btn" data-act="modelCfg"><span class="dot ${modelOk ? 'on' : 'warn'}"></span>${modelOk ? 'AI 已就绪' : '配置 AI'}</button>`
    : '';
  const voiceOk = !!S.aiCred?.configured;
  const curUserModel = S.aiCred?.model || 'deepseek-flash';
  const voiceBtn = (S.user || S.config?.dev_mode)
    ? `<button class="pill-btn" data-act="voiceCred"><span class="dot ${voiceOk ? 'on' : ''}"></span>${voiceOk ? `个人 · ${esc(curUserModel)}` : '登录 DeepSeek'}</button>`
    : '';
  return `<header class="topbar" id="topbar">
    <button type="button" class="brand-btn" data-act="home"><span class="brand-mark">N4</span><span>NOTE4 创作台</span></button>
    <div class="top-end">
      ${S.view === 'app' ? `<button type="button" class="link under" data-act="home">返回首页</button>` : ''}
      ${S.view === 'home' ? '<button type="button" class="link" data-act="importShared">导入作品</button>' : ''}
      <button type="button" class="link" data-act="promoVideo">实机短片</button>
      <button type="button" class="link" data-act="demo">1 分钟演示</button>
      ${voiceBtn}
      ${modelBtn}
      ${devBtn}
      ${S.user && !S.config?.dev_mode ? '<button type="button" class="link" data-act="logout">退出</button>' : ''}
    </div>
  </header>`;
}

function renderTopbar() {
  const el = $('#topbar');
  if (el) el.outerHTML = topbarHtml();
}

function updateHeroMeta() {
  const meta = templateMeta(S.heroId) || S.tplCache.get(S.heroId);
  const el = $('#heroSimMeta');
  if (!el || !meta) return;
  el.innerHTML = `<b>${esc(meta.title)}</b><span>${esc(meta.use)}</span>`;
  $$('.sim-pick').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.id === S.heroId)));
}

function renderGalleryCards() {
  const all = S.templates ?? [];
  const q = S.search.trim().toLowerCase();
  const filtered = all.filter(t => {
    if (S.catFilter !== '全部' && t.cat !== S.catFilter) return false;
    if (q && !`${t.title} ${t.use} ${t.cat}`.toLowerCase().includes(q)) return false;
    return true;
  });
  if (!filtered.length) {
    return `<div class="notice-bar"><span class="small">没有找到匹配的模板，试试换个关键词或直接在上方用一句话定制。</span><button type="button" class="btn sm soft" data-act="resetFilter">重置筛选</button></div>`;
  }
  return `<div class="tpls">${filtered.map(t => `<article class="tpl-card">
    <button type="button" class="tpl-thumb-btn" data-act="tpl" data-id="${esc(t.id)}" aria-label="打开并改装 ${esc(t.title)}">
      <img src="thumbs/${esc(t.id)}.png?v=34" alt="${esc(t.title)}" loading="lazy" width="400" height="300">
    </button>
    <div class="tpl-body">
      <div class="tpl-top">
        <b>${esc(t.title)}</b>
        <button type="button" class="link" data-act="tryTpl" data-id="${esc(t.id)}">试玩</button>
      </div>
      <p class="tpl-desc">${esc(t.use)}</p>
    </div>
  </article>`).join('')}</div>`;
}

function homeHtml() {
  const jsWorks = S.works.filter(w => w.spec.kind === 'js');
  const cats = ['全部', ...new Set((S.templates ?? []).map(t => t.cat).filter(Boolean))];
  const modelOk = S.config?.model?.status === 'CONFIGURED';

  const worksShelf = jsWorks.length ? `<section class="section-block">
    <div class="sec-bar">
      <h2>我的应用</h2>
      <button type="button" class="link under" data-act="blank">新建空白应用</button>
    </div>
    <div class="works-grid">
      ${jsWorks.map(w => {
        const tpl = templateMeta(w.spec.js.gallery);
        const mode = w.has_relay ? 'relay' : resolveConnMode(w.spec.js, tpl);
        return `<div class="work-card">
          <button type="button" class="work-card-main" data-act="open" data-id="${esc(w.id)}">
            <b>${esc(w.spec.title)}</b>
            <span class="num">${esc(ago(w.updated_at))}更新 · v${w.rev}${mode === 'relay' ? ' · 支持推送' : ''}</span>
          </button>
          <button type="button" class="del" data-act="del" data-id="${esc(w.id)}">删除</button>
        </div>`;
      }).join('')}
    </div>
  </section>` : '';

  return `<main class="shell">
    ${topbarHtml()}
    ${!S.config?.dev_mode && !device()?.wifi ? `<div class="notice-bar"><span class="small">还没有绑定设备，不妨先在网页里做应用并试玩；设备到手配网后就能无线发布。</span><button type="button" class="btn sm solid" data-act="device">添加设备</button></div>` : ''}
    <section class="hero">
      <div class="hero-copy">
        <h1>说一句话，给墨水屏做个小应用。</h1>
        <p class="hero-sub">先在网页试玩，满意再装到墨水屏。</p>
        <form data-form="new" class="composer">
          <textarea id="prompt" rows="2" aria-label="描述你想做的墨水屏应用" placeholder="例如：做一个桌面番茄钟、每日天气，或接收电脑推送状态的看板..."></textarea>
          <div class="composer-foot">
            <span class="small" style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap">
              ${S.aiCred?.configured
                ? `<span class="dot on"></span>个人账号 · ${esc(S.aiCred.model || 'deepseek-flash')}<button type="button" class="link under" data-act="voiceCred">切换模型</button>`
                : modelOk
                  ? `<span class="dot warn"></span>限量公益通道（不稳定）<button type="button" class="link under" data-act="voiceCred">登录个人账号</button>`
                  : `<span class="dot warn"></span>请先绑定模型账号<button type="button" class="link under" data-act="voiceCred">登录 DeepSeek</button>`}
              <button type="button" class="chip" data-act="toggleVoiceComp" aria-pressed="${S.wantVoiceComp}" title="开启后自动接入端侧语音+Agent标准组件（按住短录/插话、双击长录，保留单击/上下/挥手原交互）">${S.wantVoiceComp ? '✓ 已挂语音+Agent组件' : '+ 语音+Agent组件'}</button>
            </span>
            <button class="btn solid">开始制作</button>
          </div>
        </form>
        <div class="prompt-chips">
          ${STARTER_CHIPS.map(c => `<button type="button" class="chip" data-act="hint" data-prompt="${esc(c.prompt)}">${esc(c.label)}</button>`).join('')}
        </div>
      </div>

      <div class="hero-sim">
        <div class="sim-picks">
          ${HERO_PICKS.map(p => `<button type="button" class="sim-pick" data-act="tryTpl" data-id="${p.id}" aria-pressed="${p.id === S.heroId}">${esc(p.label)}</button>`).join('')}
        </div>
        <div class="bezel">
          <div class="screen-well">
            <canvas id="heroScreen" class="eink" width="400" height="300" aria-label="NOTE4 实时模拟器"></canvas>
          </div>
          <div class="hw-bar">
            <button type="button" class="hw-key" data-key="up">上</button>
            <button type="button" class="hw-key" data-key="ok">确定</button>
            <button type="button" class="hw-key" data-key="down">下</button>
            <button type="button" class="hw-key" data-key="wave">挥手</button>
            <span class="spacer"></span>
            <button type="button" class="hw-restart" data-act="heroRestart">重置</button>
          </div>
        </div>
        <div class="sim-foot">
          <div class="sim-meta" id="heroSimMeta"></div>
          <button type="button" class="btn sm solid" data-act="forkHero">打开改装</button>
        </div>
      </div>
    </section>

    <section class="film-card" aria-label="62 秒实机与工作台演示短片">
      <div class="film-copy">
        <div class="film-kicker mono"><span class="film-dot" aria-hidden="true"></span>SHORT FILM · 01:02 · 1080P</div>
        <h2>62 秒看懂：从一句话到桌面墨水屏开口回应</h2>
        <p class="small">完整记录对话改码、同源 WASM 零越界核验、16 灰液态玻璃刷新、6,917 全字库排版与机身三键按住说话闭环。视频由 GitHub 直链按需流式加载。</p>
        <div class="film-acts">
          <button type="button" class="btn sm solid" data-act="promoVideo"><span class="play-tri" aria-hidden="true"></span>剧场模式播放</button>
          <button type="button" class="btn sm soft" data-act="playInlineFilm">原位播放</button>
          <a class="link under" href="${PROMO_VIDEO_CDN}" target="_blank" rel="noopener noreferrer">GitHub 直链</a>
        </div>
      </div>
      <div class="film-stage" id="homeFilmStage">
        <button type="button" class="film-poster-btn" data-act="playInlineFilm" aria-label="播放 62 秒实机演示有声短片">
          <img src="${PROMO_POSTER_CDN}" data-fallback="${PROMO_POSTER_RAW}" alt="NOTE4 62 秒实机演示封面" loading="lazy" width="960" height="540">
          <span class="film-shade" aria-hidden="true"></span>
          <span class="film-play-pill" aria-hidden="true"><span class="play-tri"></span><span>播放有声正片 · 01:02</span></span>
        </button>
      </div>
    </section>

    ${worksShelf}

    <section class="section-block" id="gallerySec">
      <div class="sec-bar">
        <h2>模板库</h2>
        <span class="small num">${(S.templates ?? []).length} 款模板，点开即可改装</span>
      </div>
      <div class="filter-row">
        <button type="button" class="btn sm" data-act="benchmarks">复杂应用示例</button>
        <button type="button" class="btn sm" data-act="chooseProjectBundle">导入工程</button><button type="button" class="btn sm" data-act="unifiedProject">双代作品</button>
        <div class="clip-tabs" id="catTabs" role="tablist">
          ${cats.map(c => `<button type="button" class="clip-tab" role="tab" data-act="catFilter" data-cat="${esc(c)}" aria-selected="${S.catFilter === c}">${esc(c)}</button>`).join('')}
        </div>
        <label class="search-box" aria-label="搜索模板">
          <input id="tplSearch" type="search" placeholder="搜索模板..." value="${esc(S.search)}">
        </label>
      </div>
      <div id="galleryMount">${renderGalleryCards()}</div>
    </section>
  </main>`;
}

function dataBarHtml() {
  if (!S.work) return '';
  const j = S.work.spec.js, tpl = templateMeta(j.gallery);
  const mode = S.relay?.enabled ? 'relay' : resolveConnMode(j, tpl);
  const r = S.relay;

  if (mode === 'relay') {
    const stat = r?.push_count
      ? `已收到 ${r.push_count} 次推送${r.reply_count ? ` · 屏幕回传 ${r.reply_count} 条` : ''}`
      : '复制接入文档发给你的 AI，即可从电脑定时推 JSON 上屏';
    return `<div class="notice-bar accent">
      <div>
        <div style="font-weight:600;font-size:13.5px">数据推送通道已就绪</div>
        <div class="small num">${stat}</div>
      </div>
      <button type="button" class="btn sm solid" data-act="relayOpen">获取推送文档</button>
    </div>`;
  }

  if (mode === 'apikey' || mode === 'url') {
    const isUrl = mode === 'url';
    const filled = !!j.secret;
    return `<div class="notice-bar${filled ? '' : ' warn'}">
      <div>
        <div style="font-weight:600;font-size:13.5px">${esc(j.secret_label || (isUrl ? '数据链接' : '接口密钥'))}</div>
        <div class="small">${filled ? '已配置，发布到设备时自动生效' : '未填写，当前预览显示示例数据'}</div>
      </div>
      <button type="button" class="btn sm soft" data-act="secret">${filled ? '修改' : (isUrl ? '填写链接' : '填写密钥')}</button>
    </div>`;
  }

  return '';
}

function renderDataBar() {
  const el = $('#connBar');
  if (el) el.innerHTML = dataBarHtml();
}

function nextSuggestions() {
  if (S.view !== 'app' || !S.work?.last_green_rev || S.pendingMsg || ACTIVE.includes(S.task?.state)) return [];
  if (S.work.last_green_rev !== S.work.rev) return [];
  const items = S.revisions.find(r => r.work_id === S.work.id && r.rev === S.work.rev && r.gate_status === 'green')?.next_suggestions;
  if (!Array.isArray(items)) return [];
  return [...new Set(items.filter(text => typeof text === 'string' && text.trim() === text &&
    text && !/[\r\n]/.test(text) && [...text].length <= 14))].slice(0, 3);
}

function agentPlanHtml(plan, expanded = false) {
  const statuses = {pending: '待开始', doing: '进行中', done: '已验证'};
  const steps = Array.isArray(plan) ? plan.filter(step => typeof step?.title === 'string' &&
    typeof step.verify_case === 'string' && Object.hasOwn(statuses, step.status)).slice(0, 6) : [];
  if (!steps.length) return '';
  const done = steps.filter(step => step.status === 'done').length;
  const current = steps.find(step => step.status === 'doing');
  return `<details class="agent-plan"${expanded ? ' open' : ''}>
    <summary id="${expanded ? 'agentPlanToggle' : 'streamPlanToggle'}"><span>计划 ${done}/${steps.length}${current ? ' · ' + esc(current.title) : ''}</span>
      <progress aria-label="计划进度" max="${steps.length}" value="${done}"></progress></summary>
    <ol>${steps.map(step => `<li data-status="${step.status}"><b>${esc(step.title)}</b> · ${statuses[step.status]}<small>验证：${esc(step.acceptance || step.verify_case)}</small></li>`).join('')}</ol>
  </details>`;
}

// A compact project lens, not a second chat. Only persisted work/task data is shown.
function studioIcon(name) {
  const paths = {
    project: '<path d="M3 7h7l2-3h9v16H3z"/>',
    plan: '<path d="m3 6 2 2 3-4M11 6h10M3 13h5m3 0h10M3 20h5m3 0h10"/>',
    recovery: '<path d="M4 4v6h6M4 10a8 8 0 1 1 0 5"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    chevron: '<path d="m9 5 7 7-7 7"/>',
    file: '<path d="M5 3h9l5 5v13H5zM14 3v6h5M8 13h8m-8 4h6"/>',
    wiki: '<path d="M12 5v16m0-16C9 3 5 3 2 4v15c4-1 7 0 10 2 3-2 6-3 10-2V4c-3-1-7-1-10 1z"/>',
    screen: '<rect x="2" y="3" width="20" height="15" rx="2"/><path d="M8 22h8m-4-4v4"/>',
  };
  return `<svg class="studio-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.file}</svg>`;
}

function currentAgentTask() {
  return S.task?.work_id === S.work?.id ? S.task : S.tasks.filter(t => t.work_id === S.work?.id).at(-1);
}

const RECOVERY_LABELS = {
  context_compacted: '已压缩上下文', model_retry: '重试模型调用', tool_failed: '工具调用未完成',
  changeset_rejected: '修改未通过核验', changeset_rolled_back: '修改已回退', interrupted: '任务已中断',
  resumed: '已继续制作', stalled: '重复失败，已暂停',
};
const nonnegativeInt = value => Number.isSafeInteger(value) && value >= 0;

function agentFollowUpHtml(task) {
  const check = task?.agent_state?.follow_up;
  const labels = {pending: '等待复核', verified: '复核通过', blocked: '需要处理', stopped: '复核已停止'};
  if (task?.state !== 'completed' || !check || !Object.hasOwn(labels, check.status) ||
      check.target?.work_id !== S.work?.id || !nonnegativeInt(check.target?.revision)) return '';
  const current = check.target.revision === S.work.rev;
  const pending = current && check.status === 'pending' && Number.isFinite(check.observe_until) && check.observe_until > Date.now();
  const reasons = {engine_busy: '引擎忙碌', gate_failed: '核验未通过', green_mismatch: '验证点未同步',
    verification_unavailable: '暂时无法核验', replaced: '已有新版本', cancelled: '已停止', irrelevant: '已不适用'};
  const state = check.status === 'pending' && !pending ? (current ? '观察已结束' : '历史复核') : labels[check.status];
  return `<section class="agent-followup" aria-label="完成后复核">
    <div>${studioIcon(check.status === 'verified' ? 'check' : 'recovery')}<b role="status">${state}</b><span class="num">v${check.target.revision}</span></div>
    <p class="small">${!current ? '历史版本 · ' : ''}${check.target.evidence === 'wasm' ? '设备引擎' : '编译核验'}${pending && Number.isFinite(check.next_check_at) ? ' · 下次 ' + clockFmt(check.next_check_at) : Object.hasOwn(reasons, check.last_known) ? ' · ' + reasons[check.last_known] : ''}</p>
    ${pending ? '<button type="button" id="agentStopFollowUp" class="btn sm" data-act="stopFollowUp">停止复核</button>' : ''}
    ${current && check.status === 'blocked' && check.proposal?.action === 'review_repair' && check.proposal.requires_approval === true ? '<button type="button" id="agentReviewFollowUp" class="btn sm" data-act="reviewFollowUp">准备修复请求</button>' : ''}
  </section>`;
}

function agentRepairHtml(task) {
  const repair = task?.agent_state?.repair;
  const labels = {guidance: '修复建议', pending: '待批准的修复', applied: '修复已应用', rejected: '已拒绝修复', stopped: '修复已停止'};
  if (!repair || !Object.hasOwn(labels, repair.status) || repair.target?.work_id !== S.work?.id ||
      !nonnegativeInt(repair.target?.revision)) return '';
  const current = repair.target.revision === S.work.rev;
  const pending = ['guidance', 'pending'].includes(repair.status);
  const expired = pending && (!Number.isFinite(repair.expires_at) || repair.expires_at <= Date.now());
  const actionable = current && pending && !expired && task.state === 'paused' && repair.requires_approval === true &&
    typeof repair.proposal_id === 'string' && repair.proposal_id.length > 0;
  const evidence = {not_checked: '尚未试跑', finish_gate_passed: '隔离候选核验通过', finish_gate_failed: '隔离候选未通过', verification_unavailable: '暂时无法核验'};
  const files = Array.isArray(repair.files) ? repair.files.filter(f => typeof f?.path === 'string' && ['add', 'edit', 'remove'].includes(f.action)).slice(0, 12) : [];
  const diagnostics = Array.isArray(repair.diagnostics) ? repair.diagnostics.filter(d =>
    ['symbol', 'file', 'store'].includes(d?.kind) && typeof d.path === 'string' && nonnegativeInt(d.line)).slice(0, 12) : [];
  const applied = repair.status === 'applied' && nonnegativeInt(repair.applied_revision) ? ` · v${repair.applied_revision}` : '';
  return `<section class="agent-repair" aria-label="修复提案">
    <div class="agent-repair-head">${studioIcon('recovery')}<b>${expired ? '提案已过期' : labels[repair.status]}${applied}</b><span class="num">基于 v${repair.target.revision}</span></div>
    <p class="small">${!current && repair.applied_revision !== S.work.rev ? '历史版本 · ' : ''}${Object.hasOwn(evidence, repair.evidence) ? evidence[repair.evidence] : '尚无核验证据'}</p>
    ${files.length || diagnostics.length ? `<details class="agent-repair-details"><summary id="agentRepairDetails">${files.length} 个文件${diagnostics.length ? ' · ' + diagnostics.length + ' 处关联' : ''}</summary>
      ${agentChangesHtml({status: 'checking', files}, '拟修改')}
      <ul class="agent-repair-diagnostics">${diagnostics.map(d => `<li><code>${esc(d.path)}:${d.line}</code><span>${{symbol: '跨文件引用', file: '文件关联', store: '存储读写'}[d.kind]}${typeof d.symbol === 'string' ? ' · ' + esc(d.symbol) : ''}</span>${Array.isArray(d.related_paths) ? d.related_paths.filter(p => typeof p === 'string').slice(0, 12).map(p => `<small>${esc(p)}</small>`).join('') : ''}</li>`).join('')}</ul></details>` : ''}
    ${actionable ? `<div class="agent-actions">
      ${repair.status === 'pending' && repair.evidence === 'finish_gate_passed' ? `<button type="button" id="agentApproveRepair" class="btn sm solid" data-act="approveRepair" data-proposal="${esc(repair.proposal_id)}"${sourceDirty() || S.repairBusy ? ' disabled' : ''}>批准并应用</button>` : ''}
      <button type="button" id="agentRejectRepair" class="btn sm" data-act="rejectRepair" data-proposal="${esc(repair.proposal_id)}"${S.repairBusy ? ' disabled' : ''}>${repair.status === 'guidance' ? '忽略建议' : '拒绝'}</button></div>` : ''}
  </section>`;
}

async function decideAgentRepair(action, button) {
  const task = currentAgentTask(), repair = task?.agent_state?.repair;
  if (S.repairBusy || !['approve', 'reject'].includes(action) || !repair || S.view !== 'app' || S.pendingMsg ||
      task.state !== 'paused' || repair.requires_approval !== true || repair.target?.work_id !== S.work?.id ||
      repair.target?.revision !== S.work.rev || !Number.isFinite(repair.expires_at) || repair.expires_at <= Date.now() ||
      !['guidance', 'pending'].includes(repair.status) || typeof repair.proposal_id !== 'string' ||
      !repair.proposal_id || button?.dataset.proposal !== repair.proposal_id) return;
  if (action === 'approve' && (repair.status !== 'pending' || repair.evidence !== 'finish_gate_passed')) return;
  if (action === 'approve' && sourceDirty()) return tell('请先保存源码，再应用修复');
  const workId = S.work.id, revision = S.work.rev, proposalId = repair.proposal_id;
  const current = () => S.view === 'app' && S.work?.id === workId && S.work.rev === revision &&
    currentAgentTask()?.id === task.id && currentAgentTask()?.agent_state?.repair?.proposal_id === proposalId;
  S.repairBusy = true;
  renderAgentWorkspace();
  try {
    const updated = await api(`/ai/tasks/${encodeURIComponent(task.id)}/repair/${action}`, 'POST', {base_rev: revision, proposal_id: proposalId});
    if (!current() || updated?.id !== task.id || updated.work_id !== workId) return;
    S.task = updated;
    S.tasks = S.tasks.map(item => item.id === updated.id ? updated : item);
    if (action === 'approve') {
      // A successful decision saved files, but does not resume the model or claim its plan is complete.
      const work = await api('/works/' + encodeURIComponent(workId));
      if (S.view !== 'app' || S.work?.id !== workId || S.work.rev !== revision || currentAgentTask()?.id !== task.id) return;
      S.work = work;
      S.liveDraftRev = work.rev;
      await history();
      if (S.view !== 'app' || S.work?.id !== workId) return;
      render();
      await run(true);
    }
    if (S.view === 'app' && S.work?.id === workId) tell(action === 'approve' ? '修复已应用，可继续完成验收' : '已拒绝，草稿未修改');
  } catch (error) {
    if (!current()) return;
    if (error.status === 409) {
      const updated = await api(`/ai/tasks/${encodeURIComponent(task.id)}`).catch(() => null);
      if (current() && updated?.id === task.id && updated.work_id === workId) {
        S.task = updated;
        S.tasks = S.tasks.map(item => item.id === updated.id ? updated : item);
      }
      tell('修复提案已变化，请重新查看');
    } else throw error;
  } finally {
    S.repairBusy = false;
    if (S.view === 'app') renderAgentWorkspace();
  }
}

function agentContextHtml(state, active) {
  const c = state?.context;
  if (!c || !nonnegativeInt(c.used_tokens) || !nonnegativeInt(c.budget_tokens) || c.budget_tokens === 0) return '';
  const percent = Math.round(c.used_tokens / c.budget_tokens * 100);
  return `<div class="agent-context">
    <div><b>${active ? '本轮' : '上轮'}上下文</b><span class="num">${esc(tokFmt(c.used_tokens) || '0 tok')} / ${esc(tokFmt(c.budget_tokens))}<small>约 ${percent}%</small></span></div>
    <progress aria-label="预估上下文用量" aria-valuetext="预估 ${c.used_tokens} / ${c.budget_tokens} tokens" value="${Math.min(c.used_tokens, c.budget_tokens)}" max="${c.budget_tokens}"></progress>
    <div class="agent-facts"><span>${c.pinned === true ? '✓ Wiki 已固定至' : 'Wiki 未固定至'}${active ? '本轮' : '上轮'}</span>${nonnegativeInt(c.compactions) ? `<span>压缩 ${c.compactions} 次</span>` : ''}${nonnegativeInt(c.deduped_tokens) && c.deduped_tokens > 0 ? `<span>去重约 ${esc(tokFmt(c.deduped_tokens))}</span>` : ''}</div>
  </div>`;
}

function agentChangesHtml(changeset, label) {
  const labels = {checking: '核验中', applied: '已保存', rejected: '未应用', rolled_back: '已回退'};
  if (!changeset || !Object.hasOwn(labels, changeset.status)) return '';
  const actions = {add: '+', edit: '~', remove: '−'};
  const files = Array.isArray(changeset.files) ? changeset.files.filter(f => typeof f?.path === 'string' && Object.hasOwn(actions, f.action)).slice(0, 12) : [];
  return `<div class="agent-changes"><div class="agent-facts"><b>${label ? '改动范围' : '最近修改'}</b><span>${esc(label || labels[changeset.status])}</span>${nonnegativeInt(changeset.base_rev) ? `<span>v${changeset.base_rev}${nonnegativeInt(changeset.revision) ? ' → v' + changeset.revision : ''}</span>` : ''}</div>
    ${files.map(f => `<div class="agent-change"><span aria-label="${{add: '新增', edit: '修改', remove: '删除'}[f.action]}">${actions[f.action]}</span><code>${esc(f.path)}</code></div>`).join('')}
  </div>`;
}

function agentWorkspaceHtml() {
  if (!S.work) return '';
  const t = currentAgentTask(), w = S.work;
  const snapshot = t?.agent_state;
  const wiki = w.project_wiki?.revision === w.rev ? w.project_wiki : snapshot?.project_wiki || w.project_wiki;
  const plan = snapshot?.plan || t?.plan;
  const busy = !!S.pendingMsg || ACTIVE.includes(t?.state);
  const recoverable = !busy && ['failed', 'paused'].includes(t?.state);
  const targetScoped = projectTargets?.usesTargetPublish;
  const green = !targetScoped && w.last_green_rev === w.rev;
  const check = snapshot?.follow_up;
  const followStatus = !targetScoped && t?.state === 'completed' && check?.target?.work_id === w.id && check.target.revision === w.rev ? check.status : '';
  const checking = followStatus === 'pending' && Number.isFinite(check.observe_until) && check.observe_until > Date.now();
  const blocked = followStatus === 'blocked';
  const state = busy ? '制作中' : recoverable ? '待修复' : checking ? '复核中' : blocked ? '待处理' : targetScoped ? projectTargets.proofLabel : green ? '已验证' : '草稿';
  const tone = busy || checking ? 'working' : recoverable || blocked ? 'attention' : green ? 'verified' : 'draft';
  const files = w.spec.js.files;
  const paths = files ? Object.keys(files).sort() : [];
  const tabs = [['plan', '计划'], ['project', '工程'], ['wiki', 'Wiki'], ['recovery', '恢复']];
  let body = '';
  if (S.agentTab === 'project') {
    body = `<div class="agent-facts"><span>v${w.rev}</span><span>${paths.length ? paths.length + ' 个文件' : '单文件应用'}</span><span>${kb(bytes(w.spec.js.source))} KB</span></div>
      <div class="agent-files">${(paths.length ? paths : ['应用源码']).map(path => {
        const meta = wiki?.revision === w.rev && Array.isArray(wiki.files) ? wiki.files.find(f => f.path === path) : null;
        const roles = {code: '代码', source: '代码', script: '代码', notes: '笔记', wiki: 'Wiki', document: '文档', data: '数据', tests: '测试', playtest: '剧本',
          'project notes': '项目笔记', 'runtime manifest': '运行清单', 'behavior regressions': '交互回归', documentation: '文档',
          'rendering and interaction': '界面与交互', 'shared state': '共享状态', 'runtime logic': '应用逻辑'};
        return `<button type="button" id="agentFile-${esc(encodeURIComponent(path))}" class="agent-file" data-act="agentFile" data-path="${esc(paths.length ? path : '')}">${studioIcon('file')}<span>${esc(path)}${meta ? `<small>${esc(roles[meta.role] || meta.role)}${nonnegativeInt(meta.last_changed_round) ? ' · 第 ' + meta.last_changed_round + ' 轮修改' : ''}</small>` : ''}</span><small class="num">${kb(bytes(paths.length ? files[path] : w.spec.js.source))} KB</small>${studioIcon('chevron')}</button>`;
      }).join('')}</div>${agentChangesHtml(snapshot?.changeset)}`;
  } else if (S.agentTab === 'wiki') {
    const docs = Array.isArray(wiki?.documents) ? wiki.documents.filter(d => typeof d?.path === 'string').slice(0, 12) : [];
    const contracts = Array.isArray(wiki?.contracts) ? wiki.contracts.filter(c =>
      ['symbol', 'file', 'store'].includes(c?.kind) && typeof c.from === 'string' && typeof c.to === 'string' && nonnegativeInt(c.line)).slice(0, 24) : [];
    body = `${wiki ? `<div class="agent-wiki-head">${studioIcon('wiki')}<div><b>${esc(wiki.purpose || w.spec.title)}</b><small>Wiki · v${esc(wiki.revision)}${wiki.revision !== w.rev ? ' · 历史快照' : ''}</small></div></div>
      ${docs.length ? `<div class="agent-documents">${docs.map(d => `<button type="button" id="agentFile-${esc(encodeURIComponent(d.path))}" class="agent-file" data-act="agentFile" data-path="${esc(d.path)}"${!Object.hasOwn(files || {}, d.path) ? ' disabled' : ''}>${studioIcon('file')}<span>${esc(d.path)}</span>${studioIcon('chevron')}</button>`).join('')}</div>` : '<p class="small agent-note">暂无项目笔记</p>'}` : `<div class="agent-empty">${studioIcon('wiki')}<span>尚无 Wiki 快照</span></div>`}
      ${contracts.length ? `<details class="agent-contracts"><summary id="agentContractsToggle">${contracts.length} 处文件关联</summary><ul>${contracts.map(c => `<li><span>${esc(c.from)}:${c.line}</span><span aria-hidden="true">→</span><span>${esc(c.to)}${c.kind === 'symbol' && typeof c.symbol === 'string' ? ' · ' + esc(c.symbol) : c.kind === 'store' ? ' · 存储关联' : ''}</span></li>`).join('')}</ul></details>` : ''}
      ${targetScoped ? projectTargets.agentHtml() : ''}${agentContextHtml(snapshot, busy)}`;
  } else if (S.agentTab === 'recovery') {
    body = `<div class="agent-checkpoint">${studioIcon('recovery')}<div><b>${w.last_green_rev ? '已验证版本 v' + w.last_green_rev : '还没有已验证版本'}</b><small>${green ? '当前版本已通过核验' : w.last_green_rev ? '当前草稿 v' + w.rev : '完成制作后保留恢复点'}</small></div></div>
      ${recoverable ? `<p class="agent-error">${esc(friendlyTaskError(t.error))}</p><button type="button" class="btn sm solid" data-act="resumeTask" data-id="${esc(t.id)}">继续修复</button>` : ''}
      <div class="agent-actions">${greenRestoreHtml()}${greenDiffButtonHtml()}</div>
      ${nonnegativeInt(snapshot?.checkpoint?.revision) ? `<div class="agent-note small">已保存 v${snapshot.checkpoint.revision}</div>` : ''}
      <ol class="agent-events">${(Array.isArray(snapshot?.recovery) ? snapshot.recovery.filter(e => e && Object.hasOwn(RECOVERY_LABELS, e.kind)).slice(-12).reverse() : []).map(e => `<li>${studioIcon(e.kind === 'resumed' ? 'check' : 'recovery')}<span>${RECOVERY_LABELS[e.kind]}</span>${nonnegativeInt(e.round) ? `<small class="num">第 ${e.round} 轮</small>` : ''}</li>`).join('') || '<li class="small">暂无恢复记录</li>'}</ol>${agentFollowUpHtml(t)}${agentRepairHtml(t)}`;
  } else {
    body = agentPlanHtml(plan, true) || `<div class="agent-empty">${studioIcon('plan')}<span>${busy ? '正在整理计划' : '还没有制作计划'}</span></div>`;
    if (!targetScoped) { body += agentFollowUpHtml(t); body += agentRepairHtml(t); }
  }
  if (targetScoped && S.agentTab === 'recovery') body = projectTargets.agentHtml();
  const steps = Array.isArray(plan) ? plan.filter(s => typeof s?.title === 'string' && typeof s.verify_case === 'string' && ['pending', 'doing', 'done'].includes(s.status)).slice(0, 6) : [];
  const count = steps.length ? steps.filter(s => s.status === 'done').length + '/' + steps.length : '';
  return `<section class="agent-workspace" aria-label="Agent 制作记录">
    <button type="button" id="agentToggle" class="agent-toggle" data-act="toggleAgent" aria-expanded="${S.agentOpen}" aria-controls="agentWorkspaceBody">
      ${studioIcon('project')}<b>制作记录</b><span class="agent-state ${tone}"><i aria-hidden="true"></i>${state}</span><span class="agent-summary num">${nonnegativeInt(snapshot?.round) ? '第 ' + snapshot.round + ' 轮 · ' : ''}${count ? '计划 ' + count : 'v' + w.rev}</span>${studioIcon('chevron')}
    </button>
    <div id="agentWorkspaceBody"${S.agentOpen ? '' : ' hidden'}>
      <div class="agent-tabs" role="tablist" aria-label="制作记录">${tabs.map(([key, label]) => `<button type="button" id="agentTab-${key}" role="tab" data-act="agentTab" data-tab="${key}" aria-controls="agentPanel" aria-selected="${S.agentTab === key}" tabindex="${S.agentTab === key ? 0 : -1}">${studioIcon(key)}${label}</button>`).join('')}</div>
      <div id="agentPanel" class="agent-panel" role="tabpanel" aria-labelledby="agentTab-${S.agentTab}" tabindex="0">${body}</div>
    </div>
  </section>`;
}

function renderAgentWorkspace() {
  const mount = $('#agentMount');
  if (!mount) return;
  const html = agentWorkspaceHtml();
  if (mount.agentHtml === html) return;
  const focused = mount.contains(document.activeElement) ? document.activeElement?.id : null;
  const scroll = mount.querySelector('.agent-panel')?.scrollTop || 0;
  const contractsOpen = mount.querySelector('.agent-contracts')?.open;
  const repairOpen = mount.querySelector('.agent-repair-details')?.open;
  mount.innerHTML = html;
  mount.agentHtml = html;
  if (focused) (document.getElementById(focused) || document.getElementById('agentTab-' + S.agentTab))?.focus({preventScroll: true});
  const contracts = mount.querySelector('.agent-contracts');
  if (contracts && contractsOpen !== undefined) contracts.open = contractsOpen;
  const repair = mount.querySelector('.agent-repair-details');
  if (repair && repairOpen !== undefined) repair.open = repairOpen;
  const panel = mount.querySelector('.agent-panel');
  if (panel) panel.scrollTop = scroll;
  scheduleRepairExpiry();
}

// Session-only view metadata, never source, prompts, evidence bodies or credentials.
function captureAgentView() {
  if (S.view !== 'app' || !S.work) return;
  const mount = $('#agentMount'), panel = $('#agentPanel');
  try {
    sessionStorage.setItem('note4.agentView', JSON.stringify({owner: S.user?.id || '', work_id: S.work.id, revision: S.work.rev,
      open: S.agentOpen, tab: S.agentTab, pane: S.mobilePane,
      scroll: Math.max(0, Math.min(100000, panel?.scrollTop || 0)),
      focus: mount?.contains(document.activeElement) ? document.activeElement?.id : null,
      contracts: $('.agent-contracts')?.open === true, repair: $('.agent-repair-details')?.open === true}));
  } catch {}
}

function readAgentView() {
  try {
    const saved = JSON.parse(sessionStorage.getItem('note4.agentView'));
    if (saved?.owner === (S.user?.id || '') && saved.work_id === S.work?.id && saved.revision === S.work?.rev &&
        ['plan', 'project', 'wiki', 'recovery'].includes(saved.tab) && ['create', 'preview'].includes(saved.pane)) return saved;
  } catch {}
  return null;
}

function restoreAgentView(saved) {
  if (!saved || S.view !== 'app' || saved.work_id !== S.work?.id || saved.revision !== S.work.rev) return;
  // A person may already be typing while the initial history request is loading.
  const focused = document.activeElement;
  if (focused && focused.tagName !== 'BODY' && focused.tagName !== 'HTML') return;
  const contracts = $('.agent-contracts'), repair = $('.agent-repair-details');
  if (contracts) contracts.open = saved.contracts === true;
  if (repair) repair.open = saved.repair === true;
  // Closed disclosures shrink the scroll range. Expand them before setting the offset.
  const panel = $('#agentPanel');
  if (panel && Number.isFinite(saved.scroll)) panel.scrollTop = Math.max(0, Math.min(saved.scroll, 100000));
  const target = typeof saved.focus === 'string' ? document.getElementById(saved.focus) : null;
  if (S.agentOpen && target && $('#agentMount')?.contains(target) && !target.disabled) target.focus({preventScroll: true});
}

function scheduleRepairExpiry() {
  clearTimeout(repairExpiryTimer);
  const task = currentAgentTask(), repair = task?.agent_state?.repair;
  if (S.view !== 'app' || !repair || !['guidance', 'pending'].includes(repair.status) ||
      repair.target?.work_id !== S.work?.id || repair.target?.revision !== S.work.rev ||
      !Number.isFinite(repair.expires_at) || repair.expires_at <= Date.now()) return;
  const workId = S.work.id, proposalId = repair.proposal_id;
  repairExpiryTimer = setTimeout(() => {
    if (S.work?.id === workId && currentAgentTask()?.agent_state?.repair?.proposal_id === proposalId) renderAgentWorkspace();
  }, Math.min(repair.expires_at - Date.now(), 2147483647));
}

// Switch only visibility: keep the VM, unsent prompt, editor and scroll positions alive.
function setWorkspacePane(pane) {
  if (!['create', 'preview'].includes(pane)) return;
  S.mobilePane = pane;
  const workspace = $('.workspace');
  if (workspace) workspace.dataset.mobilePane = pane;
  $$('[data-act="workspacePane"]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.pane === pane)));
}

function renderTimelineHtml() {
  const doneTasks = S.tasks.filter(t => t.id !== S.task?.id || !ACTIVE.includes(t.state));
  const busy = ACTIVE.includes(S.task?.state) || !!S.pendingMsg;
  if (!doneTasks.length && !S.pendingMsg) {
    return '';
  }
  const latestDone = doneTasks.at(-1);
  const items = doneTasks.slice(-12).map(t => {
    const ok = t.state === 'completed';
    const isLatestRecoverable = t === latestDone && !busy && ['failed', 'paused'].includes(t.state) && t.id !== S.task?.id;
    const didChange = t.actual_rev && t.actual_rev !== t.base_rev;
    const tok = tokFmt(t.tokens);
    const meta = [didChange ? `v${t.actual_rev}` : '', tok, ago(t.created_at)].filter(Boolean).join(' · ');
    const answerHtml = t.reply
      ? renderReplyHtml(t.reply)
      : ok
        ? '已完成修改并通过核验。'
        : t.error
          ? esc('未完成：' + friendlyTaskError(t.error))
          : '已停止';
    return `<div class="chat-turn${!ok && t.state !== 'cancelled' ? ' err-turn' : ''}">
      <div class="chat-q">${esc(t.message)}</div>
      <div class="chat-a">${answerHtml}</div>
      <div class="chat-foot">
        <span class="num">${esc(meta)}</span>
        <span style="display:inline-flex;gap:10px;align-items:center">
          ${isLatestRecoverable ? `<button type="button" class="link under" data-act="resumeTask" data-id="${esc(t.id)}">继续修复</button>` : ''}
          ${didChange && t.actual_rev !== S.work.rev ? `<button type="button" class="link under" data-act="restore" data-rev="${t.actual_rev}">恢复到 v${t.actual_rev}</button>` : ''}
        </span>
      </div>
    </div>`;
  });
  if (S.pendingMsg) {
    items.push(`<div class="chat-turn pending-turn">
      <div class="chat-q">${esc(S.pendingMsg)}</div>
      <div class="chat-a">正在发送请求...</div>
    </div>`);
  }
  const header = doneTasks.length >= 2 && !busy
    ? `<div class="chat-bar"><span class="small num">对话记录（${doneTasks.length} 轮）</span><button type="button" class="link" data-act="resetContext">新开对话</button></div>`
    : '';
  return `${header}<div class="chat-list">${items.join('')}</div>`;
}

function renderStream() {
  renderAgentWorkspace();
  const el = $('#stream'), t = S.task;
  if (!el) return;
  if (S.pendingMsg && (!t || !ACTIVE.includes(t.state))) {
    el.innerHTML = `<div class="stream-card"><div class="phases"><span class="now"><span class="dot"></span>AI 思考中</span><span class="timer num">0.0s</span></div><div style="font-size:13px">正在连接 AI...</div></div>`;
    return;
  }
  if (!t || t.work_id !== S.work?.id) { el.innerHTML = ''; return; }
  const list = parseSteps(t), active = ACTIVE.includes(t.state), done = t.state === 'completed';
  if (!active && done && S.tasks.some(x => x.id === t.id)) { el.innerHTML = ''; return; }
  const planOpen = el.querySelector('.agent-plan')?.open;
  const plan = S.agentOpen ? '' : agentPlanHtml(t.agent_state?.plan || t.plan);

  const isCodeWork = list.length > 0 || !!t.live_tool;
  const liveToolPhase = t.live_tool ? (STEPS[t.live_tool]?.[0] ?? '编写代码') : null;
  const cur = active ? PHASES.indexOf(liveToolPhase ?? list.at(-1)?.phase ?? '理解需求') : -1;

  let lineHtml = '';
  if (active) {
    if (S.cancelling) {
      lineHtml = '正在停止...';
    } else if (t.live_reply && !t.live_tool) {
      lineHtml = `<div class="stream-live">${renderReplyHtml(t.live_reply)}</div>`;
    } else if (t.live_tool) {
      const toolLabel = STEPS[t.live_tool]?.[1] ?? t.live_tool;
      const sz = t.live_bytes > 200 ? `（${kb(t.live_bytes)} KB）` : '';
      lineHtml = esc(`正在${toolLabel}${sz}...`);
    } else {
      lineHtml = esc(list.at(-1)?.text ?? (t.state === 'queued' ? '排队中...' : '正在思考...'));
    }
  } else if (done) {
    lineHtml = renderReplyHtml(t.reply || (isCodeWork ? '已完成制作，右侧预览已更新。' : '已回复。'));
  } else if (t.state === 'cancelled') {
    lineHtml = '已停止';
  } else if (t.state === 'unconfigured') {
    lineHtml = '请先登录个人 DeepSeek 账号或配置模型接口';
  } else {
    lineHtml = esc((t.state === 'paused' ? '已暂停：' : '请求未完成：') + friendlyTaskError(t.error));
  }

  const sec = Math.max(0, ((t.completed_at || Date.now()) - (t.created_at || Date.now())) / 1000).toFixed(1);
  const tok = tokFmt(t.tokens);

  if (!isCodeWork) {
    const bCls = done ? 'done' : active ? 'now' : '';
    const bLbl = done ? '已回复' : active ? 'AI 回复中' : t.state === 'cancelled' ? '已停止' : t.state === 'paused' ? '已暂停' : '未完成';
    el.innerHTML = `<div class="stream-card ${['failed', 'unconfigured'].includes(t.state) ? 'err-card' : ''}">
      <div class="phases">
        <span class="${bCls}"><span class="dot"></span>${bLbl}</span>
        <span class="timer num" id="taskTimer">${sec}s</span>
        ${tok ? `<span class="small num">${esc(tok)}</span>` : ''}
      </div>
      ${plan}
      <div style="font-size:13px">${lineHtml}</div>
      ${['failed', 'paused'].includes(t.state) ? `<div style="display:flex;gap:8px;align-items:center"><button type="button" class="btn sm soft" data-act="resume">重试</button><button type="button" class="link" data-act="resetContext">新开对话</button></div>` : ''}
      ${t.state === 'unconfigured' ? `<div><button type="button" class="btn sm solid" data-act="voiceCred">登录 DeepSeek</button></div>` : ''}
    </div>`;
    if (planOpen && plan) el.querySelector('.agent-plan').open = true;
    return;
  }

  el.innerHTML = `<div class="stream-card ${['failed', 'unconfigured'].includes(t.state) ? 'err-card' : ''}">
    <div class="phases">
      ${PHASES.map((p, i) => `<span class="${done || i < cur ? 'done' : i === cur ? 'now' : ''}"><span class="dot"></span>${p}</span>`).join('')}
      <span class="timer num" id="taskTimer">${sec}s</span>
      ${tok ? `<span class="small num">${esc(tok)}</span>` : ''}
      <button type="button" class="link under" data-act="toggleSteps">${S.openSteps ? '收起' : `明细 (${list.length})`}</button>
    </div>
    ${plan}
    <div style="font-size:13px">${lineHtml}</div>
    ${active && S.liveDraftRev > (t.base_rev ?? 0) ? `<div class="small" style="color:var(--ok)">草稿 v${S.liveDraftRev} 已同步到右侧预览屏</div>` : ''}
    ${S.openSteps ? `<ol class="steps-log">${list.map(s => `<li${s.bad ? ' style="color:var(--bad)"' : ''}>${esc(s.phase)} · ${esc(s.text)}</li>`).join('') || '<li>等待开始...</li>'}</ol>` : ''}
    ${['failed', 'paused'].includes(t.state) ? `<div style="display:flex;gap:8px;align-items:center"><button type="button" class="btn sm soft" data-act="resume">继续修复</button><button type="button" class="link" data-act="resetContext">新开对话</button></div>` : ''}
    ${t.state === 'unconfigured' ? `<div><button type="button" class="btn sm solid" data-act="voiceCred">登录 DeepSeek</button></div>` : ''}
  </div>`;
  if (planOpen && plan) el.querySelector('.agent-plan').open = true;
}

function renderInspectorBody() {
  const box = $('#inspectorBody');
  if (!box || !S.work) return;
  const tab = S.inspectorTab, j = S.work.spec.js;

  if (tab === 'code') {
    if (S.work.spec.unified_project) {
      const model = JSON.stringify(S.work.spec.unified_project, null, 2);
      const draft = $('#unifiedSource')?.value;
      box.innerHTML = `<div class="setting-row"><span>统一模型</span><button type="button" class="btn sm soft" data-act="saveUnifiedProject">保存模型</button></div>
        <textarea id="unifiedSource" class="code-ed" spellcheck="false" maxlength="65536" aria-label="统一工程模型">${esc(model)}</textarea>
        <details><summary>NOTE4 生成源码 · 只读</summary><textarea id="source" class="code-ed" readonly aria-label="NOTE4 生成源码">${esc(j.source)}</textarea></details>
        <div class="project-bundle-actions"><button type="button" class="btn sm soft" data-act="chooseProjectBundle">导入工程</button></div>`;
      if (draft !== undefined && typeof render.unifiedSeen === 'string' && draft !== render.unifiedSeen) $('#unifiedSource').value = draft;
      return;
    }
    const files = j.files;
    const path = files && Object.hasOwn(files, S.inspectorFile) ? S.inspectorFile : '';
    const filePicker = files ? `<label class="virtual-picker">虚拟文件
      <select id="virtualFile">
        <option value="">生成源码 · ${bytes(j.source)} B</option>
        ${Object.keys(files).sort().map(name => `<option value="${esc(name)}"${name === path ? ' selected' : ''}>${esc(name)} · ${bytes(files[name])} B</option>`).join('')}
      </select></label>` : '';
    box.innerHTML = `<div class="setting-row">
      <span class="small num">代码大小 ${kb(bytes(j.source))} / 64 KB（ES5）</span>
      ${files ? '<span class="small">只读</span>' : '<button type="button" class="btn sm soft" data-act="saveSource">保存并运行</button>'}
    </div>
    ${filePicker}
    <div class="project-bundle-actions">${greenDiffButtonHtml()}
      <button type="button" class="btn sm soft" data-act="sdkCompatibility">SDK 兼容</button>
      ${files ? '<button type="button" class="btn sm soft" data-act="exportProjectBundle">导出工程</button>' : ''}
      <button type="button" class="btn sm soft" data-act="chooseProjectBundle">导入工程</button>
    </div>
    <textarea id="source" class="code-ed" spellcheck="false" aria-label="${files ? '源码预览' : '应用源码'}" ${files ? 'readonly' : ''}>\n${esc(path ? files[path] : j.source)}</textarea>`;
    return;
  }

  if (tab === 'rev') {
    const byRev = new Map(S.tasks.filter(t => t.actual_rev && t.actual_rev !== t.base_rev).map(t => [t.actual_rev, t.message]));
    box.innerHTML = greenRestoreHtml() + greenDiffButtonHtml() + (S.revisions.length ? S.revisions.map((r, i) => `<div class="kv-row">
      <div style="min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
        <b class="num">v${r.rev}</b> · ${esc(byRev.get(r.rev) ?? (r.rev === 1 ? '初始版本' : '手动修改'))}
      </div>
      ${i === 0 ? '<span class="small">当前</span>' : `<button type="button" class="link under" data-act="restore" data-rev="${r.rev}">恢复</button>`}
    </div>`).join('') : `<p class="small">暂无更多历史版本</p>`);
    return;
  }

  const entries = Object.entries(S.store);
  const used = entries.reduce((n, [k, v]) => n + bytes(k) + bytes(v), 0);
  box.innerHTML = `<div class="setting-row">
    <span class="small num">本地记忆 ${kb(used)} / 256 KB · 请求 ${S.netLogs.length} 条</span>
    <button type="button" class="link under" data-act="restart">清空重跑</button>
  </div>
  ${entries.map(([k, v]) => `<div class="kv-row"><span class="mono">${esc(k)}</span><span class="mono small" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:68%">${esc(v)}</span></div>`).join('') || '<p class="small">操作按键后，应用保存的本地数据会显示在这里。</p>'}
  ${S.netLogs.slice(0, 6).map(n => `<div class="kv-row"><span class="mono num">${esc(n.method)} ${n.status || '离线'}</span><span class="mono small" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin:0 8px" title="${esc(n.url)}">${esc(n.url)}</span><span class="small num">${n.ms}ms</span></div>`).join('')}`;
}

function greenRestoreHtml() {
  const rev = S.work?.last_green_rev;
  if (!Number.isSafeInteger(rev) || rev < 1 || rev === S.work.rev || S.pendingMsg || ACTIVE.includes(S.task?.state)) return '';
  return `<button type="button" class="btn sm soft" data-act="restore" data-rev="last_green">恢复已验证版本 v${rev}</button>`;
}

function greenDiffButtonHtml() {
  const work = S.work;
  return work?.spec.js?.files && Number.isSafeInteger(work.last_green_rev) && work.last_green_rev > 0
    ? '<button type="button" class="btn sm soft" data-act="greenDiff">对比绿灯</button>' : '';
}

function greenDiffHtml(diff) {
  if (!diff.changed) return '<p class="small">虚拟文件与绿灯版本一致。</p>';
  const {added, removed, modified, linesAdded, linesRemoved} = diff.summary;
  const statuses = {added: '新增', removed: '删除', modified: '修改'};
  return `<p class="small">新增 ${added} · 删除 ${removed} · 修改 ${modified} · +${linesAdded}/−${linesRemoved} 行</p>
    ${diff.files.filter(file => file.status !== 'unchanged').map(file => `<details class="green-diff-file">
      <summary>${esc(file.path)} · ${statuses[file.status]} · +${file.linesAdded}/−${file.linesRemoved}</summary>
      <pre>${esc(file.previewLines.join('\n'))}</pre>
    </details>`).join('')}`;
}

async function exportProjectBundle() {
  const work = S.work;
  if (!work?.spec.js?.files) return;
  const {bundle, revision} = await api('/works/' + encodeURIComponent(work.id) + '/project-bundle');
  if (S.work?.id !== work.id || S.work.rev !== revision) throw Error('作品已更新，请重新导出');
  const url = URL.createObjectURL(new Blob([bundle], {type: 'application/json'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = work.id + '.note4proj.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function importProjectBundle(input) {
  if (!input) return;
  const view = S.view, workId = S.work?.id;
  let payload;
  if (typeof input === 'string') {
    const typed = typedShareReference(input, location.origin);
    if (typed?.kind === 'declarative') return openWishImport(typed.ref);
    if (typed?.kind === 'project') {
      const {bundle} = await api(new URL(typed.ref.link).pathname.slice('/api'.length));
      if (S.view !== view || S.work?.id !== workId) return;
      try { payload = {bundle: typeof bundle === 'string' ? JSON.parse(bundle) : bundle}; }
      catch { throw Error('工程链接不是有效的工程文件'); }
    } else payload = {source: input};
  }
  else {
    const {name = '', size} = input;
    if (/\.zxa$/i.test(name)) return targetPackageImporter?.open(input);
    if (size > 1024 * 1024) throw Error('工程文件过大（上限 1 MB）');
    const title = name.replace(/\.(nd4a|js)$/i, '');
    if (/\.nd4a$/i.test(name)) {
      if (size > 73740) throw Error('ND4A 文件过大或包含资源');
      const bytes = new Uint8Array(await input.arrayBuffer());
      let raw = '';
      for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
      payload = {nd4a: btoa(raw), title};
    } else {
      let raw;
      try { raw = await input.text(); }
      catch { throw Error('无法读取工程文件'); }
      if (/\.js$/i.test(name)) payload = {source: raw, title};
      else {
        try { payload = {bundle: JSON.parse(raw)}; }
        catch { throw Error('工程文件不是有效的 JSON'); }
      }
    }
  }
  if (S.view !== view || S.work?.id !== workId) return;
  await studioEcosystem().open('project', payload);
}

function playtestCaseIds(work) {
  try {
    const {cases} = JSON.parse(work?.spec?.js?.files?.['tests/playtest.json']);
    return Array.isArray(cases) ? [...new Set(cases.map(test => test?.id)
      .filter(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id)))].slice(0, 8) : [];
  } catch { return []; }
}

function playtestDirtyStyle(rect) {
  if (!rect) return '';
  const {x, y, w, h} = rect;
  if (![x, y, w, h].every(Number.isInteger) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 400 || y + h > 300) return '';
  return `left:${x / 4}%;top:${y / 3}%;width:${w / 4}%;height:${h / 3}%`;
}

function currentPlaytest() {
  const replay = S.playtest;
  return replay?.workId === S.work?.id && replay?.revision === S.work?.rev ? replay : null;
}

const MAX_RECORDED_STEPS = 32;
function currentRecording() {
  const record = S.recording;
  return S.view === 'app' && record?.workId === S.work?.id && record?.revision === S.work?.rev ? record : null;
}

function voiceSimulationBlocked() {
  return !!(S.recording?.active || S.recording?.stopping);
}

function syncRecorderVoice() {
  const disabled = voiceSimulationBlocked();
  for (const selector of ['[data-act="toggleSimText"]', '#voiceSimInput', '#voiceSimForm button[type="submit"]']) {
    const control = $(selector);
    if (control) control.disabled = disabled;
  }
}

function recordPreviewInput(step, execute) {
  const record = currentRecording();
  if (!record?.active) return execute();
  if (!record.ready || record.steps.length >= MAX_RECORDED_STEPS) return 0;
  const code = execute();
  if (code === 0 && !vm.oob().count) {
    let changed = false;
    if (vm.dirty()) {
      const pixels = vm.pixels(false), previous = record.submittedPixels;
      changed = !previous || pixels.some((pixel, index) => pixel !== previous[index]);
      record.submittedPixels = pixels;
    }
    record.steps.push({...step, expect: {changed}});
    drawRecorder();
  } else {
    record.ready = false;
  }
  return code;
}

function recorderHtml(record) {
  const count = record?.steps.length ?? 0;
  return `<div class="recorder-controls">
    <button type="button" class="btn sm" data-act="toggleRecording" aria-pressed="${!!record?.active}">${record?.active ? '停止录制' : '录制剧本'}</button>
    <button type="button" class="btn sm" data-act="generateRecording"${count ? '' : ' disabled'}>生成用例</button>
    <span class="small">${count}/${MAX_RECORDED_STEPS} 步</span>
    </div>${record?.active ? '<p class="small">从空存档开始，录制时暂停联网和定时刷新；画面可点按、拖动。退格撤销，Shift + 回车模拟长按。</p>' : ''}`;
}

function drawRecorder() {
  const panel = $('#recorderMount');
  if (panel) panel.innerHTML = recorderHtml(currentRecording());
  syncRecorderVoice();
}

async function stopRecording(record) {
  record.active = false;
  record.ready = false;
  record.stopping = true;
  drawRecorder();
  await run(true);
}

async function discardActiveRecording() {
  const record = currentRecording();
  if (!record?.active) return;
  try {
    await stopRecording(record);
  } finally {
    if (S.recording === record) {
      S.recording = null;
      drawRecorder();
    }
  }
}

function playtestTouchInput(start, end) {
  return Math.hypot(end.x - start.x, end.y - start.y) >= 12
    ? {type: 'touch', gesture: 'drag', ...start, end_x: end.x, end_y: end.y}
    : {type: 'touch', gesture: 'tap', ...start};
}

function playtestPoint(event, canvas) {
  const {left, top, width, height} = canvas.getBoundingClientRect();
  if (!width || !height) return null;
  return {x: Math.max(0, Math.min(399, Math.floor((event.clientX - left) * 400 / width))),
    y: Math.max(0, Math.min(299, Math.floor((event.clientY - top) * 300 / height)))};
}

function playtestResultsHtml(replay) {
  if (!replay) return '';
  if (replay.pending) return '<p>正在回放…</p>';
  if (replay.error) return `<p role="alert">${esc(replay.error)}</p>`;
  const {steps, einkSummary: ink, failed_step, ok, error} = replay.result;
  const classes = {idle: '无变化', partial: '局刷候选', full: '全刷候选'};
  const state = steps[replay.selected]?.state;
  const stateText = state && typeof state === 'object' && !Array.isArray(state)
    ? Object.entries(state).slice(0, 12).map(([key, value]) => key.slice(0, 40) + '=' +
      (typeof value === 'string' ? value : JSON.stringify(value) ?? '').slice(0, 65)).join(' · ')
    : typeof state === 'string' ? state.slice(0, 300) : '';
  return `<p>${ok ? '回放通过' : `第 ${failed_step} 步失败：${esc(error)}`}</p>
    <p>局刷 ${ink.partialCount} · 全刷 ${ink.fullCount} · 残影风险：${ink.ghostingRisk ? '偏高' : '低'} · 墨水屏评分 ${ink.einkScore}/100</p>
    <p class="small">基于帧差估算；标框为回放坐标，不是当前预览帧的实机刷新区域。</p>
    ${ink.coachingHints.length ? `<p>优化提示：${ink.coachingHints.map(esc).join(' ')}</p>` : ''}
    <ol class="playtest-steps">${steps.map((step, index) => `<li><button type="button" class="btn sm" data-act="playtestStep" data-index="${index}" aria-pressed="${replay.selected === index}">${esc(classes[step.eink?.refreshClass] ?? '通过')} · ${Number((100 * (step.eink?.changedPixelRatio ?? 0)).toFixed(1))}%</button></li>`).join('')}</ol>
    ${stateText ? `<p class="small">第 ${replay.selected + 1} 步状态：${esc(stateText)}</p>` : ''}`;
}

function drawPlaytest() {
  const replay = currentPlaytest();
  const panel = $('#playtestResults'), overlay = $('#playtestDirty'), run = $('#playtestRun');
  if (panel) panel.innerHTML = playtestResultsHtml(replay);
  if (run) run.disabled = !!replay?.pending;
  if (overlay) {
    overlay.style.cssText = playtestDirtyStyle(replay?.result?.steps[replay.selected]?.eink?.dirtyRect);
    overlay.hidden = !overlay.style.cssText;
  }
}

async function replayPlaytest() {
  const work = S.work, caseId = $('#playtestCase')?.value;
  if (!work || currentPlaytest()?.pending || !playtestCaseIds(work).includes(caseId)) return;
  const replay = S.playtest = {workId: work.id, revision: work.rev, caseId, pending: true};
  drawPlaytest();
  try {
    const result = await api(`/works/${encodeURIComponent(work.id)}/playtest`, 'POST', {base_rev: work.rev, case_id: caseId});
    if (result.revision !== replay.revision) throw Error('回放版本已更新，请重新运行');
    replay.result = result;
    const failingIndex = result.steps.findIndex(step => step.index === result.failed_step);
    replay.selected = failingIndex >= 0 ? failingIndex : result.steps.findIndex(step => step.eink?.dirtyRect);
  } catch (error) {
    replay.error = error.message;
  } finally {
    replay.pending = false;
    if (currentPlaytest() === replay) drawPlaytest();
  }
}

function appHtml() {
  const w = S.work, j = w.spec.js, busy = ACTIVE.includes(S.task?.state);
  const tpl = templateMeta(j.gallery);
  const isRelay = S.relay?.enabled || resolveConnMode(j, tpl) === 'relay';
  const suggestions = nextSuggestions();
  const playtests = playtestCaseIds(w), replay = currentPlaytest();
  const recording = currentRecording();
  const disableVoice = voiceSimulationBlocked() ? ' disabled' : '';
  const dirtyStyle = playtestDirtyStyle(replay?.result?.steps[replay.selected]?.eink?.dirtyRect);

  return `<main class="shell">
    ${topbarHtml()}
    <div class="workspace-switch" aria-label="工作区视图">
      <div class="seg">${[['create', '制作', 'plan'], ['preview', '预览', 'screen']].map(([pane, label, icon]) => `<button type="button" data-act="workspacePane" data-pane="${pane}" aria-pressed="${S.mobilePane === pane}" aria-controls="${pane === 'create' ? 'creationPane' : 'previewPane'}">${studioIcon(icon)}${label}</button>`).join('')}</div><span class="small num">v${w.rev}</span>
    </div>
    <div class="workspace" data-mobile-pane="${S.mobilePane}">
      <div class="ws-left" id="creationPane" role="region" aria-label="应用制作">
        <div class="app-head">
          <input class="title-input" id="title" aria-label="应用名称" value="${esc(w.spec.title)}" maxlength="100">
          <button type="button" class="btn solid" id="pushBtn" data-act="push">发布到设备</button>
        </div>
        ${w.lineage ? lineageHtml(w.lineage) : ''}

        <div id="connBar">${dataBarHtml()}</div>

        <div id="agentMount">${agentWorkspaceHtml()}</div>

        <section class="chat-box">
          <div id="timelineMount">${renderTimelineHtml()}</div>
          <div id="stream"></div>
          <div class="green-restore">${greenRestoreHtml()}</div>
          <form data-form="change" class="composer">
            <textarea id="prompt" rows="2" aria-label="向 AI 提问或描述想怎么改这个应用" placeholder="${busy ? '正在制作…' : '想改哪里？'}" ${busy ? 'disabled' : ''}></textarea>
            <div class="composer-foot">
              <span class="small" style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap">
                ${S.aiCred?.configured
                  ? `<span class="dot on"></span>个人 · ${esc(S.aiCred.model || 'deepseek-flash')}<button type="button" class="link under" data-act="voiceCred">切换模型</button>`
                  : S.config?.model?.status === 'CONFIGURED'
                    ? `<span class="dot warn"></span>限量公益通道<button type="button" class="link under" data-act="voiceCred">登录个人账号</button>`
                    : `<span class="dot warn"></span><button type="button" class="link under" data-act="voiceCred">请先登录 DeepSeek</button>`}
              </span>
              ${busy
                ? `<button type="button" class="btn sm" data-act="cancel"${S.cancelling ? ' disabled' : ''}>${S.cancelling ? '正在停止...' : '停止'}</button>`
                : '<button class="btn sm solid">发送</button>'}
            </div>
          </form>
          ${!busy && suggestions.length ? `<div class="prompt-chips">${suggestions.map(text => `<button type="button" class="chip" data-act="suggest" data-prompt="${esc(text)}">${esc(text)}</button>`).join('')}</div>` : ''}
        </section>
      </div>

      <div class="ws-right" id="previewPane" role="region" aria-label="设备预览">
        <div class="mobile-preview-head"><b>${esc(w.spec.title)}</b><button type="button" class="btn solid" id="previewPushBtn" data-act="push">发布到设备</button></div>
        <div id="targetToolbarMount"></div>
        <div id="targetFrameMount" class="target-preview-grid" hidden></div>
        <div id="legacyPreview">
        <div class="bezel">
          <div class="screen-well">
            <div class="playtest-surface">
              <canvas id="screen" class="eink preview-touch" width="400" height="300" aria-label="设备实时预览"></canvas>
              <span id="adapterState" class="adapter-state" role="status" hidden><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><path d="M3 8a14 14 0 0 1 18 0M6 12a9 9 0 0 1 12 0M9 16a4 4 0 0 1 6 0m-3 4h.01M3 3l18 18"/></svg></span>
              <div id="playtestDirty" class="playtest-dirty" aria-hidden="true" ${dirtyStyle ? `style="${dirtyStyle}"` : 'hidden'}></div>
            </div>
          </div>
          <div class="hw-bar">
            <span id="simLed" class="sim-led" data-mode="off" title="状态灯：待机熄灭"></span>
            <button type="button" class="hw-key" data-key="up">上</button>
            <button type="button" class="hw-key hw-ok" id="hwOkBtn" data-hw-ok="1" title="${j.voice?.mode && j.voice.mode !== 'off' ? '单击确认 · 按住说话 · 双击免提长录' : '确认键'}"><span class="hw-ok-lbl">确定</span><span class="hw-ok-fill"></span></button>
            <button type="button" class="hw-key" data-key="down">下</button>
            ${j.wave ? '<button type="button" class="hw-key" data-key="wave">挥手</button>' : ''}
            <span class="spacer"></span>
            <button type="button" class="hw-restart" data-act="restart">重置</button>
          </div>
          ${j.voice && j.voice.mode && j.voice.mode !== 'off' ? `<div class="hw-voice-strip" id="hwVoiceStrip" data-state="idle">
            <span class="hw-voice-left">
              <span class="mic-bars" hidden><i></i><i></i><i></i><i></i><i></i></span>
              <span class="hw-voice-txt">${esc(simHwVoice.idleHint(j.voice.mode))}</span>
            </span>
            <button type="button" class="hw-voice-btn" data-act="hwVoiceCancel" hidden>取消</button>
            <button type="button" class="hw-voice-btn" data-act="toggleSimText"${disableVoice}>${S.simTextOpen ? '收起打字' : '打字模拟'}</button>
          </div>
          ${S.simTextOpen ? `<form class="voice-sim-bar" id="voiceSimForm">
            <input id="voiceSimInput" type="text" placeholder="没开麦时可在此打字模拟语音指令…" autocomplete="off"${disableVoice}>
            <button type="submit" class="btn sm solid"${disableVoice}>发送</button>
          </form>` : ''}` : ''}
        </div>

        </div>
        <div id="targetStatusMount"></div>
        <div class="err-box" id="errBox" hidden>
          <pre id="log"></pre>
          <button type="button" class="btn sm solid" data-act="fixError">让 AI 修复</button>
        </div>

        <div class="quiet-panel">
          ${j.files ? `<details${replay || recording ? ' open' : ''}>
            <summary>回放 Playtest</summary>
            <div class="quiet-body">
              ${playtests.length ? `<select id="playtestCase" aria-label="回放用例">${playtests.map(id => `<option${replay?.caseId === id ? ' selected' : ''}>${esc(id)}</option>`).join('')}</select>
              <button type="button" id="playtestRun" class="btn sm" data-act="replayPlaytest"${replay?.pending ? ' disabled' : ''}>运行</button>` : ''}
              <div id="recorderMount">${recorderHtml(recording)}</div>
              <div id="playtestResults" aria-live="polite">${playtestResultsHtml(replay)}</div>
            </div></details>` : ''}
          <details id="detSettings"${w.spec.unified_project ? ' hidden' : ''}${S.openDet.settings ? ' open' : ''}>
            <summary>应用设置</summary>
            <div class="quiet-body">
              <div class="setting-row"><span>兼容与联网</span><div class="ecosystem-links">
                <button type="button" class="btn sm soft" data-act="sdkCompatibility">SDK 兼容</button>
                <button type="button" class="btn sm soft" data-act="adapterDiagnostics">联网接口</button>
              </div></div>
              <div class="setting-row">
                <span>刷新模式</span>
                <div class="seg">
                  ${[['fast', '快刷'], ['gray', '原灰阶'], ['tuned', '调优灰阶'], ['flash', '全刷'], ['clear', '16灰']].map(([v, t]) => `<button type="button" data-act="refresh" data-v="${v}" aria-pressed="${j.refresh === v}">${t}</button>`).join('')}
                </div>
              </div>
              <div class="setting-row">
                <span>文字字体</span>
                <div class="seg">
                  ${[['auto', '跟随设计'], ['sans', '现代黑体'], ['serif', '书卷宋体'], ['pixel', '经典像素']].map(([v, t]) => `<button type="button" data-act="appFont" data-v="${v}" aria-pressed="${(j.font || 'auto') === v}">${t}</button>`).join('')}
                </div>
              </div>
              <div class="setting-row">
                <span>隔空挥手</span>
                <div class="seg">
                  <button type="button" data-act="wave" data-v="1" aria-pressed="${!!j.wave}">开启</button>
                  <button type="button" data-act="wave" data-v="" aria-pressed="${!j.wave}">关闭</button>
                </div>
              </div>
              <div class="setting-row">
                <span>语音+Agent组件</span>
                <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                  <div class="seg">
                    ${[['off', '关'], ['ptt', '按住短录'], ['long', '锁存长录'], ['both', '短长双模']].map(([v, t]) => `<button type="button" data-act="voiceMode" data-v="${v}" aria-pressed="${(j.voice?.mode || 'off') === v}">${t}</button>`).join('')}
                  </div>
                  ${!(/\b(?:voice|agent\.config)\s*\(/.test(stripKit(j.source))) ? `<button type="button" class="btn sm soft" data-act="agentWireVoice">AI 生成工具</button>` : ''}
                </div>
              </div>
              ${j.voice?.mode && j.voice.mode !== 'off' ? `<div class="setting-row">
                <span>看板播报音色</span>
                <div class="seg">
                  ${[['stella', '女声默认'], ['tide', '男声播报'], ['off', '仅提示音']].map(([v, t]) => `<button type="button" data-act="voiceTts" data-v="${v}" aria-pressed="${(j.voice?.tts || 'stella') === v}">${t}</button>`).join('')}
                </div>
              </div>` : ''}
              ${j.gallery === 'photo' ? `<div class="setting-row"><span>随机相册图片</span><button type="button" class="btn sm soft" data-act="shuffle">换一批</button></div>` : ''}
              <div class="setting-row">
                <span>电脑数据推送</span>
                <button type="button" class="btn sm soft" data-act="relayOpen">${isRelay ? '获取推送文档' : '开启推送通道'}</button>
              </div>
              <div class="setting-row">
                <span class="small num">v${w.rev} · ${kb(bytes(j.source))} KB · <span id="written"></span></span>
                <button type="button" class="del" data-act="del" data-id="${esc(w.id)}">删除应用</button>
              </div>
            </div>
          </details>

          <details id="detCode"${S.openDet.code ? ' open' : ''}>
            <summary>源码、历史与运行状态</summary>
            <div class="quiet-body">
              <div class="clip-tabs" id="inspectorTabs" role="tablist">
                <button type="button" class="clip-tab" role="tab" data-act="inspTab" data-tab="code" aria-selected="${S.inspectorTab === 'code'}">源码</button>
                <button type="button" class="clip-tab" role="tab" data-act="inspTab" data-tab="rev" aria-selected="${S.inspectorTab === 'rev'}">历史 (${S.revisions.length})</button>
                <button type="button" class="clip-tab" role="tab" data-act="inspTab" data-tab="state" aria-selected="${S.inspectorTab === 'state'}">运行状态</button>
              </div>
              <div id="inspectorBody" style="display:flex;flex-direction:column;gap:8px"></div>
            </div>
          </details>
        </div>
      </div>
    </div>
  </main>`;
}

function renderLive() {
  if (S.view !== 'app' || !S.work) return;
  const aiBusy = ACTIVE.includes(S.task?.state) && S.task.work_id === S.work.id;
  const errBox = $('#errBox'), log = $('#log');
  if (errBox && log) {
    errBox.hidden = !S.error || aiBusy;
    log.textContent = S.error;
  }
  if (S.inspectorTab !== 'code') renderInspectorBody();
  const adapterState = $('#adapterState');
  if (adapterState) {
    adapterState.hidden = !S.adapterState;
    adapterState.title = ({stale: '显示上次成功的数据', expired: '数据已过期', denied: '接口请求被拒绝', unavailable: '暂无可用数据'})[S.adapterState] || '接口不可用';
    adapterState.setAttribute('aria-label', adapterState.title);
  }

  const on = recall('written')?.[S.work.id], dv = device(), pub = dv?.published?.work_id === S.work.id ? dv.published : null;
  const writtenEl = $('#written');
  if (writtenEl) {
    writtenEl.textContent = S.config.dev_mode && (usb.device || !dv?.wifi)
      ? (on ? `浏览器写入记录 v${on}` : '未确认设备版本')
      : !dv?.wifi
        ? '未绑定设备'
        : !pub
          ? '未发布'
          : ['failed', 'cancelled'].includes(pub.state)
            ? `v${pub.rev} 发布失败`
            : pub.state === 'running' ? `设备已确认运行 v${pub.rev}`
              : ['completed', 'stopped', 'duplicate'].includes(pub.state) ? `v${pub.rev} ${pub.state === 'stopped' ? '已停止' : '处理已结束'}`
              : ['staged', 'activating'].includes(pub.state) ? `v${pub.rev} 已写入 · 待运行确认`
              : `v${pub.rev} 等待设备回执`;
  }
  for (const b of [$('#pushBtn'), $('#previewPushBtn')].filter(Boolean)) {
    b.textContent = S.push || (aiBusy ? 'AI 制作中...' : projectTargets?.usesTargetPublish ? '验证与发布 · ' + (projectTargets.selected === 'next-zxa' ? 'NOTE Next' : 'NOTE4') : '发布到设备');
    b.disabled = !!S.push || (!projectTargets?.usesTargetPublish && !!S.error) || aiBusy;
  }
  projectTargets?.sync();
  targetPackageImporter?.sync();
}

// True when the source editor holds text the user has not saved yet.
function sourceDirty() {
  const model = $('#unifiedSource');
  if (model && S.view === 'app' && S.work?.spec.unified_project && model.value !== (render.unifiedSeen ?? JSON.stringify(S.work.spec.unified_project, null, 2))) return true;
  const ed = $('#source');
  return !!ed && !ed.readOnly && S.view === 'app' && !!S.work && ed.value !== String(render.srcSeen ?? S.work.spec.js.source ?? '').replace(/\r\n?/g, '\n');
}

const KEEP_FOCUS_IDS = ['prompt', 'source', 'unifiedSource', 'title', 'tplSearch', 'voiceSimInput'];
function render() {
  const typed = $('#prompt')?.value;
  const at = S.view + (S.work?.id ?? '');
  const enter = render.at !== at;

  // render() replaces the whole tree. Snapshot what the user would otherwise lose:
  // keyboard focus + caret, chat scroll position, and unsaved text in the source editor.
  const focused = document.activeElement;
  const agentFocused = !!focused && !!$('#agentMount')?.contains(focused);
  const keep = !enter && focused && (KEEP_FOCUS_IDS.includes(focused.id) || agentFocused)
    ? {id: focused.id, start: focused.selectionStart, end: focused.selectionEnd, agent: agentFocused}
    : null;
  const oldAgentPanel = !enter && $('#agentPanel');
  const agentTop = oldAgentPanel ? oldAgentPanel.scrollTop : null;
  const contractsOpen = !enter ? $('.agent-contracts')?.open : undefined;
  const repairOpen = !enter ? $('.agent-repair-details')?.open : undefined;
  const oldEd = $('#source');
  const oldModel = $('#unifiedSource');
  const modelDraft = !enter && oldModel && typeof render.unifiedSeen === 'string' && oldModel.value !== render.unifiedSeen
    ? {value: oldModel.value, top: oldModel.scrollTop} : null;
  const draft = !enter && oldEd && !oldEd.readOnly && S.work && !S.work.spec.js.files && render.srcSeen === S.work.spec.js.source && oldEd.value !== render.srcSeen
    ? {value: oldEd.value, top: oldEd.scrollTop}
    : null;
  const oldChat = $('.chat-list');
  const chatTop = !enter && oldChat ? oldChat.scrollTop : null;
  render.at = at;

  $('#root').innerHTML = S.view === 'home' ? homeHtml() : appHtml();
  if (typed && $('#prompt')) { $('#prompt').value = typed; autoGrowPrompt(); }
  if (enter) $('#root').firstElementChild?.classList.add('enter');

  requestAnimationFrame(() => syncClipPills());

  if (S.view === 'home') {
    render.srcSeen = undefined;
    render.unifiedSeen = undefined;
    projectTargets?.sync();
    targetPackageImporter?.sync();
    runHero(S.heroId, true).catch(() => {});
  } else {
    renderStream();
    renderInspectorBody();
    renderLive();
    paint();
    render.srcSeen = S.work.spec.js.source;
    render.unifiedSeen = S.work.spec.unified_project ? JSON.stringify(S.work.spec.unified_project, null, 2) : undefined;
    if (modelDraft && $('#unifiedSource')) { $('#unifiedSource').value = modelDraft.value; $('#unifiedSource').scrollTop = modelDraft.top; }
    const ed = $('#source');
    if (draft && ed) { ed.value = draft.value; ed.scrollTop = draft.top; }
    const chat = $('.chat-list');
    if (chat && chatTop !== null) chat.scrollTop = chatTop;
    const contracts = $('.agent-contracts');
    if (contracts && contractsOpen !== undefined) contracts.open = contractsOpen;
    const repair = $('.agent-repair-details');
    if (repair && repairOpen !== undefined) repair.open = repairOpen;
    const agentPanel = $('#agentPanel');
    if (agentPanel && agentTop !== null) agentPanel.scrollTop = agentTop;
  }

  if (keep) {
    const el = document.getElementById(keep.id) || (keep.agent ? document.getElementById('agentTab-' + S.agentTab) : null);
    if (el && !el.disabled) {
      el.focus({preventScroll: true});
      try { if (keep.start != null) el.setSelectionRange(keep.start, keep.end); } catch {}
    }
  }
  projectTargets?.paint();
}

// ---- Actions & Event Delegation ----
async function guard(fn) {
  try { await fn(); } catch (e) { if (e.name !== 'NotFoundError') tell(e.message); }
}

const NAV = new Set(['tpl', 'forkHero', 'open', 'blank', 'new', 'home']);
const inflight = new Set();
let pending = 0;
document.body.insertAdjacentHTML('beforeend', '<div id="bar"></div>');

function act(key, el, fn) {
  if (inflight.has(key)) return;
  inflight.add(key);
  pending++;
  el?.classList.add('busy');
  el?.setAttribute('aria-busy', 'true');
  if (key === 'nav') document.body.classList.add('nav');
  document.documentElement.classList.add('loading');
  return guard(fn).finally(() => {
    inflight.delete(key);
    el?.classList.remove('busy');
    el?.removeAttribute('aria-busy');
    if (key === 'nav') document.body.classList.remove('nav');
    if (!--pending) document.documentElement.classList.remove('loading');
  });
}

const ACTS = {
  unifiedProject: async () => {
    if (sourceDirty()) return tell('请先保存源码草稿，再创建双代作品');
    const from = {view: S.view, work: S.work?.id, user: S.user?.id};
    const {dual_target_starters = []} = await api('/benchmarks');
    if (S.view !== from.view || S.work?.id !== from.work || S.user?.id !== from.user || sourceDirty()) return;
    const templates = dual_target_starters.filter(item => item.unified_project?.version === 1);
    openModal('新建双代作品', templates.length ? templates.map(item => `<button type="button" class="btn" data-act="loadUnifiedProject" data-id="${esc(item.id)}">${esc(item.title)}</button>`).join('') + '<p class="small">一个工程，分别生成两个目标；未支持的生成器不会自动转换。</p>' : '<p>当前服务没有提供可用的统一工程起点。</p>');
  },
  loadUnifiedProject: async b => {
    if (sourceDirty()) return;
    const from = {view: S.view, work: S.work?.id, user: S.user?.id};
    const {dual_target_starters = []} = await api('/benchmarks');
    const data = dual_target_starters.find(item => item.id === b.dataset.id);
    if (!data) return;
    if (S.view !== from.view || S.work?.id !== from.work || S.user?.id !== from.user || sourceDirty() || !data.unified_project) return;
    const work = await api('/works', 'POST', {spec: {kind: 'js', title: data.title, js: {source: '', refresh: 'fast'}, unified_project: data.unified_project}});
    if (S.view !== from.view || S.work?.id !== from.work || S.user?.id !== from.user || sourceDirty()) return tell('双代作品已创建，当前草稿保留');
    $('#dialog').close(); await openWork(work.id, work); await loadWorks();
  },
  importShared: () => openWishImport(),
  sdkCompatibility: () => studioEcosystem().open('sdk'),
  adapterDiagnostics: () => studioEcosystem().open('adapters'),
  workspacePane: b => setWorkspacePane(b.dataset.pane),
  toggleAgent: () => { S.agentOpen = !S.agentOpen; renderStream(); },
  agentTab: b => {
    if (!['plan', 'project', 'wiki', 'recovery'].includes(b.dataset.tab)) return;
    S.agentTab = b.dataset.tab;
    renderAgentWorkspace();
    const panel = $('#agentPanel');
    if (panel) panel.scrollTop = 0;
    document.getElementById('agentTab-' + S.agentTab)?.focus({preventScroll: true});
  },
  agentFile: b => {
    if (sourceDirty()) return tell('请先保存源码，再切换文件');
    const path = b.dataset.path;
    if (path && !Object.hasOwn(S.work?.spec.js.files || {}, path)) return;
    setWorkspacePane('preview');
    S.inspectorFile = path;
    S.inspectorTab = 'code';
    S.openDet.code = true;
    const details = $('#detCode');
    if (details) details.open = true;
    $$('#inspectorTabs .clip-tab').forEach(tab => tab.setAttribute('aria-selected', String(tab.dataset.tab === 'code')));
    syncClipPills($('#inspectorTabs')?.parentElement || document);
    renderInspectorBody();
    $('#source')?.focus({preventScroll: true});
    details?.scrollIntoView({behavior: 'smooth', block: 'nearest'});
  },
  exportProjectBundle,
  chooseProjectBundle: () => $('#projectBundleInput')?.click(),
  greenDiff: async () => {
    const work = S.work;
    if (!greenDiffButtonHtml()) return;
    const diff = await api('/works/' + encodeURIComponent(work.id) + '/green-diff');
    if (S.view !== 'app' || S.work?.id !== work.id || S.work.rev !== diff.revision ||
        S.work.last_green_rev !== diff.green_revision) return;
    openModal('对比绿灯 v' + diff.green_revision, greenDiffHtml(diff));
  },
  toggleRecording: async () => {
    if (!S.work?.spec?.js?.files) return;
    const current = currentRecording();
    if (current?.stopping) return;
    if (current?.active) return stopRecording(current);
    if (S.work.spec.js.voice?.mode && S.work.spec.js.voice.mode !== 'off') simHwVoice.cancelVoice();
    else interruptSimulatorVoice();
    clearTimeout(tickTimer);
    const record = S.recording = {workId: S.work.id, revision: S.work.rev, steps: [], active: true};
    drawRecorder();
    await run(false, record);
    if (currentRecording() === record && !S.error && record.submittedPixels) record.ready = true;
    else if (currentRecording() === record) await stopRecording(record);
  },
  generateRecording: async () => {
    const record = currentRecording();
    if (!record?.steps.length) return;
    if (record.active) await stopRecording(record);
    const generated = await api(`/works/${encodeURIComponent(record.workId)}/playtest/recording`, 'POST',
      {base_rev: record.revision, steps: record.steps});
    if (currentRecording() !== record) return;
    openModal('录制用例', `<textarea id="recordingSource" class="recording-source" readonly aria-label="tests/playtest.json">${esc(generated.source)}</textarea>
      <button type="button" class="btn sm" data-act="copyRecording">复制 JSON</button>
      <button type="button" class="btn sm solid" data-act="saveRecording">保存用例</button>`);
  },
  copyRecording: () => copyText($('#recordingSource')?.value ?? ''),
  saveRecording: async () => {
    const record = currentRecording();
    if (!record?.steps.length || record.active) return;
    const response = await api(`/works/${encodeURIComponent(record.workId)}/playtest/recording`, 'POST',
      {base_rev: record.revision, steps: record.steps, save: true});
    if (currentRecording() !== record) return;
    S.recording = null;
    S.work = response.work;
    S.liveDraftRev = response.work.rev;
    $('#dialog')?.close();
    await history();
    render();
    tell('已保存回归用例 ' + response.case_id);
  },
  benchmarks: async () => {
    const {benchmarks} = await api('/benchmarks');
    openModal('复杂应用示例', benchmarks.map(item =>
      `<button type="button" class="btn" data-act="loadBenchmark" data-id="${esc(item.id)}">试玩${esc(item.title)}</button>`).join(' '));
  },
  loadBenchmark: async button => {
    const {files, title} = await api('/benchmarks/' + encodeURIComponent(button.dataset.id));
    const {runtime, ...manifest} = JSON.parse(files['manifest.json']);
    const work = await api('/works', 'POST', {spec: {...manifest, title,
      js: {...manifest.js, app_id: crypto.randomUUID().slice(0, 8), files}}});
    $('#dialog')?.close();
    await openWork(work.id, work);
  },
  replayPlaytest,
  playtestStep: button => {
    const replay = currentPlaytest(), index = Number(button.dataset.index);
    if (!replay?.result?.steps[index]) return;
    replay.selected = index;
    drawPlaytest();
  },
  connect,
  disconnect: async () => { await usb.disconnect(); renderTopbar(); renderLive(); if ($('#dialog')?.open) deviceDialog(); tell('已断开 USB 连接'); },
  push,
  device: () => deviceDialog(),
  selectDevice: b => {
    if (setupBusy()) return tell('正在配网或写入固件，请等待完成后再操作');
    const id = b.dataset.id;
    if (!id) return;
    remember('activeDeviceId', id);
    renderTopbar();
    renderLive();
    if ($('#dialog')?.open) deviceDialog();
    tell('已切换当前发布设备');
  },
  unbindDevice: async b => {
    if (setupBusy()) return tell('正在配网或写入固件，请等待完成后再操作');
    const id = b.dataset.id;
    if (!id) return;
    if (!window.confirm('解绑后其他账号可重新绑定该设备，并将自动清除设备上的个人语音凭证。确定解绑吗？')) return;
    const res = await api(`/devices/${encodeURIComponent(id)}/unbind`, 'POST', {});
    if (usb.device?.id === id && usb.port) {
      await usb.command({op: 'set_ai_cred', clear: true, rev: res?.cred_clear_rev || Math.floor(Date.now() / 1000)}, 'set_ai_cred').catch(() => {});
      await usb.disconnect().catch(() => {});
    }
    if (recall('activeDeviceId') === id) { try { localStorage.removeItem('note4.activeDeviceId'); } catch {} }
    await loadDevices();
    renderTopbar();
    renderLive();
    if ($('#dialog')?.open) deviceDialog();
    tell('设备已解绑，现可交由其他账号重新绑定');
  },
  modelCfg: () => modelDialog(false),
  logout: async () => {
    clearLocalVoiceCred();
    try {
      localStorage.removeItem('note4.wifipw');
      localStorage.removeItem('note4.written');
      localStorage.removeItem('note4.activeDeviceId');
      localStorage.removeItem('note4.pendingPrompt');
    } catch {}
    await api('/auth/logout', 'POST', {}).catch(() => {});
    location.href = '/';
  },
  close: () => {
    if (setupBusy()) return tell('正在配网或写入固件，请等待完成后再关闭');
    $('#dialog').close();
  },

  hint: b => {
    const p = $('#prompt');
    if (!p) return;
    if (b.dataset.voiceComp === '1') S.wantVoiceComp = true;
    p.value = b.dataset.prompt || b.textContent;
    autoGrowPrompt(p);
    p.focus();
  },
  suggest: b => {
    const text = b.dataset.prompt;
    if (nextSuggestions().includes(text)) return ask(text);
  },

  modelPreset: b => {
    const p = MODEL_PRESETS[Number(b.dataset.idx)];
    if (!p) return;
    $('#mBaseUrl').value = p.url;
    $('#mModel').value = p.model;
    $('#mApiKey')?.focus();
  },

  tryTpl: async b => {
    await runHero(b.dataset.id, false);
    const heroEl = $('.hero-sim');
    if (heroEl && heroEl.getBoundingClientRect().top < -40) {
      heroEl.scrollIntoView({behavior: 'smooth', block: 'nearest'});
    }
  },
  heroRestart: () => runHero(S.heroId, false),
  forkHero: async () => {
    const id = S.heroId;
    const photos = id === 'photo' ? await randomPhotos() : undefined;
    const w = await api('/works', 'POST', {template: id, photos});
    await openWork(w.id, w);
    loadWorks().catch(() => {});
  },

  catFilter: b => {
    S.catFilter = b.dataset.cat;
    $$('#catTabs .clip-tab').forEach(t => t.setAttribute('aria-selected', String(t === b)));
    syncClipPills($('#catTabs')?.parentElement || document);
    const mount = $('#galleryMount');
    if (mount) mount.innerHTML = renderGalleryCards();
  },
  resetFilter: () => {
    S.catFilter = '全部';
    S.search = '';
    render();
  },

  blank: () => create(''),
  tpl: async b => {
    const photos = b.dataset.id === 'photo' ? await randomPhotos() : undefined;
    const w = await api('/works', 'POST', {template: b.dataset.id, photos});
    await openWork(w.id, w);
    loadWorks().catch(() => {});
  },

  // Push Doc & Relay actions
  relayOpen: () => openRelayDialog(),
  copyAiDoc: () => S.relay?.ai_doc && copyText(S.relay.ai_doc, '推送文档已复制，直接发给你的 AI 即可'),
  relayRefresh: async () => {
    await loadRelay();
    renderDataBar();
    renderRelayModalBody();
    tell('已刷新');
  },
  relayClearOutbox: async () => {
    S.relay = await api(`/works/${S.work.id}/relay/clear`, 'POST', {target: 'outbox'});
    renderDataBar();
    renderRelayModalBody();
    tell('已清空回传记录');
  },
  relayRotate: async b => {
    if (b.dataset.armed !== '1') {
      b.dataset.armed = '1';
      b.textContent = '确认重置？';
      b.classList.add('armed');
      setTimeout(() => { if (b.isConnected) { b.dataset.armed = ''; b.textContent = '重置链接'; b.classList.remove('armed'); } }, 3200);
      return;
    }
    await ensureRelay(true);
    render();
    await run(true);
    openRelayDialog();
    tell('已重置推送链接，重新发布后生效');
  },
  agentWireRelay: async () => {
    $('#dialog').close();
    await ask('帮我把这个应用接入数据推送通道 RELAY：在源码首行写上 // RELAY_JSON: {...} 字段示例，启动和挥手时通过 GET RELAY 拉取最新内容展示，按确定键时通过 POST RELAY+"/outbox"（设 keep:true）回传确认');
  },

  // Secret / URL actions
  secret: () => secretDialog(),
  toggleSecretVis: b => {
    const inp = $('#secretVal');
    if (!inp) return;
    inp.type = inp.type === 'password' ? 'text' : 'password';
    b.textContent = inp.type === 'password' ? '显示' : '隐藏';
  },
  secretSave: async () => {
    const v = $('#secretVal').value.trim();
    await save(s => { if (v) s.js.secret = v; else delete s.js.secret; });
    $('#dialog').close();
    render();
    await run(true);
    tell(v ? '已保存，发布后在设备上生效' : '已清除');
  },

  copy: b => copyText(b.dataset.text, '已复制到剪贴板'),
  shuffle: async () => {
    const p = await randomPhotos();
    await save(s => { s.js.photos = p; });
    render();
    await run(true);
    tell('已换一批随机黑白画作');
  },

  new: async (force = false) => {
    if (force !== true && sourceDirty() && !window.confirm('源码框中有未保存的修改，确定放弃修改返回首页吗？')) {
      if (S.work?.id && location.hash.slice(1) !== S.work.id) history.replaceState(null, '', '#' + S.work.id);
      return;
    }
    captureAgentView();
    workOpenGeneration++;
    stopFollow();
    S.task = null;
    interruptSimulatorVoice();
    if (S.view === 'app') {
      clearTimeout(tickTimer);
      S.recording = null;
      heroStarting = true;
    }
    S.view = 'home';
    S.work = null;
    S.relay = null;
    S.pendingMsg = '';
    S.simTextOpen = false;
    location.hash = '';
    render();
    await loadWorks();
    if (S.view === 'home') render();
  },
  home: async () => ACTS.new(false),
  open: b => openWork(b.dataset.id),

  del: async b => {
    if (b.dataset.armed !== '1') {
      const label = b.textContent;
      b.dataset.armed = '1';
      b.dataset.at = Date.now();
      b.textContent = '确认删除？';
      b.classList.add('armed');
      setTimeout(() => { if (b.isConnected) { b.dataset.armed = ''; b.textContent = label; b.classList.remove('armed'); } }, 3000);
      return;
    }
    if (Date.now() - b.dataset.at < 350) return;
    await api('/works/' + b.dataset.id, 'DELETE');
    S.works = S.works?.filter(w => w.id !== b.dataset.id);
    if (S.view === 'app') { await ACTS.new(true); tell('已删除'); return; }
    b.closest('.work-card')?.classList.add('gone');
    setTimeout(render, 180);
    tell('已删除');
  },

  toggleSteps: () => { S.openSteps = !S.openSteps; renderStream(); },
  approveRepair: button => decideAgentRepair('approve', button),
  rejectRepair: button => decideAgentRepair('reject', button),
  stopFollowUp: async () => {
    const task = currentAgentTask(), check = task?.agent_state?.follow_up;
    if (task?.state !== 'completed' || check?.status !== 'pending' || check.target?.revision !== S.work?.rev || check.target?.work_id !== S.work?.id) return;
    const updated = await api(`/ai/tasks/${encodeURIComponent(task.id)}/cancel`, 'POST', {});
    if (S.view !== 'app' || currentAgentTask()?.id !== task.id || S.work?.id !== check.target.work_id || S.work.rev !== check.target.revision ||
        updated?.id !== task.id || updated.work_id !== task.work_id) return;
    stopFollow();
    S.task = updated;
    S.tasks = S.tasks.map(item => item.id === updated.id ? updated : item);
    renderAgentWorkspace();
  },
  reviewFollowUp: () => {
    const task = currentAgentTask(), check = task?.agent_state?.follow_up;
    if (task?.state !== 'completed' || check?.status !== 'blocked' || check.target?.revision !== S.work?.rev ||
        check.target?.work_id !== S.work?.id || check.proposal?.action !== 'review_repair' || check.proposal.requires_approval !== true) return;
    const prompt = $('#prompt');
    if (!prompt) return;
    if (prompt.value.trim()) { tell('先发送或清空输入框中的内容'); return; }
    setWorkspacePane('create');
    prompt.value = `检查 v${check.target.revision} 的核验结果并修复问题`;
    autoGrowPrompt(prompt);
    prompt.focus();
  },
  cancel: async () => {
    if (!S.task) return;
    S.cancelling = true;
    renderStream();
    const res = await api(`/ai/tasks/${S.task.id}/cancel`, 'POST', {});
    S.task = res;
    if (!ACTIVE.includes(res.state)) {
      stopFollow();
      S.cancelling = false;
      await finish(res);
    } else {
      renderStream();
    }
  },
  resume: async () => { follow(await api(`/ai/tasks/${S.task.id}/resume`, 'POST', {})); render(); },
  resumeTask: async b => {
    const id = b?.dataset?.id || S.task?.id;
    if (!id) return;
    follow(await api(`/ai/tasks/${encodeURIComponent(id)}/resume`, 'POST', {}));
    render();
  },
  resetContext: async b => {
    if (!S.work) return;
    if (b && b.dataset.armed !== '1') {
      b.dataset.armed = '1';
      b.textContent = '确认清空记忆？';
      setTimeout(() => { if (b.isConnected) { b.dataset.armed = ''; b.textContent = '新开对话'; } }, 3200);
      return;
    }
    await api(`/works/${S.work.id}/context/reset`, 'POST', {});
    if (S.task && !ACTIVE.includes(S.task.state)) S.task = null;
    renderStream();
    tell('已清空旧对话记忆，当前应用代码与历史版本均完整保留');
  },
  fixError: async () => {
    if (!S.error) return;
    await ask(`请修复当前应用在预览引擎中的报错或越界问题：${S.error}`);
  },

  restart: () => { interruptSimulatorVoice(); run(false); tell('已重置并从头运行'); },
  refresh: async b => {
    const mode = b.dataset.v;
    await save(s => { s.js.refresh = mode; });
    render();
    await run(true);
    if (['flash', 'clear'].includes(mode)) {
      const cv = $('#screen');
      cv?.classList.remove('ink-flash');
      void cv?.offsetWidth;
      cv?.classList.add('ink-flash');
    }
  },
  appFont: async b => {
    const v = b.dataset.v || 'auto';
    await save(s => { if (v === 'auto') delete s.js.font; else s.js.font = v; });
    render();
    await run(true);
    paint();
    tell(v === 'auto' ? '已恢复应用默认字体' : '已切换字体并在预览屏生效');
  },
  wave: async b => {
    await save(s => { s.js.wave = !!b.dataset.v; });
    render();
    paint();
  },
  voiceMode: async b => {
    const mode = b.dataset.v || 'off';
    await save(s => {
      s.js.voice = mode === 'off'
        ? {mode: 'off', long_trigger: 'double_click', tts: 'stella', search: true, thinking: false}
        : {mode, long_trigger: s.js.voice?.long_trigger || 'double_click', tts: s.js.voice?.tts || 'stella', search: s.js.voice?.search ?? true, thinking: !!s.js.voice?.thinking};
    });
    render();
    paint();
  },
  voiceTts: async b => {
    await save(s => { if (s.js.voice) s.js.voice.tts = b.dataset.v || 'stella'; });
    render();
    paint();
  },
  toggleVoiceComp: () => {
    S.wantVoiceComp = !S.wantVoiceComp;
    render();
    $('#prompt')?.focus();
  },
  agentWireVoice: async () => {
    await ask('帮我给当前应用接入语音和 Agent 助手，保持现有界面与按键挥手交互不变，支持按住确认键说话操控', {voiceComp: true});
  },
  hwVoiceCancel: () => simHwVoice.cancelVoice(),
  toggleSimText: () => {
    if (voiceSimulationBlocked()) return;
    S.simTextOpen = !S.simTextOpen;
    render();
    paint();
    if (S.simTextOpen) $('#voiceSimInput')?.focus();
  },
  voiceCred: () => openVoiceCredDialog({
    api, dialog, tell, usb,
    onUpdated: async () => {
      S.aiCred = readLocalVoiceCred();
      render();
      const pendingPrompt = S.aiCred?.configured ? recall('pendingPrompt') : null;
      if (pendingPrompt) {
        remember('pendingPrompt', null);
        $('#dialog')?.close();
        await create(pendingPrompt);
        return true;
      }
      return false;
    }
  }),
  voiceMic: () => {
    if (voiceSimulationBlocked()) return;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { $('#voiceSimInput')?.focus(); return tell('当前浏览器不支持原生听写，请直接在输入框打字模拟语音'); }
    const rec = new SR(); rec.lang = 'zh-CN'; rec.interimResults = false;
    setSimLed('ptt');
    rec.onresult = ev => {
      if (voiceSimulationBlocked()) return setSimLed('off');
      const txt = ev.results?.[0]?.[0]?.transcript || '';
      if ($('#voiceSimInput')) $('#voiceSimInput').value = txt;
      if (txt) runSimulatorVoiceTurn({utterance: txt, vm, work: S.work, api, paint, tell, usb, onRevoked: () => { S.aiCred = null; render(); }});
      else setSimLed('off');
    };
    rec.onerror = () => setSimLed('off');
    rec.start();
  },
  inspTab: b => {
    S.inspectorTab = b.dataset.tab;
    $$('#inspectorTabs .clip-tab').forEach(t => t.setAttribute('aria-selected', String(t === b)));
    syncClipPills($('#inspectorTabs')?.parentElement || document);
    renderInspectorBody();
  },
  restore: async b => {
    const green = b.dataset.rev === 'last_green';
    if (!S.work || S.pendingMsg || ACTIVE.includes(S.task?.state)) return;
    if (green && S.work.last_green_rev === S.work.rev) return;
    await api(`/works/${S.work.id}/restore`, 'POST', {rev: green ? 'last_green' : Number(b.dataset.rev), base_rev: S.work.rev});
    await reload(false);
    tell(green ? '已恢复上次通过验证的版本' : `已恢复到 v${b.dataset.rev}`);
  },
  saveSource: async () => {
    if (S.work?.spec.js?.files || S.work?.spec.unified_project) return;
    const src = $('#source')?.value ?? '';
    await save(s => { s.js.source = src; });
    render();
    await run(false);
    paint();
    tell('代码已保存并重新运行');
  },
  saveUnifiedProject: async () => {
    const work = S.work, field = $('#unifiedSource'), user = S.user?.id;
    if (!work?.spec.unified_project || !field || S.pendingMsg || ACTIVE.includes(currentAgentTask()?.state)) return;
    const submitted = field.value;
    let model;
    try { model = JSON.parse(submitted); } catch { throw Error('统一模型不是有效的 JSON，草稿已保留'); }
    const spec = structuredClone(work.spec); spec.unified_project = model;
    let updated;
    try { updated = await api('/works/' + encodeURIComponent(work.id), 'PATCH', {base_rev: work.rev, spec}); }
    catch (error) { throw Error(error.code === 'REVISION_CONFLICT' ? '工程已换版，草稿已保留；请先核对最新版本' : '统一模型未保存，请核对模型版本、生成器与字段；草稿已保留'); }
    if (S.view !== 'app' || S.work !== work || S.user?.id !== user) return;
    if (field.value === submitted) render.unifiedSeen = undefined;
    S.work = updated; render(); await run(true); await history();
    tell('统一模型已保存；两个目标需分别重新构建');
  },
  flash: () => {
    if (setupBusy()) return tell('配网进行中，请等待当前步骤完成');
    return showFlasher({usb, api, dialog, tell});
  },
  demo: async () => { releaseVideos(); (await import('./demo.js?v=23')).startDemo(); },
  promoVideo: () => openPromoVideoDialog(),
  playInlineFilm: () => {
    const stage = $('#homeFilmStage');
    if (!stage) return openPromoVideoDialog();
    releaseVideos();
    stage.innerHTML = promoVideoPlayerHtml(true);
    stage.classList.add('playing');
  },
};

document.addEventListener('click', e => {
  if (e.detail === 0 && e.target.closest('[data-hw-ok]')) return press('ok');
  const key = e.target.closest('[data-key]');
  if (key) return press(key.dataset.key);
  const b = e.target.closest('[data-act]');
  if (b && ACTS[b.dataset.act]) {
    const action = b.dataset.act;
    act(NAV.has(action) ? 'nav' : action === 'suggest' ? 'ask' : action, b, () => ACTS[action](b));
  }
});

document.addEventListener('toggle', e => {
  if (e.target.id === 'detSettings') S.openDet.settings = e.target.open;
  if (e.target.id === 'detCode') {
    S.openDet.code = e.target.open;
    if (e.target.open) requestAnimationFrame(() => syncClipPills(e.target));
  }
}, true);

let previewPointer;
document.addEventListener('pointerdown', e => {
  const record = currentRecording();
  if (vm && S.view === 'app' && e.target.id === 'screen' && e.isPrimary && e.button === 0) {
    if (S.recording?.stopping || (S.recording?.active && !record?.ready)) return;
    const start = playtestPoint(e, e.target);
    if (start) {
      previewPointer = {id: e.pointerId, record, start, canvas: e.target, work: S.work, generation: vm.gen};
      e.target.setPointerCapture(e.pointerId);
      e.preventDefault();
    }
    return;
  }
  const ok = e.target.closest('[data-hw-ok]');
  if (ok) {
    e.preventDefault();
    simHwVoice.onOkDown(e);
  }
});
document.addEventListener('pointerup', e => {
  if (previewPointer?.id === e.pointerId) {
    const {record, start, canvas, work, generation} = previewPointer;
    previewPointer = null;
    const end = playtestPoint(e, canvas);
    if (end && S.view === 'app' && S.work === work && vm.gen === generation && currentRecording() === record &&
        !S.recording?.stopping && (!S.recording?.active || record?.ready)) {
      const step = playtestTouchInput(start, end);
      afterRun(recordPreviewInput(step, () => vm.playtestTouch(step.gesture, step.x, step.y, step.end_x ?? step.x, step.end_y ?? step.y)), '触摸');
      vm.dirty();
    }
    return;
  }
  simHwVoice.onOkUp();
});
document.addEventListener('pointercancel', () => { previewPointer = null; simHwVoice.onOkCancel(); });
window.addEventListener('blur', () => {
  kbEnterDown = false;
  simHwVoice.onOkCancel();
});

document.addEventListener('input', e => {
  if (e.target.id === 'tplSearch') {
    S.search = e.target.value;
    const mount = $('#galleryMount');
    if (mount) mount.innerHTML = renderGalleryCards();
  }
  if (e.target.id === 'prompt') autoGrowPrompt(e.target);
  if (['source', 'unifiedSource'].includes(e.target.id)) projectTargets?.paint();
});

document.addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target.dataset.form;
  if (f === 'device') return act('setup', e.submitter, setupDevice);

  if (f === 'modelConfig') {
    return act('modelSave', e.submitter, async () => {
      const msg = $('#modelProbeMsg');
      if (msg) msg.textContent = '正在测试连通性...';
      const base_url = $('#mBaseUrl').value.trim();
      const model = $('#mModel').value.trim();
      const api_key = $('#mApiKey').value.trim();
      await api('/admin/model-runtime', 'POST', {base_url, model, api_key, probe: true});
      S.config = await api('/config');
      $('#dialog').close();
      render();
      tell('模型已连通并保存');
      const pendingPrompt = recall('pendingPrompt');
      if (pendingPrompt) {
        remember('pendingPrompt', null);
        await create(pendingPrompt);
      }
    });
  }

  if (f === 'relayQuickSend') {
    return act('relayPush', e.submitter, async () => {
      const raw = ($('#quickPushText')?.value ?? '').trim();
      let payload;
      if (!raw) {
        payload = structuredClone(S.relay?.sample_payload || {from: '测试推送', title: '测试消息', note: '已收到测试数据', text: '测试推送成功'});
      } else if (raw.startsWith('{')) {
        try { payload = JSON.parse(raw); } catch { throw Error('JSON 格式有误，请检查引号和括号'); }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw Error('请输入有效的 JSON 对象');
      } else {
        payload = structuredClone(S.relay?.sample_payload || {});
        payload.text = raw;
        if (payload.note !== undefined || payload.title === undefined) payload.note = raw;
        if (payload.title !== undefined) payload.title = raw.slice(0, 32);
        if (payload.task !== undefined) payload.task = raw.slice(0, 32);
        if (payload.from === undefined) payload.from = '网页测试';
      }
      S.relay = await api(`/works/${S.work.id}/relay/push`, 'POST', payload);
      renderDataBar();
      renderRelayModalBody();
      await run(true);
      tell('测试数据已推送，预览屏已更新');
    });
  }

  if (e.target.id === 'voiceSimForm') {
    if (voiceSimulationBlocked()) return;
    const inp = $('#voiceSimInput'), txt = inp?.value.trim() || '';
    if (!txt) return;
    inp.value = '';
    runSimulatorVoiceTurn({utterance: txt, vm, work: S.work, api, paint, tell, usb, onRevoked: () => { S.aiCred = null; render(); }, idleLabel: simHwVoice.idleHint(S.work?.spec?.js?.voice?.mode || 'both')});
    return;
  }

  if (f !== 'new' && f !== 'change') return;
  const pEl = $('#prompt');
  const text = pEl?.value.trim();
  if (!text) return;
  pEl.value = '';
  autoGrowPrompt(pEl);
  act(f === 'new' ? 'nav' : 'ask', e.submitter, () => f === 'new' ? create(text) : ask(text));
});

document.addEventListener('change', e => {
  if (e.target.id === 'projectBundleInput') {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) act('nav', null, () => importProjectBundle(file));
    return;
  }
  if (e.target.id === 'virtualFile') {
    const j = S.work?.spec.js, source = $('#source'), path = e.target.value;
    if (!j?.files || !source?.readOnly || (path !== '' && !Object.hasOwn(j.files, path))) return;
    S.inspectorFile = path;
    source.value = path ? j.files[path] : j.source;
    source.scrollTop = 0;
    return;
  }
  if (e.target.id !== 'title' || !e.target.value.trim()) return;
  guard(() => save(s => { s.title = e.target.value.trim(); }));
});

const importFile = file => /\.(?:nd4a|js|note4proj\.json)$/i.test(file?.name ?? '');
const importSource = data => {
  const text = data?.getData('text/plain');
  return typedShareReference(text, location.origin) || /\bfunction\s+on_start\s*\(/.test(text ?? '') ? text : '';
};
document.addEventListener('dragover', e => {
  if (e.dataTransfer?.types.some(type => type === 'Files' || type === 'text/plain')) e.preventDefault();
});
for (const event of ['drop', 'paste']) document.addEventListener(event, e => {
  const data = e.dataTransfer ?? e.clipboardData;
  const file = Array.from(data?.files ?? []).find(importFile);
  if (!file && (e.target.isContentEditable || e.target.closest?.('input,textarea'))) return;
  const input = file || importSource(data);
  if (!input) return;
  e.preventDefault();
  act('nav', null, () => importProjectBundle(input));
});

let kbEnterDown = false;
document.addEventListener('keydown', e => {
  if (e.target.getAttribute?.('role') === 'tab' && e.target.closest?.('.agent-tabs') && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
    const tabs = [...e.target.parentElement.querySelectorAll('[role="tab"]')];
    const index = tabs.indexOf(e.target);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (index + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    e.preventDefault();
    ACTS.agentTab(tabs[next]);
    return;
  }
  if (e.target.id === 'prompt' && !e.target.disabled && e.key === 'Tab' &&
      !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing) {
    const prefix = e.target.value.trim(), suggestions = nextSuggestions();
    const completion = suggestions.find(text => text.startsWith(prefix));
    if (completion && !suggestions.includes(prefix)) {
      e.preventDefault();
      e.target.value = completion;
      autoGrowPrompt(e.target);
      return;
    }
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && e.target.id === 'prompt') {
    e.preventDefault();
    e.target.form?.requestSubmit();
    return;
  }
  // Source editor: Cmd/Ctrl+S saves and reruns, Tab indents two spaces (Shift+Tab / Esc keep normal focus navigation).
  if (e.target.id === 'source' && !e.target.readOnly) {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      act('saveSource', null, ACTS.saveSource);
      return;
    }
    if (e.key === 'Tab' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing) {
      e.preventDefault();
      const ed = e.target;
      ed.setRangeText('  ', ed.selectionStart, ed.selectionEnd, 'end');
      return;
    }
    if (e.key === 'Escape') { e.target.blur(); return; }
  }
  if ($('#dialog')?.open || e.target.matches('input,textarea,select') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (currentRecording()?.active && !e.target.closest('button') && ['Backspace', 'Enter'].includes(e.key)) {
    e.preventDefault();
    if (!e.repeat) press(e.key === 'Backspace' ? 'back' : e.shiftKey ? 'long_ok' : 'ok');
    return;
  }
  if (e.key === 'Enter' && S.view === 'app' && !e.target.closest('button')) {
    e.preventDefault();
    if (!e.repeat && !kbEnterDown) {
      kbEnterDown = true;
      simHwVoice.onOkDown();
    }
    return;
  }
  const k = {ArrowUp: 'up', ArrowDown: 'down', Enter: 'ok', w: 'wave', W: 'wave'}[e.key];
  if (k && !e.target.closest('button')) {
    e.preventDefault();
    press(k);
  }
});
document.addEventListener('keyup', e => {
  if (e.key === 'Enter' && kbEnterDown) {
    kbEnterDown = false;
    simHwVoice.onOkUp();
  }
});

window.addEventListener('resize', () => syncClipPills());

// Browser Back / Forward (and hand-edited #id): keep the visible view in sync with the URL hash.
// openWork()/ACTS.new() set the hash themselves, so the guards below make those self-triggered events no-ops.
window.addEventListener('hashchange', () => {
  if (!S.config) return;
  const id = location.hash.slice(1);
  if (!id) {
    if (S.view === 'app') act('nav', null, () => ACTS.new(false));
    return;
  }
  if (S.work?.id === id && S.view === 'app') return;
  if (sourceDirty() && !window.confirm('源码框中有未保存的修改，确定放弃修改切换作品吗？')) {
    if (S.work?.id) history.replaceState(null, '', '#' + S.work.id);
    return;
  }
  if (S.works.some(w => w.id === id && w.spec.kind === 'js')) act('nav', null, () => openWork(id));
});

// Warn before a refresh / tab close throws away unsaved source-editor text.
window.addEventListener('beforeunload', e => {
  if (!sourceDirty()) return;
  e.preventDefault();
  e.returnValue = '';
});

// Esc must not close the dialog while WiFi provisioning / firmware check is mid-flight:
// the flow keeps writing progress into dialog nodes and would crash on the emptied DOM.
const setupBusy = () => !!$('#setupBtn')?.disabled;
$('#dialog')?.addEventListener('cancel', e => {
  if (setupBusy()) {
    e.preventDefault();
    tell('正在配网或写入固件，请等待完成后再关闭');
  }
});

$('#dialog')?.addEventListener('close', () => {
  const d = $('#dialog');
  if (d?.classList.contains('cinema')) {
    releaseVideos(d);
    d.innerHTML = '';
    d.className = '';
  }
});
$('#dialog')?.addEventListener('click', e => {
  if (e.target === e.currentTarget && e.currentTarget.classList.contains('cinema')) {
    e.currentTarget.close();
  }
});
document.addEventListener('error', e => {
  const el = e.target;
  if (el?.tagName === 'IMG' && el.dataset?.fallback && el.src !== el.dataset.fallback) {
    el.src = el.dataset.fallback;
    return;
  }
  if (el?.tagName === 'SOURCE' && el.dataset?.fallbackExhausted === '1') {
    const box = el.closest('.cinema-stage, #homeFilmStage');
    if (box) {
      releaseVideos(box);
      box.innerHTML = `<div class="film-fallback"><span>当前网络暂时无法直连 GitHub 视频节点</span><span><a href="${PROMO_VIDEO_CDN}" target="_blank" rel="noopener noreferrer">新窗口打开 CDN 源</a> · <a href="${PROMO_VIDEO_RAW}" target="_blank" rel="noopener noreferrer">GitHub Raw 源</a></span></div>`;
    }
  }
}, true);

// ---- Login Page ----
const INK_TILES = [[96,120,250,232,44,'#2B2A26','天气','2.3 KB','#EFEAE0',30],[354,120,190,132,38,'#4A463E','云端桌贴','4.8 KB','#EFEAE0',20],[354,260,110,92,28,'#8A8478','背单词','3.1 KB','#EFEAE0',15],[472,260,72,92,24,'#BDB6A7','木鱼','','#2B2A26',14],[96,360,148,160,36,'#6B665C','番茄钟','4.5 KB','#EFEAE0',20],[252,360,168,160,40,'#A39C8E','AI 盯盘','4.7 KB','#2B2A26',19],[428,360,116,160,30,'#D3CCBC','周易','4.5 KB','#2B2A26',16]];
function inkArt() {
  const ring = i => { const pts = []; for (let k = 0; k < 96; k++) { const a = k / 96 * Math.PI * 2, r = (258 + i * 27) * (1 + 0.07 * Math.sin(3 * a + i * 0.35) + 0.04 * Math.cos(5 * a - 1.1)); pts.push(`${(320 + r * Math.cos(a)).toFixed(1)} ${(320 + r * Math.sin(a) * 0.94).toFixed(1)}`); } return `<path d="M${pts.join('L')}Z" style="--i:${i}"/>`; };
  const tiles = INK_TILES.map(([x, y, w, h, r, fill], i) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" style="--i:${i}"/>`).join('');
  const words = INK_TILES.map(([x, y, , , , , name, size, ink, font], i) => `<g fill="${ink}" style="--i:${i}"><text x="${x + 22}" y="${y + 24 + font}" font-size="${font}" font-weight="300">${name}</text>${size ? `<text x="${x + 22}" y="${y + 46 + font}" font-size="12" opacity=".7">${size}</text>` : ''}</g>`).join('');
  return `<svg viewBox="0 0 640 640" role="img" aria-label="墨水屏桌面小应用"><defs><filter id="wob" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency=".011" numOctaves="2" seed="7"/><feDisplacementMap in="SourceGraphic" scale="15"/></filter></defs><g class="lg-rings">${Array.from({length: 13}, (_, i) => ring(i)).join('')}</g><g class="lg-tiles" filter="url(#wob)">${tiles}</g><g class="lg-words">${words}</g></svg>`;
}
function loginPage() {
  const q = new URLSearchParams(location.search).get('login_error');
  $('#root').innerHTML = `<main class="lg"><section class="lg-copy"><strong class="brand-btn"><span class="brand-mark">N4</span>NOTE4 创作台</strong><div class="lg-mid"><div class="lg-num num"><b>64</b><i>KB</i><span>装下一整块桌面墨水屏</span></div><h1>说一句话，给墨水屏做个小应用。</h1><p>番茄钟、天气看板、电脑定时同步桌贴、端侧语音管家。网页里先试玩，发布后断网也能常显。</p>${q ? `<p class="err">${esc(q)}</p>` : ''}<div class="lg-go"><a class="btn solid" href="/api/auth/sso">微信登录</a><button type="button" class="btn soft" data-act="promoVideo"><span class="play-tri" aria-hidden="true"></span>62 秒实机短片</button><button type="button" class="btn" data-act="demo">1 分钟演示</button></div></div></section><figure class="lg-art">${inkArt()}</figure></main>`;
}

let lastFocusSync = 0, lastCredCheck = 0;
function checkVoiceCredLiveness(isBoot = false) {
  if (!S.aiCred?.configured) return;
  const minGap = isBoot ? 60000 : 180000;
  const now = Date.now();
  if (!isBoot && now - lastCredCheck < minGap) return;
  lastCredCheck = now;
  verifyLocalVoiceCred({
    api, usb, tell, minAgeMs: minGap,
    onRevoked: () => { S.aiCred = null; render(); },
  }).then(r => {
    if (r?.valid && r.cred) S.aiCred = r.cred;
  }).catch(() => {});
}

window.addEventListener('focus', () => {
  checkVoiceCredLiveness(false);
  if (!S.user || S.config?.dev_mode) return;
  if (Date.now() - lastFocusSync < 30000) return;
  lastFocusSync = Date.now();
  loadDevices().then(renderTopbar).catch(() => {});
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) checkVoiceCredLiveness(false);
});
document.addEventListener('focusin', captureAgentView);
document.addEventListener('scroll', event => { if (event.target?.id === 'agentPanel') captureAgentView(); }, true);
document.addEventListener('toggle', event => { if (event.target?.closest?.('#agentMount')) captureAgentView(); }, true);
window.addEventListener('pagehide', () => { captureAgentView(); stopFollow(); });
window.addEventListener('pageshow', event => {
  if (!event.persisted || S.view !== 'app') return;
  const task = currentAgentTask();
  if (ACTIVE.includes(task?.state)) follow(task);
  else if (task) watchFollowUp(task);
  scheduleRepairExpiry();
});

async function boot() {
  S.config = await api('/config');
  S.user = (await api('/auth/me')).user;
  S.aiCred = readLocalVoiceCred();
  projectTargets = createStudioTargets({api: (...args) => api(...args), openModal,
    getContext: () => ({view: S.view, userId: S.user?.id, work: S.work, task: currentAgentTask(), devices: S.devices,
      dirty: sourceDirty(), busy: !!S.pendingMsg || ACTIVE.includes(currentAgentTask()?.state)}),
    onSelection: () => { if (projectTargets.usesTargetPublish || projectTargets.state.compare) clearTimeout(tickTimer); else animateLoop(); renderAgentWorkspace(); renderLive(); },
    download: (url, name) => { const a = document.createElement('a'); a.href = url; a.download = name; a.click(); }});
  targetPackageImporter = createTargetPackageImporter({api: (...args) => api(...args), openModal,
    getContext: () => ({view: S.view, userId: S.user?.id, work: S.work, dirty: sourceDirty(), busy: !!S.pendingMsg || ACTIVE.includes(currentAgentTask()?.state)}),
    download: (url, name) => { const a = document.createElement('a'); a.href = url; a.download = name; a.click(); }});
  // Independent reads go out together: first paint no longer waits for four sequential round-trips.
  const [, , taskList] = await Promise.all([loadWorks(), loadDevices().catch(() => {}), api('/ai/tasks')]);
  const active = taskList.tasks.find(t => ACTIVE.includes(t.state));
  const id = active?.work_id ?? location.hash.slice(1);
  if (id && S.works.some(w => w.id === id && w.spec.kind === 'js')) await openWork(id);
  else render();
  if (active) follow(active);
  checkVoiceCredLiveness(true);
}

boot().catch(e => {
  if (e.status === 401) return loginPage();
  $('#root').innerHTML = `<main class="shell"><div class="notice-bar warn"><span class="small">暂时无法打开创作台：${esc(e.message)}，请检查本地服务是否已启动。</span></div></main>`;
});

let clipboardImport;
watchShareClipboard(ref => {
  clipboardImport?.remove();
  if (!ref) return;
  clipboardImport = document.createElement('a');
  clipboardImport.className = 'studio-clipboard-import btn solid';
  clipboardImport.href = './wish.html#paste=' + encodeURIComponent(ref.link ?? ref.code);
  clipboardImport.textContent = '导入剪贴板作品';
  clipboardImport.addEventListener('click', event => {
    if (!event.isTrusted || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (sourceDirty()) { event.preventDefault(); tell('请先保存源码草稿，再打开轻量作品导入'); return; }
    try { sessionStorage.setItem(CLIPBOARD_IMPORT, String(Date.now())); } catch {}
  });
  document.body.append(clipboardImport);
});
