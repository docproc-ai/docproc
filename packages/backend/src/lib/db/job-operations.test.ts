import { describe, expect, it } from 'vitest'
import {
  cancelJob,
  createJob,
  getActiveJobByRunId,
  getJob,
  updateJobStatus,
} from './job-operations'

const newJob = () => createJob({ documentId: 'd1', documentTypeId: 't1' })

describe('updateJobStatus terminal guard', () => {
  it.each([
    'completed',
    'failed',
  ] as const)('refuses to leave %s', async (terminal) => {
    const job = await newJob()
    expect(await updateJobStatus(job.id, terminal)).toBeDefined()
    expect(await updateJobStatus(job.id, 'completed')).toBeUndefined()
    expect(await updateJobStatus(job.id, 'processing')).toBeUndefined()
    expect((await getJob(job.id))?.status).toBe(terminal)
  })

  it('a cancelled job stays failed with its error', async () => {
    const job = await newJob()
    await updateJobStatus(job.id, 'processing', { runId: 'run-x' })
    expect((await getActiveJobByRunId('run-x'))?.id).toBe(job.id)
    await cancelJob(job.id)
    expect(await updateJobStatus(job.id, 'completed')).toBeUndefined()
    const after = await getJob(job.id)
    expect(after?.status).toBe('failed')
    expect(after?.error).toBe('Cancelled by user')
    expect(await getActiveJobByRunId('run-x')).toBeUndefined()
  })

  it('still allows pending → processing → completed', async () => {
    const job = await newJob()
    expect(await updateJobStatus(job.id, 'processing')).toBeDefined()
    expect(await updateJobStatus(job.id, 'completed')).toBeDefined()
  })
})
