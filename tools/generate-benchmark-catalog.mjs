import {readFile, writeFile} from 'node:fs/promises';

const examples = new URL('../examples/', import.meta.url);
const fileNames = ['manifest.json', 'project.md', 'levels.json', 'state.js', 'logic.js', 'ui.js', 'tests/playtest.json'];
const benchmarks = await Promise.all(['sokoban-v22', 'dungeon-v22'].map(async id => {
  const files = Object.fromEntries(await Promise.all(fileNames.map(async path =>
    [path, await readFile(new URL(id + '/' + path, examples), 'utf8')])));
  return {id, title: JSON.parse(files['manifest.json']).title, files};
}));
const output = new URL('benchmarks.generated.json', examples);
const contents = JSON.stringify(benchmarks, null, 2) + '\n';
if (process.argv.includes('--check')) {
  if (await readFile(output, 'utf8') !== contents) throw Error('Benchmark catalog stale; run node tools/generate-benchmark-catalog.mjs');
} else await writeFile(output, contents);
