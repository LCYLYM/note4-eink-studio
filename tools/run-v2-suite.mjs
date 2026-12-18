import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const suites = [
  'v22-m4-agent-core',
  'v22-m5-playtest-gate',
  'v22-m6-sokoban-benchmark',
  'v22-m7-offline-tweak',
  'v22-r2-studio-ui',
  'v23-eink-dungeon',
  'v24-recorder-benchmark',
  'v25-diff-pomodoro',
  'v26-bundle-selfheal',
  'v27-preflight-suite',
  'v31-app-quality',
  'v33-studio-review',
  'v34-offline-green-ring',
  'v34-device-sync',
  'v34-studio-device',
  'v35-studio-ecosystem',
  'v40-dual-target',
  'v40-studio-targets',
];
const cwd = fileURLToPath(new URL('../', import.meta.url));
const results = suites.map(name => {
  const start = performance.now();
  const {status, signal, error} = spawnSync(process.execPath, ['tools/' + name + '-test.mjs'], {cwd, stdio: 'inherit'});
  const seconds = ((performance.now() - start) / 1000).toFixed(2);
  const passed = status === 0;
  const detail = passed ? '' : ' (' + (error?.message ?? (signal ? 'signal ' + signal : 'exit ' + status)) + ')';
  return {name, seconds, passed, detail};
});
console.log('\nV2 suite summary:');
for (const {name, seconds, passed, detail} of results) console.log(`${passed ? 'PASS' : 'FAIL'} ${name} ${seconds}s${detail}`);
const passed = results.filter(result => result.passed).length;
console.log(`${passed}/${results.length} suites passed`);
if (passed !== results.length) process.exitCode = 1;
