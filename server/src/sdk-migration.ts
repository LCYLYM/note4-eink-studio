import {parse, type Identifier, type MemberExpression, type CallExpression} from 'acorn';
import {fullAncestor} from 'acorn-walk';
import sdk from '../../web/note4-sdk.json';
import {bundleProject, resolveBundleLine} from '../../shared/unified-app/virtual-project.mjs';
import {compile} from './compiler';
import {finishHints, type FixHint} from './finish-diagnostic';
import {assertSdkSource, unsupportedSdk} from './sdk-check';
import {checkJs} from './vm-check';

type Work = {id: string; rev: number; spec: any};
type Location = {path: string; line?: number};
type Compatibility = Location & {api: string; replacement?: string};
type SdkHint = FixHint & {code: Exclude<FixHint['code'], 'API_UNREGISTERED' | 'SCREEN_BOUNDS'>};

export type SdkMigrationInspection = {
  source_rev: number;
  from_abi: number;
  to_abi: number;
  status: 'guidance' | 'verified' | 'blocked';
  requires_approval: true;
  files: Location[];
  compatibility: Compatibility[];
  fix_hints: SdkHint[];
  evidence: 'not_checked' | 'finish_gate_passed' | 'finish_gate_failed' | 'verification_unavailable';
};

export type SdkMigrationRecord = {
  source_rev: number;
  from_abi: number;
  to_abi: number;
  applied_fixes: (Compatibility & {replacement: string})[];
  diagnostics_digest: string;
};

function sdkHints(error: unknown): SdkHint[] {
  return finishHints(error).filter((hint): hint is SdkHint => hint.code.startsWith('SDK_'));
}

export function sdkMigrationCandidate(spec: any, fromAbi: number, toAbi: number) {
  const candidate = structuredClone(spec);
  const bundle = bundleProject(spec.js);
  const edits: {path: string; line: number; start: number; end: number; value: string}[] = [];
  const fixes: SdkHint[] = [];
  let ambiguous = false;
  const locations = new Set<number>();
  const namespaces = new Set(sdk.aliases.filter(a => a.abi === fromAbi && a.removeInAbi <= toAbi).map(a => a.namespace));
  assertSdkSource(bundle.source, fromAbi, (node, hint) => {
    if (!hint.replacement || !node.loc || !node.property.loc || !namespaces.has(hint.subject.split('.')[0])) return;
    const loc = resolveBundleLine(bundle, node.loc.start.line);
    if (!loc || spec.js.files && !Object.hasOwn(spec.js.files, loc.path) ||
        node.property.loc.start.line !== node.loc.start.line || node.property.loc.end.line !== node.loc.start.line) {
      ambiguous = true;
      return;
    }
    const member = hint.replacement.split('.')[1];
    locations.add(node.start);
    fixes.push({...hint, code: 'SDK_DEPRECATED_API', ...loc});
    edits.push({path: loc.path, line: loc.line, start: node.property.loc.start.column, end: node.property.loc.end.column,
      value: node.computed ? JSON.stringify(member) : member});
  });
  fullAncestor(parse(bundle.source, {ecmaVersion: 5}), (node, _state, parents) => {
    if (!namespaces.size) return;
    if (node.type === 'ThisExpression' || node.type === 'WithStatement') ambiguous = true;
    if (node.type !== 'Identifier') return;
    const {name} = node as Identifier;
    const parent = parents.at(-2), grandparent = parents.at(-3);
    if (['eval', 'Function', 'globalThis'].includes(name)) ambiguous = true;
    if (!namespaces.has(name)) return;
    if (parent?.type === 'MemberExpression') {
      const member = parent as MemberExpression;
      if (member.property === node && !member.computed) return;
      if (member.object === node && (!member.computed || member.property.type === 'Literal')) {
        if (!locations.has(member.start) ||
            grandparent?.type === 'CallExpression' && (grandparent as CallExpression).callee === member) return;
      }
    }
    ambiguous = true;
  });
  if (!ambiguous) {
    const paths = new Set(edits.map(edit => edit.path));
    for (const path of paths) {
      const lines = (candidate.js.files?.[path] ?? candidate.js.source).split(/\r\n|\r|\n|\u2028|\u2029/);
      for (const {line, start, end, value} of edits.filter(edit => edit.path === path).sort((a, b) => b.start - a.start)) {
        const text = lines[line - 1];
        lines[line - 1] = text.slice(0, start) + value + text.slice(end);
      }
      if (candidate.js.files) candidate.js.files[path] = lines.join('\n');
      else candidate.js.source = lines.join('\n');
    }
    candidate.js.sdk_abi = toAbi;
  }
  return {candidate, fixes, ambiguous};
}

export async function inspectSdkMigration(work: Work, toAbi: number): Promise<SdkMigrationInspection> {
  if (work.spec.kind !== 'js') throw Object.assign(Error('Only JS works target the NOTE4 SDK'), {status: 422, code: 'UNSUPPORTED'});
  const fromAbi = work.spec.js.sdk_abi ?? sdk.legacyAbi;
  if (!sdk.compatibleAbis.includes(fromAbi)) throw unsupportedSdk(fromAbi);
  if (toAbi !== sdk.abi) throw unsupportedSdk(toAbi);
  const report: SdkMigrationInspection = {
    source_rev: work.rev, from_abi: fromAbi, to_abi: toAbi, status: 'guidance', requires_approval: true,
    files: [], compatibility: [], fix_hints: [], evidence: 'not_checked',
  };
  if (fromAbi === toAbi) return report;
  try {
    const {candidate, ambiguous, fixes} = sdkMigrationCandidate(work.spec, fromAbi, toAbi);
    report.fix_hints = fixes.slice(0, 8);
    report.compatibility = fixes.slice(0, 32).map(({path, line, subject, replacement}) =>
      ({path: path!, line, api: subject, replacement}));
    report.files = report.compatibility.map(({path, line}) => ({path, line}));
    if (ambiguous || fixes.length > 32) return report;
    compile(candidate, 'check');
    const result = await checkJs(candidate);
    report.status = result.finish_gate_passed ? 'verified' : 'blocked';
    report.evidence = result.finish_gate_passed ? 'finish_gate_passed' : 'finish_gate_failed';
  } catch (error) {
    report.status = 'blocked';
    report.evidence = 'finish_gate_failed';
    report.fix_hints = sdkHints(error);
  }
  return report;
}
