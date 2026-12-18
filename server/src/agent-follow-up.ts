import type {AgentFollowUp} from './agent-state';
import {hashProjectFiles} from './project-agent';

const minute = 60000;
const dueAt = "CAST(json_extract(data,'$.agent_state.follow_up.next_check_at') AS INTEGER)";
const pending = "type='task' AND json_extract(data,'$.state')='completed' AND json_extract(data,'$.agent_state.follow_up.status')='pending'";

export function newFollowUp(work: any, now = Date.now()): AgentFollowUp {
  return {
    target: {work_id: work.id, revision: work.rev, evidence: work.spec.kind === 'js' ? 'wasm' : 'compile',
      require_green: !!work.spec.js?.files},
    status: 'pending', last_known: 'awaiting_check', stop_when: 'revision_outcome_or_observation_window',
    observe_until: now + 5 * minute, next_check_at: now + minute,
  };
}

export class AgentFollowUps {
  constructor(private s: any) {}

  nextCheck() {
    return this.s.ctx.storage.sql.exec('SELECT MIN(' + dueAt + ') AS n FROM records WHERE ' + pending).toArray()[0]?.n;
  }

  stop(task: any, reason: 'cancelled' | 'replaced') {
    const follow: AgentFollowUp | undefined = task.agent_state?.follow_up;
    if (follow?.status !== 'pending') return false;
    this.update(task, {...follow, status: 'stopped', last_known: reason, next_check_at: undefined});
    return true;
  }

  replace(owner: string, workId: string) {
    const tasks = this.s.ctx.storage.sql.exec('SELECT data FROM records WHERE ' + pending +
      " AND json_extract(data,'$.owner')=? AND json_extract(data,'$.work_id')=?", owner, workId).toArray();
    for (const row of tasks) this.stop(JSON.parse(row.data), 'replaced');
    return tasks.length > 0;
  }

  async runDue() {
    const due = this.s.ctx.storage.sql.exec('SELECT data FROM records WHERE ' + pending +
      ' AND ' + dueAt + '<=? ORDER BY ' + dueAt + ', id LIMIT 2', Date.now()).toArray();
    for (const row of due) await this.check(JSON.parse(row.data));
  }

  private update(task: any, follow: AgentFollowUp) {
    this.s.put('task', {...task, agent_state: {...task.agent_state, follow_up: follow}});
  }

  private async check(task: any) {
    const follow: AgentFollowUp = task.agent_state.follow_up;
    const {target} = follow;
    const isRelevant = (work: any) => work && work.owner === task.owner && !work.archived;
    let next: AgentFollowUp = {...follow, next_check_at: undefined, checked_at: Date.now()};
    const work = this.s.get('work', target.work_id);
    if (!isRelevant(work)) {
      next = {...next, status: 'stopped', last_known: 'irrelevant'};
    } else if (work.rev !== target.revision) {
      next = {...next, status: 'stopped', last_known: 'replaced'};
    } else if (next.checked_at! >= follow.observe_until) {
      next = {...next, status: 'blocked', last_known: 'verification_unavailable'};
    } else {
      try {
        const report = await this.s.checkWork(task.owner, target.work_id, target.revision);
        if (!report.ok) {
          next = {...next, status: 'blocked', last_known: 'gate_failed'};
        } else if (target.require_green) {
          const marker = this.s.get('revision_gate', target.work_id + ':' + target.revision + ':green');
          const matches = work.last_green_rev === target.revision && marker?.gate_status === 'green' &&
            marker.files_hash === await hashProjectFiles(work.spec.js);
          next = matches ? {...next, status: 'verified', last_known: 'confirmed'}
            : {...next, status: 'blocked', last_known: 'green_mismatch'};
        } else {
          next = {...next, status: 'verified', last_known: 'confirmed'};
        }
      } catch (error: any) {
        const transient = error?.code === 'CHECK_BUSY' || error?.status >= 500 ||
          /^JS check worker exited unexpectedly/.test(String(error?.message ?? ''));
        if (transient) {
          const at = Date.now() + (follow.last_known === 'engine_busy' ? 2 : 1) * minute;
          next = at < follow.observe_until ? {...next, last_known: 'engine_busy', next_check_at: at}
            : {...next, status: 'blocked', last_known: 'verification_unavailable'};
        } else {
          next = {...next, status: 'blocked', last_known: 'gate_failed'};
        }
      }
    }
    const current = this.s.get('task', task.id);
    const saved = current?.agent_state?.follow_up;
    if (saved?.status !== 'pending' || saved.next_check_at !== follow.next_check_at) return;
    const latest = this.s.get('work', target.work_id);
    if (!isRelevant(latest)) next = {...next, status: 'stopped', last_known: 'irrelevant', next_check_at: undefined};
    else if (latest.rev !== target.revision) next = {...next, status: 'stopped', last_known: 'replaced', next_check_at: undefined};
    if (next.last_known === 'gate_failed' || next.last_known === 'green_mismatch') {
      next.proposal = {action: 'review_repair', requires_approval: true};
    }
    this.update(current, next);
  }
}
