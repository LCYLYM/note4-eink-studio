import sdk from '../../web/note4-sdk.json';
import {PUBLIC_ADAPTERS} from '../../web/public-adapters.js';
import {validateAppLayout} from './app-layout';

export const ADAPTER_STARTER_TOOL = {
  name: 'start_adapter',
  description: 'Start a new editable two-screen GitHub repository card or relay document viewer, including locked offline network replay. For GitHub pass owner/repo if specified; otherwise use the sample repository.',
  parameters: {type: 'object', properties: {
    adapter: {enum: ['github_repo', 'relay']},
    repository: {type: 'string', pattern: '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'},
  }, required: ['adapter'], additionalProperties: false},
};

export function adapterStarter(adapter: string, repository = 'LCYLYM/note4-eink-studio') {
  if (adapter !== 'github_repo' && adapter !== 'relay') throw Error('Unknown adapter starter');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw Error('Use owner/repo for the GitHub repository');
  const relay = adapter === 'relay';
  const title = relay ? '推送文档' : '收藏仓库';
  const endpoint = PUBLIC_ADAPTERS.find(item => item.id === 'github_repo')!.endpoint
    .replace('{owner}/{repo}', repository);
  const source = [
    ...(relay ? ['// RELAY_JSON: {"title":"文档标题"}'] : []),
    'var screen="main", status="loading", value="", updated=0;',
    'var labels={loading:"加载中",fresh:"已更新",stale:"旧数据",empty:"暂无数据",offline:"离线",error:"加载失败",limit:"稍后重试"};',
    'function prefix(s,n){return s.slice(0,n).replace(/[\\uD800-\\uDBFF]$/,"");}',
    'function line(y,s,wrap){var tail="";if(s.length>736||ui.measure(s,1)>368){tail=wrap?"":"..";var lo=0,hi=Math.min(s.length,736),m;while(lo<hi){m=(lo+hi+1)>>1;if(ui.measure(prefix(s,m)+tail,1)<=368)lo=m;else hi=m-1;}s=prefix(s,lo);}ui.text(16,y,s+tail,1,0,368);return s.length;}',
    'function n4Icon(x,y,back){var d=back?-1:1;ui.line(x+8-4*d,y+3,x+8+4*d,y+8,0,2);ui.line(x+8+4*d,y+8,x+8-4*d,y+13,0,2);}',
    'function draw(){ui.clear(15);ui.font("serif");line(16,screen==="main"?' + JSON.stringify(title) + ':"详情");',
    'ui.font("sans");line(62,labels[status]);ui.line(16,102,384,102,0,1);',
    relay ? 'var used=line(124,value||"—",screen==="detail");if(screen==="detail"&&used<value.length)line(174,value.slice(used));'
      : 'line(124,value||"—");if(screen==="detail"&&value)line(174,"Stars "+stars);',
    'n4Icon(16,262,screen==="detail");ui.present();}',
    ...(!relay ? ['var stars=0;'] : []),
    'function request(){' + (relay ? 'if(typeof N4_RELAY==="string"&&N4_RELAY)' : '') +
      'net.request({key:"feed",url:' + (relay ? 'N4_RELAY' : JSON.stringify(endpoint)) + '});}',
    'function on_start(){draw();request();}',
    'function on_key(k){if(k==="ok"){screen=screen==="main"?"detail":"main";draw();}else if(k==="up")request();}',
    'function on_net(k,s,b){var r=net.result(s),j=null,v="";if(r.ok){try{j=JSON.parse(b);}catch(e){status="error";draw();return;}',
    relay ? 'v=j&&j.state&&j.state.title;' : 'v=j&&j.full_name;if(v)stars=j.stargazers_count;',
    'if(typeof v==="string"&&v){value=v.replace(/\\s+/g," ");status=r.stale?"stale":"fresh";if(!r.stale)updated++;}else{value="";status="empty";}}',
    'else{status=s===0||r.error==="network"?"offline":s===429||r.error==="rate-limit"?"limit":"error";}draw();}',
    'function on_playtest_state(){return JSON.stringify({screen:screen,status:status,updated:updated});}',
  ].join('\n');
  const body = (value: string) => relay ? {ok: true, state: {title: value}, messages: []}
    : {full_name: value, stargazers_count: 42};
  const long = body((relay ? '一份长文档的标题与内容 ' : repository + ' ').repeat(8));
  const response = (status: number, payload?: unknown) => ({type: 'net_mock', online: true, responses: {feed: {status, body: payload}}});
  const key = (key: string, state: Record<string, string | number>) => ({type: 'key', key, expect: {state}});
  const steps = [
    key('ok', {screen: 'detail', status: 'loading'}),
    {...response(200, long), expect: {state: {status: 'fresh', updated: 1}}},
    response(sdk.adapterStatuses.stale, long), key('up', {status: 'stale', updated: 1}),
    response(200, body('')), key('up', {status: 'empty', updated: 1}),
    response(429), key('up', {status: 'limit', updated: 1}),
    response(403), key('up', {status: 'error', updated: 1}),
    {type: 'net_mock', online: false}, key('up', {status: 'offline', updated: 1}),
    key('ok', {screen: 'main', status: 'offline'}),
  ];
  const files = {'ui.js': source, 'tests/playtest.json': JSON.stringify({cases: [{id: 'adapter-states', regression: true, steps}]})};
  const layout = validateAppLayout({screens: ['main', 'detail'].map((id, i) => ({
    id, components: [{kind: 'board', region: 'main', x: 16, y: 48, w: 368, h: 204, purpose: 'Adapter content'}],
    actions: [{input: 'ok', target: i === 0 ? 'detail' : 'main', primary: true}],
  }))});
  return {title, conn_mode: relay ? 'relay' : 'public', files, layout};
}
