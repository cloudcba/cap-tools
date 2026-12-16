import { randomUUID } from 'node:crypto';

const TTL = 10 * 60 * 1000;
const LIMIT = 24;
const decision = Object.freeze({ approve: 'approved', reject: 'rejected', withdraw: 'withdrawn' });
const MAX_PARAMS = 16_384;

export function normalizeTask(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => !['name', 'first', 'second', 'schedule'].includes(key))) {
    throw Error('任务请求必须包含名称和两个指令，可选间隔计划');
  }
  const text = value => typeof value === 'string' && !/[\p{Cc}\p{Cf}]/u.test(value);
  let { name, first, second, schedule } = input;
  if (!text(name) || !name.trim() || name.length > 70 || !text(first) || !text(second)
      || ![first, second].every(value => /^[a-z][a-z0-9.-]{0,62}\/[a-z][a-z0-9.-]{0,62}$/.test(value))) {
    throw Error('名称或指令格式无效；指令应为 插件ID/命令ID');
  }
  if (schedule !== undefined) {
    if (!schedule || typeof schedule !== 'object' || Array.isArray(schedule)
        || Object.keys(schedule).some(key => !['minutes', 'input'].includes(key))
        || !Number.isInteger(schedule.minutes) || schedule.minutes < 1 || schedule.minutes > 10080
        || !schedule.input || typeof schedule.input !== 'object' || Array.isArray(schedule.input)) {
      throw Error('计划需要 1 至 10080 分钟的间隔与 JSON 参数对象');
    }
    const params = JSON.stringify(schedule.input, null, 2);
    if (Buffer.byteLength(params) > MAX_PARAMS) throw Error('待审阅的计划参数过大（上限 16 KB）');
    // Do not hide control/format characters in the review UI or native confirmation.
    if (/[\p{Cf}\u2028\u2029]/u.test(params)) throw Error('计划参数含不可见格式字符');
    schedule = {minutes:schedule.minutes,input:JSON.parse(params)};
  }
  return {name:name.trim(),first,second,schedule};
}

function publicReceipt({id,status,expires,flow,scheduleId}) {
  return {id,status,expires,...(flow?{flow}:{}),...(scheduleId?{schedule:scheduleId}:{})};
}

export class TaskReviews {
  #tasks = new Map();
  constructor(clock = Date.now) { this.clock = clock; }
  #prune() {
    const now = this.clock();
    for (const [id, task] of this.#tasks) {
      if (task.expires + TTL <= now) this.#tasks.delete(id);
      else if (task.expires <= now && task.status === 'pending') {
        task.status = 'expired';
        delete task.candidate;
      }
    }
  }
  add(candidate) {
    this.#prune();
    if (this.#tasks.size >= LIMIT) throw Error('本会话的任务请求已达上限，请稍后再试');
    const id = randomUUID(), task = {id,candidate,status:'pending',expires:this.clock()+TTL};
    this.#tasks.set(id, task);
    return publicReceipt(task);
  }
  #get(id) {
    this.#prune();
    const task = this.#tasks.get(id);
    if (!task) throw Error('未找到本会话的 Agent 任务请求');
    return task;
  }
  status(id) { return publicReceipt(this.#get(id)); }
  pending() {
    this.#prune();
    return [...this.#tasks.values()].reverse().filter(task=>task.status==='pending')
      .map(task=>({...publicReceipt(task), ...structuredClone(task.candidate)}));
  }
  pendingIds() {
    this.#prune();
    return [...this.#tasks.values()].reverse().filter(task=>task.status==='pending').map(task=>task.id);
  }
  clear() { this.#tasks.clear(); }
  async review(id, action, apply) {
    if (!Object.hasOwn(decision,action)) throw Error('无效的审阅操作');
    const task = this.#get(id);
    if (task.status !== 'pending' || task.busy) throw Error('请求正被审阅、已处理或过期，请刷新');
    const current = () => {
      if (task!==this.#get(id) || task.status!=='pending') throw Error('请求已处理或过期，请刷新');
    };
    task.busy = true;
    try {
      if (action==='approve') {
        // The callback calls current() immediately before its synchronous database write.
        const result = await apply(structuredClone(task.candidate), current);
        Object.assign(task,result);
      }
      task.status=decision[action];
      delete task.candidate;
      return publicReceipt(task);
    } finally {
      delete task.busy;
    }
  }
}
