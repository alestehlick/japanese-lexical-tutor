import type { AbilityType } from '../types'

export interface DiagnosticSignal {
  id: string
  stableId: string
  abilityType: AbilityType
  observedAt: string
  signalType: string
  evidenceEventIds: string[]
  confidence: number
}

export interface LearnerProfile {
  schemaVersion: number
  generatedAt: string
  signals: DiagnosticSignal[]
}

export interface InterventionRequest {
  id: string
  stableId: string
  learningProblem: string
  evidenceRuleId: string
  requestedAt: string
}

export interface GeneratedExercise {
  id: string
  interventionRequestId: string
  exerciseType: string
  payload: unknown
  generatedAt: string
}

export interface EvidenceRule {
  id: string
  intervention: string
  learningProblem: string
  evidenceStatus: 'established' | 'promising' | 'experimental' | 'unknown'
  references: string[]
  supportedClaim: string
  inference: string
  lastReviewedAt: string
}
