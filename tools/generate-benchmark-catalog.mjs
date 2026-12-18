import {readFile, writeFile} from 'node:fs/promises';

const examples = new URL('../examples/', import.meta.url);
const fileNames = ['manifest.json', 'project.md', 'state.js', 'logic.js', 'ui.js', 'tests/playtest.json'];
const catalog = [['sokoban-v22', 'levels.json'], ['dungeon-v22', 'levels.json'], ['pomodoro-v22', 'data.json']];
const benchmarks = await Promise.all(catalog.map(async ([id, dataFile]) => {
  const files = Object.fromEntries(await Promise.all([...fileNames, dataFile].map(async path =>
    [path, await readFile(new URL(id + '/' + path, examples), 'utf8')])));
  return {id, title: JSON.parse(files['manifest.json']).title, files};
}));
const output = new URL('benchmarks.generated.json', examples);
const contents = JSON.stringify(benchmarks, null, 2) + '\n';
if (process.argv.includes('--check')) {
  if (await readFile(output, 'utf8') !== contents) throw Error('Benchmark catalog stale; run node tools/generate-benchmark-catalog.mjs');
} else await writeFile(output, contents);
