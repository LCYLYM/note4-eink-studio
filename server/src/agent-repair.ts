import {prepareRenameRepair, renameRecipe, type RenameRepair} from './agent-changeset';
import type {AgentRepair} from './agent-state';
import type {ProjectContractError} from './agent-symbols';

const lifetime = 10 * 60 * 1000;
const conflict = (): never => { throw Object.assign(Error('Repair unavailable for this task and revision'), {status: 409}); };
const transient = (error: any) => error?.code === 'CHECK_BUSY' || error?.status >= 500 ||
  /^JS check worker exited unexpectedly/.test(String(error?.message ?? ''));

export async function previewProjectRepair(s: any, task: any, work: any, changes: unknown, error: ProjectContractError) {
  const proposed_at = Date.now();
  const files = [...new Set(error.diagnostics.flatMap(item => [item.path, ...item.related_paths]))].sort();
  const proposal: AgentRepair = {
    proposal_id: crypto.randomUUID(),
    target: {work_id: work.id, revision: work.rev}, status: 'guidance', requires_approval: true,
    diagnostics: error.diagnostics, files: files.map(path => ({path, action: 'edit'})),
    evidence: 'not_checked', proposed_at, expires_at: proposed_at + lifetime,
  };
  const recipe = renameRecipe(changes);
  if (!recipe) return {proposal};
  let candidate;
  try { candidate = prepareRenameRepair(work.spec.js.files, recipe, work.rev); }
  catch { return {proposal}; }
  if (!candidate) return {proposal};
  proposal.files = candidate.manifest.files;
  try {
    const report = await s.checkWorkCandidate(work, {...work.spec, js: {...work.spec.js, files: candidate.files}},
      undefined, task.layout_spec);
    proposal.evidence = report.ok ? 'finish_gate_passed' : 'finish_gate_failed';
  } catch (error) {
    proposal.evidence = transient(error) ? 'verification_unavailable' : 'finish_gate_failed';
  }
  if (proposal.evidence !== 'finish_gate_passed') return {proposal};
  return {proposal: {...proposal, status: 'pending' as const}, recipe};
}

export class AgentRepairs {
  constructor(private s: any) {}

  keepRecipe(task: any, proposal: AgentRepair, recipe: RenameRepair) {
    this.s.ctx.storage.sql.exec("DELETE FROM records WHERE type='agent_repair_recipe' AND json_extract(data,'$.expires_at')<=?", Date.now());
    this.s.put('agent_repair_recipe', {id: task.id, owner: task.owner, proposal_id: proposal.proposal_id, expires_at: proposal.expires_at, recipe});
  }

  private discard(id: string) {
    this.s.ctx.storage.sql.exec("DELETE FROM records WHERE type='agent_repair_recipe' AND id=?", id);
  }

  stop(task: any) {
    const proposal = task.agent_state?.repair;
    if (!proposal || !['guidance', 'pending'].includes(proposal.status)) return;
    proposal.status = 'stopped';
    this.s.put('task', task);
    this.discard(task.id);
  }

  async decide(auth: any, id: string, baseRev: unknown, proposalId: unknown, approve: boolean) {
    const load = () => {
      const task = this.s.get('task', id);
      const proposal: AgentRepair | undefined = task?.agent_state?.repair;
      if (!proposal || task.state !== 'paused' || task.owner !== auth.id || proposal.target.work_id !== task.work_id ||
          (auth.works && !auth.works.includes(task.work_id)) || baseRev !== proposal.target.revision || proposalId !== proposal.proposal_id ||
          !['pending', 'guidance'].includes(proposal.status) || Date.now() >= proposal.expires_at) return conflict();
      const work = this.s.get('work', task.work_id);
      if (!work || work.owner !== auth.id || work.archived || work.rev !== baseRev) return conflict();
      return {task, proposal, work};
    };
    const {task, proposal, work} = load();
    if (!approve) {
      proposal.status = 'rejected';
      this.s.put('task', task);
      this.discard(id);
      return;
    }
    if (proposal.status !== 'pending' || proposal.evidence !== 'finish_gate_passed') return conflict();
    const record = this.s.get('agent_repair_recipe', id);
    if (record?.proposal_id !== proposalId || !record?.recipe) return conflict();
    const candidate = prepareRenameRepair(work.spec.js.files, record.recipe, work.rev);
    if (!candidate) return conflict();
    const spec = {...work.spec, js: {...work.spec.js, files: candidate.files}};
    let report;
    try { report = await this.s.checkWorkCandidate(work, spec, undefined, task.layout_spec); }
    catch (error) {
      if (transient(error)) throw Object.assign(Error('Repair verification temporarily unavailable'), {status: 503});
      return conflict();
    }
    if (!report.ok) return conflict();
    const latest = load();
    if (latest.proposal.status !== 'pending' || latest.work.last_green_rev !== work.last_green_rev) return conflict();
    const manifest = {...candidate.manifest, status: 'applied' as const, revision: work.rev + 1};
    this.s.save(auth.id, spec, work.id, work.rev, auth.works, {task_id: id, manifest, onCommit: (revision: number) => {
      latest.proposal.status = 'applied';
      latest.proposal.applied_revision = revision;
      latest.task.agent_state.changeset = manifest;
      latest.task.agent_state.checkpoint = {revision, at: Date.now()};
      latest.task.applied_changeset = manifest;
      latest.task.error = undefined;
      if (latest.task.checkpoint) latest.task.checkpoint.work_rev = revision;
      this.s.put('task', latest.task);
      this.discard(id);
    }});
  }
}
