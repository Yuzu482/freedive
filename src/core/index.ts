// Public, host-independent entry. Importing it never starts DSH or a device.
export {createKernel} from './kernel.js'
export type {
  AuditEvent,Candidate,Decision,Delivery,Evidence,InteractionPort,Kernel,KernelOptions,
  Observation,Operation,Outcome,Question,Status,TaskStep,ViewRef,
} from './interaction.js'
export {selectCandidate,textModel,type Model,type ModelRequest} from './model.js'
export {createReview,type Review,type ReviewOptions} from './approval.js'
export {runLoop,type LoopOptions,type LoopProposal,type LoopResult} from './loop.js'
export {createVisualStream,withVisualContext} from './visual-stream.js'
export type {
  StreamFrame,StreamKey,VisualAlert,VisualOptions,VisualSnapshot,VisualStream,VisualUpdate,
} from './visual-stream.js'
export {createExperienceMemory} from './experience.js'
export {createPreferenceContext} from './preference-context.js'
export {recognizeActivity,activityModes,activityPurposes} from './activity.js'
export type {Activity,ActivityControl,ActivityMode,ActivityPurpose,ActivityReason,Navigation} from './activity.js'
export type {ActivityLearning,ActivityCorrection,ActivityCounts,CorrectionResult,Discovery} from './activity-patterns.js'
export type {ContextReader,ContextState,PreferenceContext,SessionOptions} from './preference-context.js'
export type {FeedbackAssessment,FeedbackPolicy} from './feedback-confidence.js'
export type {FeedbackEvent,FeedbackReader,FeedbackRef} from './feedback-events.js'
export type {
  ExperienceMemory,ExperienceSession,ExperienceStatus,ExperienceStorage,ExperienceTask,FeedbackStatus,MemoryCounts,
  MemoryFilter,MemoryOwner,MemoryScope,
} from './experience.js'
export type {BehaviorControl,BehaviorState,BehaviorDelta,BehaviorChange,BehaviorSample,BehaviorPrediction} from './behavior.js'
export {behaviorTable} from './behavior.js'
