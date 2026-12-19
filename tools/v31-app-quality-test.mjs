import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {encode} from '../server/node_modules/fast-png/lib/index.js';
import sdk from '../web/note4-sdk.json' with {type: 'json'};
import {qualityProject, resolveNamedRows, checkQualityViews, legacyQualitySource, nextQualityData, resolveRoomGrid} from '../shared/unified-app/quality-project.mjs';
import {displayGlyphs} from '../shared/unified-app/counter-display.mjs';
import {fixtures, views} from './dual-quality-fixtures.mjs';

const here = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const option = name => args.find(x => x.startsWith(name + '='))?.slice(name.length + 1);
const repo = resolve(option('--repo') ?? here);
const out = option('--output');
const live = args.includes('--live');
const stage = existsSync(join(repo, 'server/src/app-layout.ts'));
const interactions = existsSync(join(repo, 'server/src/app-ui.ts'));
const modelKeys = ['MODEL_NAME', 'MODEL_BASE_URL', 'MODEL_API_KEY'];
if (live && modelKeys.some(key => !process.env[key])) {
  throw Error('Live evaluation requires MODEL_NAME, MODEL_BASE_URL and MODEL_API_KEY.');
}
if (out && !existsSync(out)) throw Error('--output must be an existing directory');

const briefs = [
  ['timer', '做一个十分钟专注计时器，确认键开始或暂停。', '专注', '10:00', '09:59'],
  ['weather', '做一个天气桌面卡，清楚标注示例数据，确认键切换今天和明天。', '示例天气', '24 C', '22 C'],
  ['words', '做一张极简背词闪卡，确认键看释义。', '闪卡', 'focus', '专注'],
  ['water', '做一个饮水记录，确认键增加一杯。', '今日饮水', '0 / 8', '1 / 8'],
  ['score', '做一个双队记分牌，用确认键给当前队加一分。', '比赛记分', '0 : 0', '1 : 0'],
];
const temp = await mkdtemp(join(tmpdir(), 'note-v31-app-quality-'));
let storage;
try {
  const core = join(temp, 'core.mjs');
  await build({stdin: {resolveDir: repo, contents: [
    "export {Platform} from './server/src/index.ts';",
    "export {defaults, buildFontPreamble, ensureVoiceComponentSource} from './server/src/compiler.ts';",
    "export {runAgent} from './server/src/agent.ts';",
    "export {compactContext} from './server/src/context.ts';",
    "export {runCheckDirect} from './server/src/vm-check.ts';",
    "export {JS_LAYOUT_RECIPES} from './server/src/js-templates.ts';",
    "export {Note4Vm} from './web/vm.js';",
    ...(stage ? ["export {validateAppLayout} from './server/src/app-layout.ts';"] : []),
    ...(interactions ? ["export {APP_UI_SOURCE} from './server/src/app-ui.ts';"] : []),
  ].join('\n')}, outfile: core, bundle: true, platform: 'node', format: 'esm', target: 'node24',
  loader: {'.wasm': 'binary'}, nodePaths: [join(here, 'server/node_modules')]});
  const api = await import(pathToFileURL(core));
  const {createStorage} = await import(pathToFileURL(join(repo, 'server/scripts/storage.mjs')));
  storage = createStorage(':memory:');
  const env = {DEV_MODE: 'true', ...(live ? Object.fromEntries(modelKeys.map(key => [key, process.env[key]])) : {})};
  const platform = new api.Platform(storage.ctx, env);
  const auth = {id: 'dev-user', works: null};
  const vm = await api.Note4Vm.create(readFileSync(join(repo, 'wasm/note4_vm.wasm')),
    readFileSync(join(repo, 'firmware/main/js_font16.bin')), 300, readFileSync(join(repo, 'firmware/main/js_fonts_aa.bin')));
  const helpers = api.JS_LAYOUT_RECIPES.split('\n').filter(line => line.startsWith('function ')).join('\n');
  if (stage && !live && repo === resolve(here)) {
    for (const {rows} of Object.values(fixtures)) assert.deepEqual(qualityProject(rows), rows);
    for (const [name, {rows, ids}] of Object.entries(fixtures)) {
      const named = Object.fromEntries(rows.map(([title, value, ...keys], i) => [ids[i], [title, value, ...keys.map(k => ids[k])]]).reverse());
      assert.deepEqual(resolveNamedRows(named, ids), rows);
      named[ids[0]][2] = 'missing';
      assert.throws(() => resolveNamedRows(named, ids), /name a state/);
      assert.deepEqual(checkQualityViews(rows, views[name]), views[name]);
    }
    const badView = structuredClone(views.cockpit);
    const asciiFont = readFileSync(join(here, 'firmware/main/zectrix_ascii_font_8x16.h'), 'utf8');
    const nextData = nextQualityData(fixtures.water.rows, views.water, asciiFont, {ids: ['drop', 'plus'], paths: [[[1,1,2,2]]]});
    assert.ok(nextData.includes(displayGlyphs['8'][1].match(/../g).map(byte => '0x' + byte).join(',')));
    assert.match(nextData, /text_font\[\]\[16\].*\n\{0x0000,0x0000,0x4000/);
    badView[0][4] = '>';
    assert.throws(() => checkQualityViews(fixtures.cockpit.rows, badView), /SDK pictogram/);
    badView[0][4] = 'clock';
    badView[0][2] = 101;
    assert.throws(() => checkQualityViews(fixtures.cockpit.rows, badView), /gauge/);
    assert.throws(() => qualityProject([['Start', '0', 0, 1, 0], ['One', '1', 1, 2, 1],
      ['Two', '2', 1, 2, 2]]), /back to state 0/);
    assert.throws(() => qualityProject([['Start', '0', 0, 1, 0], ['One', '1', 0, 1, 3]]), /existing state/);
    const {rows: roomRows, rooms, grid} = fixtures.game;
    assert.deepEqual(resolveRoomGrid(grid, roomRows, rooms).map(view => view[2]), [1, 5, 9, 6]);
    assert.throws(() => resolveRoomGrid(['#A##', '#B#T', '#C##'], roomRows, rooms), /share an edge/);
    assert.throws(() => resolveRoomGrid(['####', 'ABC#', '#T##'], roomRows, rooms), /one cell down/);
    assert.throws(() => resolveRoomGrid(['#A##', '#BT#', '#A##'], roomRows, rooms), /exactly once/);
    const changedPlace = roomRows.map((row, i) => i === 1 ? ['Room B', ...row.slice(1)] : row);
    assert.throws(() => resolveRoomGrid(grid, changedPlace, rooms), /same place title/);
    const noOpen = roomRows.map((row, i) => i === 1 ? [...row.slice(0, 4), i] : row);
    assert.throws(() => resolveRoomGrid(grid, noOpen, rooms), /open adjacent treasure/);
    const wrongIcon = structuredClone(views.game);
    wrongIcon[1][6] = 'next';
    assert.throws(() => checkQualityViews(roomRows, wrongIcon), /invalid room view/);
    const titleStems = title => {
      const rows = roomRows.map(row => [title, ...row.slice(1)]);
      assert.equal(vm.start(legacyQualitySource(rows, views.game, api.APP_UI_SOURCE), {}, 'clear'), 0, vm.log());
      const pixels = vm.pixels(false);
      return Math.max(...Array.from({length: 20}, (_, y) => {
        let stems = 0, previous = false;
        for (let x = 66; x < 86; x++) {
          const ink = pixels[(17+y)*400+x] < 8;
          if (ink && !previous) stems++;
          previous = ink;
        }
        return stems;
      }));
    };
    assert.equal(titleStems('m'), 3, 'lowercase m in the NOTE4 title must show three stems');
    assert.equal(titleStems('n'), 2, 'lowercase n in the NOTE4 title must show two stems');
    const long = '很长的远程标题 '.repeat(60);
    const adapters = [
      ['repo', 'public', 'https://api.github.com/repos/owner/repo', 'full_name', {full_name: long, stargazers_count: 4}, {full_name: '', stargazers_count: 0}],
      ['weather', 'public', 'https://api.open-meteo.com/v1/forecast', 'current.title', {current: {title: long}}, {current: {}}],
      ['hotboard', 'public', 'https://uapis.cn/api/v1/misc/hotboard', 'list.0', {list: [long]}, {list: []}],
      ['push', 'relay', null, 'state.title', {ok: true, state: {title: long}, messages: []}, {ok: true, state: {}, messages: []}],
    ];
    for (const [id, mode, url, path, fresh, empty] of adapters) {
      const source = helpers + `
        var state="loading",title="",last=0,count=0;
        function draw(){ui.clear(15);ui.font("serif");label(16,16,368,state,0,false);
          ui.font("sans");block(16,56,368,96,title,0);label(16,250,368,String(count),0,false);ui.present();}
        function request(){net.request({key:"feed",url:${url ? JSON.stringify(url) : 'N4_RELAY'}});}
        function on_start(){draw();request();}
        function on_key(k){if(k==="ok"){count++;draw();request();}}
        function on_net(k,s,b){var r=net.result(s),v=r.ok?JSON.parse(b):null,p=${JSON.stringify(path.split('.'))};
          for(var i=0;v&&i<p.length;i++)v=v[p[i]];
          title=typeof v==="string"?v:"";state=r.stale?"stale":r.ok?(title?"fresh":"empty"):(s===0?"offline":"error");
          if(state==="fresh")last++;draw();}
        function on_playtest_state(){return JSON.stringify({state:state,last:last,count:count});}`;
      const response = (status, body, expect) => ({type: 'net_mock', online: true, responses: {feed: {status, body}}, expect: {state: expect}});
      const key = (count, state, last) => ({type: 'key', key: 'ok', expect: {state: {state, last, count}}});
      const steps = [response(200, fresh, {state: 'fresh', last: 1}),
        response(sdk.adapterStatuses.stale, fresh), key(1, 'stale', 1), response(200, empty),
        key(2, 'empty', 1), response(408), key(3, 'error', 1), response(429), key(4, 'error', 1),
        response(403), key(5, 'error', 1), {type: 'net_mock', online: false}, key(6, 'offline', 1)];
      const spec = {js: {conn_mode: mode, sdk_abi: sdk.abi, files: {'ui.js': source,
        'tests/playtest.json': JSON.stringify({cases: [{id: 'adapter-states', regression: true, steps}]})}}};
      const green = await api.runCheckDirect(spec);
      assert.equal(green.finish_gate_passed, true, green.layout_errors?.join('\n'));
      assert.deepEqual(green.regression_cases, ['adapter-states']);
      const evidence = await api.runCheckDirect(spec, undefined, {steps});
      assert.equal(evidence.initial.state.state, 'loading');
      assert.equal(evidence.ok, true, evidence.error);
      if (mode === 'public') {
        const bad = await api.runCheckDirect(spec, undefined, {steps: [response(sdk.adapterStatuses.stale, {})]});
        assert.equal(bad.ok, false);
        assert.equal(bad.fix_hints[0].code, 'API_INVALID_FIXTURE');
      }
      const overflow = {...spec, js: {...spec.js, files: {...spec.js.files,
        'ui.js': source.replace('block(16,56,368,96,title,0)', 'ui.text(16,270,title,1,0,368)')}}};
      await assert.rejects(api.runCheckDirect(overflow), error =>
        error.fix_hints?.[0]?.code === 'SCREEN_BOUNDS' && /remote text/.test(error.fix_hints[0].fix));
      if (id === 'repo') {
        await assert.rejects(api.runCheckDirect({...spec, js: {...spec.js, sdk_abi: sdk.abi + 1}}), error =>
          error.fix_hints?.[0]?.code === 'SDK_UNSUPPORTED_ABI');
        const unknown = {...spec, js: {...spec.js, files: {...spec.js.files, 'ui.js': source + '\nfunction future(){ui.futureDraw();}'}}};
        await assert.rejects(api.runCheckDirect(unknown), error => error.fix_hints?.[0]?.subject === 'ui.futureDraw');
        const missingHelper = {...spec, js: {...spec.js, files: {...spec.js.files,
          'ui.js': 'function on_start(){label(16,16,368,"Title",0,false);}'} }};
        await assert.rejects(api.runCheckDirect(missingHelper), error =>
          error.fix_hints?.[0]?.code === 'JS_UNDEFINED_HELPER' && error.fix_hints[0].subject === 'label');
      }
    }
    console.log('ok adapter quality: three public adapters and relay pass 13-step WASM regressions; long-text overflow, malformed stale fixtures and unsupported SDK fail with repair hints');
  }
  const box = (region, kind, y, h, purpose, chars, font) =>
    ({region, kind, x: 16, y, w: 368, h, purpose, text: {font, chars, lines: 1}});
  const layout = (title, font) => ({screens: [{id: 'main', components: [
    box('header', 'title', 16, 26, title, 8, 'serif'),
    box('main', 'metric', 88, 76, '显示当前内容', 10, font),
    box('footer', 'action', 260, 24, '确认操作', 8, 'sans'),
  ], ...(interactions ? {actions: [{input: 'ok', target: 'main', primary: true, pictogram: {icon: 'next', x: 16, y: 262}}]} : {})}]});
  const code = (spec, title, first, second) => {
    const [heading, primary, action] = spec.screens[0].components;
    const label = ({x, y, w, text}, value, center) => `ui.font('${text.font}');label(${x},${y},${w},${value},0,${center});`;
    return helpers + '\n' + (api.APP_UI_SOURCE ?? '') + '\nvar n=0;function on_start(){ui.clear(15);' + label(heading, JSON.stringify(title), false)
      + label(primary, `n?${JSON.stringify(second)}:${JSON.stringify(first)}`, true)
      + label(action, '"确认切换"', true) + (interactions ? 'n4Icon("next",16,262,0);' : '') + 'ui.present();}\nfunction on_key(k){if(k==="ok"){n=1-n;on_start();}}'
      + (interactions ? '\nfunction on_playtest_state(){return JSON.stringify({screen:"main"});}' : '');
  };
  const blank = 'function on_start(){ui.clear(0);ui.present();}function on_key(){on_start();}';

  if (stage && !live) {
    const valid = layout('计时', 'display_lg');
    if (repo === resolve(here)) {
      const iconBudget = structuredClone(valid);
      iconBudget.screens[0].components[2] = {...iconBudget.screens[0].components[2], kind: 'icon', icon: 'plus'};
      assert.equal(api.validateAppLayout(iconBudget).screens[0].components[2].text, undefined);
      iconBudget.screens[0].components[2].y = 270;
      assert.throws(() => api.validateAppLayout(iconBudget), /inside the footer region/);
    }
    for (const [edit, error] of [
      [spec => { spec.screens[0].components[1].w = 390; }, /fit x=16..384/],
      [spec => { spec.screens[0].components[1].y = 89; }, /2px grid/],
      [spec => { spec.screens[0].components[1].text.lines = 3; }, /does not fit/],
      [spec => { spec.screens[0].components.push({...spec.screens[0].components[1]}); }, /overlaps/],
      [spec => { spec.screens.push(spec.screens[0]); }, /duplicate screen id/],
    ]) {
      const spec = structuredClone(valid);
      edit(spec);
      assert.throws(() => api.validateAppLayout(spec), error);
    }
    const check = async (source, refresh = 'clear') => api.runCheckDirect({js: {source, refresh}});
    const barelyVisible = 'function on_start(){ui.clear(11);ui.rect(16,16,80,24,8);ui.present();}function on_key(){on_start();}';
    assert.equal((await check(barelyVisible)).finish_gate_passed, true);
    assert.match((await check(barelyVisible, 'tuned')).layout_errors[0], /tones 8\.\.11.*tuned/);
    assert.equal((await check(barelyVisible.replace('ui.present()', 'ui.present("clear")'), 'tuned')).finish_gate_passed, true);
    const darkOnKey = 'function on_start(){ui.clear(15);ui.rect(16,16,80,24,0);ui.present();}function on_key(k){if(k==="up"){ui.clear(0);ui.present();}else on_start();}';
    assert.match((await check(darkOnKey)).layout_errors[0], /key:up.*Blank screen/);
    const crowded = 'function on_start(){ui.clear(15);for(var x=0;x<400;x+=8)ui.rect(x,0,4,300,0);ui.present();}function on_key(){on_start();}';
    const grid = crowded.replace('for(var x=0;x<400;x+=8)ui.rect(x,0,4,300,0);',
      'for(var y=0;y<300;y+=4)for(var x=(y%8?4:0);x<400;x+=8)ui.rect(x,y,4,4,0);');
    assert.match((await check(grid)).layout_hints[0], /Crowded frame/);
    const refreshSource = 'var n=0;function draw(clear){ui.clear(15);ui.rect(20+n,20,24,24,0);if(clear)ui.present("clear");else ui.present();}' +
      'function on_start(){ui.tick(100);draw(false);}function on_key(k){if(k==="ok")n=1-n;draw(k==="back");}';
    const steps = [...Array.from({length: 30}, () => ({type: 'key', key: 'ok'})),
      {type: 'key', key: 'back', expect: {changed: false}}, {type: 'key', key: 'ok'}];
    const runRefresh = (source, refresh = 'fast') => api.runCheckDirect({js: {source, refresh}}, undefined, {steps});
    const fast = await runRefresh(refreshSource);
    assert.equal(fast.ok, true, fast.error);
    assert.equal(fast.initial.waveform, 'partial');
    assert.deepEqual(fast.steps.slice(-3).map(step => step.waveform), ['partial', 'full', 'partial']);
    assert.equal(fast.einkSummary.waveformBudget.maxStreak, 31);
    assert.equal(fast.einkSummary.waveformBudget.redundantFull, 1);
    assert.match(fast.einkSummary.waveformBudget.hints[0], /30 consecutive/);
    const slow = await runRefresh(refreshSource.replace('ui.tick(100)', 'ui.tick(1000)'));
    assert.deepEqual(slow.steps.slice(-3).map(step => step.waveform), ['rebase', 'full', 'partial']);
    assert.equal(slow.einkSummary.waveformBudget.maxStreak, 30);
    const flash = await runRefresh(refreshSource, 'flash');
    assert.deepEqual(flash.steps.slice(-3).map(step => step.waveform), ['rebase', 'full', 'rebase']);
    const clear = await runRefresh(refreshSource, 'clear');
    assert.equal(clear.einkSummary.waveformBudget.full, 33);
    const finish = await check(refreshSource, 'clear');
    assert.equal(finish.finish_gate_passed, true);
    assert.match(finish.layout_hints.join('\n'), /unchanged frame requested a full refresh/);
    console.log('ok validation: bounds, alignment, text budgets, overlap and IDs; dark blank frames and waveform contrast block, density advises');
  }

  if (interactions && !live) {
    const sdk = await platform.callTool('get_ui_kit', {}, auth);
    assert.equal(sdk.icons.length, repo === resolve(here) ? 14 : 11);
    if (repo === resolve(here)) for (const icon of ['gauge', 'chest', 'restart']) assert.ok(sdk.icons.includes(icon));
    assert.equal(sdk.components.length, 6);
    const layoutSpec = layout('计时', 'display_lg');
    const second = {...structuredClone(layoutSpec.screens[0]), id: 'detail'};
    layoutSpec.screens[0].actions[0].target = 'detail';
    second.actions[0].target = 'detail';
    layoutSpec.screens.push(second);
    assert.throws(() => api.validateAppLayout(layoutSpec), /no device-key route back to main/);
    second.actions[0].target = 'main';
    second.actions[0].pictogram.icon = 'back';
    second.actions.push({input: 'up', target: 'main'}, {input: 'tap', target: 'main', x: 25, y: 271});
    const missing = structuredClone(layoutSpec);
    delete missing.screens[0].actions[0].pictogram;
    assert.doesNotThrow(() => api.validateAppLayout(missing));
    missing.screens[0].actions[0].pictogram = {icon: 'next', x: 16, y: 280};
    assert.doesNotThrow(() => api.validateAppLayout(missing));
    const appLayout = api.validateAppLayout(layoutSpec);
    const source = sdk.source + `
      var screen="main";
      function on_start(){ui.clear(15);
        n4Header(16,16,368,"练习","clock");n4Tabs(16,50,368,["首页","详情"],screen==="main"?0:1);
        if(screen==="main"){n4StatCard(16,86,368,96,"12","次");n4List(16,192,368,40,["查看详情"],0,0);}
        else{n4Dialog(16,88,368,110,"练习完成","返回","back");}
        n4KeyHints(16,260,368,screen==="main"?"next":"back","确认");ui.present();
      }
      function on_key(k){if(k==="ok"){screen=screen==="detail"?"main":"detail";on_start();}if(k==="up"&&screen==="detail"){screen="main";on_start();}}
      function on_touch(k,x,y){if(k==="tap"&&x===25&&y===271){on_key("up");}}
      function on_playtest_state(){return JSON.stringify({screen:screen});}
    `;
    const verify = s => api.runCheckDirect({js: {source: s, refresh: 'fast'}}, undefined, {appLayout});
    const checked = await verify(source);
    assert.equal(checked.finish_gate_passed, true, checked.layout_errors?.join('\n'));
    assert.deepEqual(checked.verified_actions, ['main ok → detail', 'detail ok → main', 'detail up → main', 'detail tap(25,271) → main']);
    assert.deepEqual(checked.verified_icons, ['main', 'detail']);
    const textOnly = await verify(source.replace('screen==="main"?"next":"back","确认"', 'screen==="main"?"next":null,"确认"'));
    assert.equal(textOnly.finish_gate_passed, true);
    assert.deepEqual(textOnly.verified_actions, checked.verified_actions);
    assert.match(textOnly.layout_hints.join('\n'), /Pictogram detail/);
    const broken = await verify(source.replace('on_key("up");', 'return;'));
    assert.match(broken.layout_errors[0], /Interaction detail tap.*Frozen Playtest frame/);
    const frozenKey = await verify(source.replace('if(k==="up"&&screen==="detail"){screen="main";on_start();}', ''));
    assert.match(frozenKey.layout_errors[0], /Interaction detail up → main: replay step 2 \(key "up" on "detail"\).*Expected screen "main"; observed "detail".*on_key\("up"\).*without waiting for a tick or network response/);
    const touchSpec = structuredClone(layoutSpec);
    Object.assign(touchSpec.screens[1].actions[2], {x: 16, y: 250, w: 40, h: 40});
    touchSpec.screens[1].actions.push({input: 'back', target: 'main'}, {input: 'long_ok', target: 'main'});
    const hitbox = structuredClone(touchSpec);
    hitbox.screens[1].actions[2].w = 39;
    assert.throws(() => api.validateAppLayout(hitbox), /40×40/);
    hitbox.screens[1].actions[2].w = 40;
    hitbox.screens[1].actions.push({input: 'tap', target: 'main', x: 55, y: 250, w: 40, h: 40});
    assert.throws(() => api.validateAppLayout(hitbox), /overlaps another touch target/);
    hitbox.screens[1].actions.pop();
    hitbox.screens[1].actions[2].y = 261;
    assert.throws(() => api.validateAppLayout(hitbox), /within 400×300/);
    const noKeyReturn = structuredClone(touchSpec);
    noKeyReturn.screens[1].actions[0].target = 'detail';
    noKeyReturn.screens[1].actions.splice(1, 1);
    assert.throws(() => api.validateAppLayout(noKeyReturn), /no device-key route back/);
    const touchLayout = api.validateAppLayout(touchSpec);
    const fullHitbox = source.replace('x===25&&y===271', 'x>=16&&x<56&&y>=250&&y<290')
      .replace('k==="up"&&screen==="detail"', '(k==="up"||k==="back"||k==="long_ok")&&screen==="detail"');
    const verifyTouch = s => api.runCheckDirect({js: {source: s, refresh: 'fast'}}, undefined, {appLayout: touchLayout});
    const touchChecked = await verifyTouch(fullHitbox);
    assert.equal(touchChecked.finish_gate_passed, true);
    assert.deepEqual(touchChecked.verified_actions.slice(-2), ['detail back → main', 'detail long_ok → main']);
    const centerOnly = fullHitbox.replace('x>=16&&x<56&&y>=250&&y<290', 'x===36&&y===270');
    assert.match((await verifyTouch(centerOnly)).layout_errors[0], /tap at \(16,250\) did not verify/);
    const asyncSource = source.replace('screen=screen==="detail"?"main":"detail";on_start();',
      'net.request({key:"action",url:"https://example.test/action"});')
      + 'function on_net(k,st,b){if(st===200){screen=screen==="detail"?"main":"detail";on_start();}}';
    const asyncSpec = {js: {source: asyncSource.replace('if(k==="up"&&screen==="detail")',
      'if(k==="down"){screen="detail";on_start();}if(k==="up"&&screen==="detail")'), refresh: 'fast'}};
    const verifyAsync = mockNet => api.runCheckDirect(asyncSpec, mockNet, {appLayout});
    assert.deepEqual((await verifyAsync({action: {body: {}}})).verified_actions, checked.verified_actions);
    assert.deepEqual((await verifyAsync({'*': {body: {}}})).verified_actions, checked.verified_actions);
    for (const mockNet of [undefined, {action: {status: 404}}]) {
      assert.match((await verifyAsync(mockNet)).layout_errors[0], /Interaction main ok.*Frozen Playtest frame/);
    }
    console.log('ok review: action replay delivers keyed and wildcard mock responses without treating failed requests as navigation');
    console.log('ok SDK and navigation: six components render; unreachable return and dead tap rejected; device paths replayed');
  }

  const results = [];
  for (const [id, message, title, first, second] of briefs) {
    const work = platform.save(auth.id, api.defaults('js'));
    const task = {id, owner: auth.id, work_id: work.id, base_rev: work.rev, message, state: 'queued', steps: []};
    platform.put('task', task);
    const spec = layout(title, id === 'words' ? 'sans' : 'display_lg');
    const write = (source, rev = work.rev) => ({name: 'patch_fields', args: {work_id: work.id, base_rev: rev, changes: {title, 'js.source': source}}});
    const good = code(spec, title, first, second);
    if (!live) {
      platform.router.backends = () => [{context_tokens: 32768, max_output_tokens: 4096}];
      const bad = structuredClone(spec); bad.screens[0].components[1].y = 282;
      const stageCalls = stage ? [write(good), {name: 'layout_spec', args: bad},
        [{name: 'layout_spec', args: spec}, write(good)]] : [];
      const turns = [...stageCalls, write(id === 'timer' ? blank : good), '完成。'];
      if (stage && id === 'timer') turns.push(write(good, work.rev + 1), '已修复。');
      platform.router.complete = async (_key, payload) => {
        if (stage && turns.length === (id === 'timer' ? 4 : 2)) {
          assert.deepEqual(JSON.parse(payload.messages.at(-2).content).layout_spec, spec);
          assert.match(JSON.parse(payload.messages.at(-1).content).error, /Wait for the accepted spec/);
        }
        const item = turns.shift();
        assert.ok(item, 'Unexpected model call for ' + id);
        const reply = typeof item === 'string' ? {content: item} :
          {content: '', tool_calls: (Array.isArray(item) ? item : [item]).map(({name, args}, index) => ({
            id: id + '-' + turns.length + '-' + index, type: 'function', function: {name, arguments: JSON.stringify(args)},
          }))};
        return {data: {choices: [{message: {role: 'assistant', ...reply}}]}, route: {known_tokens: 0, request_attempts: 1}};
      };
    }
    await api.runAgent(platform, task, auth);
    const done = platform.get('task', id);
    if (!live) {
      assert.equal(done.state, 'completed', done.error);
      if (stage) {
        assert.match(done.steps[0].result.error, /valid layout_spec/);
        assert.match(done.steps[1].result.error, /inside the main region/);
        assert.deepEqual(done.layout_spec, spec);
        const compacted = api.compactContext('system', {}, work, [], done.steps, [], undefined, done.layout_spec);
        assert.deepEqual(JSON.parse(compacted[1].content).layout_spec, spec);
        if (id === 'timer') assert.ok(done.steps.some(step => /Blank screen/.test(step.result.error ?? '')));
        if (interactions) {
          const current = platform.work(auth.id, work.id);
          const report = await platform.checkWork(auth.id, work.id, current.rev);
          assert.deepEqual(report.js.verified_actions, ['main ok → main']);
          const renamed = platform.save(auth.id, {...current.spec, title: title + ' 改名'}, work.id, current.rev);
          assert.deepEqual((await platform.checkWork(auth.id, work.id, renamed.rev)).js.verified_actions, ['main ok → main']);
          const followUp = await platform.createTask(auth, {work_id: work.id, base_rev: renamed.rev, message: '如何操作？'}).json();
          assert.deepEqual(followUp.layout_spec, spec);
          const edited = platform.save(auth.id, {...renamed.spec, js: {...renamed.spec.js, source: good + '\n// changed'}}, work.id, renamed.rev);
          assert.equal((await platform.checkWork(auth.id, work.id, edited.rev)).js.verified_actions, undefined);
        }
      }
    }
    const js = platform.work(auth.id, work.id).spec.js;
    const ran = js && vm.start(api.buildFontPreamble(js.font) + api.ensureVoiceComponentSource(js.source), {}, js.refresh) === 0 && vm.dirty();
    const pixels = ran ? vm.pixels(false) : null;
    const usable = !!(pixels?.some(pixel => pixel !== pixels[0]) && !vm.oob().count);
    if (out && pixels) {
      await writeFile(join(out, id + '.png'), encode({width: 400, height: 300, depth: 8, channels: 1, data: pixels.map(v => v * 17)}));
    }
    const passed = done.state === 'completed' && done.check?.js?.finish_gate_passed === true;
    const diagnostic = live && !passed ? (done.error ?? done.steps?.findLast(step => step.result?.ok === false)?.result?.error) : undefined;
    results.push({id, passed, usable, calls: done.model_calls, staged: !!done.layout_spec,
      ...(diagnostic ? {error: diagnostic.replaceAll(process.env.MODEL_API_KEY, '[redacted]').replace(/sk-[a-zA-Z0-9_-]+/g, '[redacted]').slice(0, 350)} : {})});
    if (stage && !live) assert.ok(passed && usable, id);
    console.log(id + ': ' + JSON.stringify(results.at(-1)));
    if (out) await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
  }
  console.log(`${live ? 'Live' : 'Offline fixture'}: ${results.filter(r => r.passed).length}/${briefs.length} Finish Gate, ${results.filter(r => r.usable).length}/${briefs.length} nonblank in-bounds first frame`);
} finally {
  storage?.close();
  await rm(temp, {recursive: true, force: true});
}
