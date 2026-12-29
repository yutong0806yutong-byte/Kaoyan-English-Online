// 一次练习（attempt）的交互流水与有效阅读时长。
// 只负责“记流水 + 计时”，不关心界面；时间源可注入，方便测试。
import { uid } from './util.js';

export class ActivityTracker {
  constructor(attempt, { clock = () => performance.now(), timestamp = () => Date.now() } = {}) {
    this.attempt = attempt;
    this.clock = clock;
    this.timestamp = timestamp;
    this.running = null; // 当前正在计时的部分
    this.mark = 0; // 上一次落表的时刻
    attempt.activity = attempt.activity || [];
    attempt.readingTimes = attempt.readingTimes || {};
  }

  /** 往流水里追加一条事件；调用方给的 details 不能覆盖事件自身的字段。 */
  record(type, details = {}) {
    const entry = Object.assign({}, details, {
      id: uid('event'),
      type,
      at: this.timestamp(),
      paperId: this.attempt.paperId,
    });
    this.attempt.activity.push(entry);
    return entry;
  }

  /** 把当前这段“没落表”的时间结算进去。 */
  checkpoint() {
    if (!this.running) return;
    const bucket = this.attempt.readingTimes[this.running];
    if (bucket) bucket.seconds += this.elapsedSinceMark();
    this.mark = this.clock();
  }

  /** 切换正在计时的部分；传 null 表示暂停记账。 */
  activate(partId) {
    if (partId === this.running) return;
    this.checkpoint();
    this.running = null;
    if (!this.canTime(partId)) return;
    const bucket = this.attempt.readingTimes[partId] || { seconds: 0 };
    this.attempt.readingTimes[partId] = bucket;
    if (!bucket.startedAt) bucket.startedAt = this.timestamp();
    this.running = partId;
    this.mark = this.clock();
  }

  /** 某个部分累计了多少秒（含正在跑的这一段）；没记录过返回 null。 */
  seconds(partId) {
    const bucket = this.attempt.readingTimes[partId];
    if (!bucket) return null;
    const live = this.running === partId ? this.elapsedSinceMark() : 0;
    return bucket.seconds + live;
  }

  /** 标记该部分读完；返回落表后的累计秒数。 */
  complete(partId) {
    if (this.running === partId) this.activate(null);
    const bucket = this.attempt.readingTimes[partId] || { seconds: 0 };
    this.attempt.readingTimes[partId] = bucket;
    if (!bucket.completedAt) bucket.completedAt = this.timestamp();
    return bucket.seconds;
  }

  // ---- 内部 ----
  /** 只有进行中、且该部分还没交的练习才计时。 */
  canTime(partId) {
    if (!partId) return false;
    if (this.attempt.status !== 'active') return false;
    return !(this.attempt.submitted && this.attempt.submitted[partId]);
  }

  elapsedSinceMark() {
    const delta = this.clock() - this.mark;
    return delta > 0 ? delta / 1000 : 0;
  }
}
