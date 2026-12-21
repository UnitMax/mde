import { create } from 'zustand'

/** How the person answered a request for a tool call themselves. */
export type ReviewAnswer = 'once' | 'always' | 'reject'

interface ReviewAnswersState {
  /** Per thread, by tool call (part ID): the person's own answers while MDE runs. Not kept across restarts. */
  answers: Record<string, Record<string, ReviewAnswer>>
  record: (threadId: string, callId: string, answer: ReviewAnswer) => void
}

/**
 * The answers the person gave in a thread reviewed by the tool reviewer, so the call's row can say "Allowed by you"
 * beside the reviewer's own verdicts.
 */
export const useReviewAnswers = create<ReviewAnswersState>((set) => ({
  answers: {},
  record: (threadId, callId, answer) => set((state) => ({
    answers: { ...state.answers, [threadId]: { ...state.answers[threadId], [callId]: answer } },
  })),
}))
