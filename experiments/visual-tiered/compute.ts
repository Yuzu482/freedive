import { MotionTracker, type MotionReport } from '../visual-p3/tracker.ts'
import type { Job } from './lane.ts'

// Single consumer. The caller may place this behind a worker thread; the
// same code is also used under the deterministic service clock.
export class MotionComputer {
  private tracker?:MotionTracker
  private generation=0
  private closed=false
  accept({work,frame}:Job):MotionReport {
    if(this.closed || work.generation<this.generation || work.seq!==frame.seq)
      throw Error('Invalid worker job')
    if(work.generation!==this.generation) {
      if(!frame.full) throw Error('Missing motion baseline')
      this.tracker?.stop()
      this.tracker=new MotionTracker({fps:10})
      this.generation=work.generation
    }
    return this.tracker!.accept(frame)
  }
  stop() {
    this.closed=true
    this.tracker?.stop()
    this.tracker=undefined
  }
}
