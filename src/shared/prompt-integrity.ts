import type {
  GenerationJob,
  GenerationJobItem,
  RequestPromptIntegrity,
} from './contracts.ts'

export type PromptIntegrityStatus = 'unchanged' | 'revised' | 'not_reported'

export type PromptIntegritySummary = RequestPromptIntegrity

export function classifyPromptIntegrity(
  sentPrompt: string,
  revisedPrompt: string | null,
): PromptIntegrityStatus {
  if (revisedPrompt === null || revisedPrompt.length === 0) return 'not_reported'
  return revisedPrompt === sentPrompt ? 'unchanged' : 'revised'
}

export function itemPromptIntegrity(
  job: GenerationJob,
  item: GenerationJobItem,
): PromptIntegrityStatus | null {
  if (job.request.promptMode !== 'preserve' || !item.image) return null
  return classifyPromptIntegrity(job.request.approvedPrompt, item.image.revisedPrompt)
}

export function summarizePromptIntegrity(jobs: GenerationJob[]): PromptIntegritySummary {
  const preserveJobs = jobs.filter((job) => job.request.promptMode === 'preserve')
  const summary: PromptIntegritySummary = {
    applicable: preserveJobs.length > 0,
    completed: 0,
    unchanged: 0,
    revised: 0,
    notReported: 0,
  }

  for (const job of preserveJobs) {
    for (const item of job.items) {
      const status = itemPromptIntegrity(job, item)
      if (!status) continue
      summary.completed++
      if (status === 'unchanged') summary.unchanged++
      else if (status === 'revised') summary.revised++
      else summary.notReported++
    }
  }
  return summary
}
