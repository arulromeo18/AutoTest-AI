export type Status = 'pass' | 'warn' | 'fail' | 'skip'
export type Frame = { image: string; caption: string; point?: { x: number; y: number } }
export type Verification = {
  id: string
  title: string
  state: 'verified' | 'open' | 'unverified' | 'repeat'
  summary: string
  reason: string
  image?: string
}
export type Check = {
  id: string
  category: string
  title: string
  status: Status
  summary: string
  impact?: string
  fix?: string
  steps?: string[]
  checked?: number
  findings?: number
  screenshot?: string
  expected?: string
  replay?: Frame[]
  evidence?: { file: string; line?: number; detail: string }[]
}
export type Report = {
  fullName: string
  url: string
  sha: string
  branch: string
  sample?: boolean
  projectType: string
  frameworks: string[]
  files: number
  bytes: number
  metrics: Record<string, number>
  languages: { name: string; bytes: number }[]
  checks: Check[]
  counts: Record<Status, number>
  score: number | null
  label: string
  message: string
  aiSummary?: string
  apiTests?: string
  endpoints?: number
  pageTests?: string
  pages?: string[]
  aiCases?: object[]
  comparison?: {
    verification?: Verification[]
    sha: string
    score: number | null
    fixed: string[]
    newIssues: string[]
    comparable: boolean
    changed: number
  }
}
export type Job = {
  id: string
  name: string
  started: number
  finished?: number
  state: 'failed' | 'done' | 'running' | 'queued' | 'cancelled'
  stage: string
  progress: number
  sha?: string
  branch?: string
  score?: number | null
  problems?: number
  browserChecks?: number | null
  url: string
}
export type Scan = {
  job: Job
  report: Report | null
  plan: { title: string; action: string; targets?: string[]; expected: string }[]
}
export type Index = { jobs: Job[]; model: string | null; runner: boolean; live: boolean }
export const active = (j: Job) => ['queued', 'running'].includes(j.state)
export async function request<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const res = await fetch('/api/scans' + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok) throw Error(data.error || 'Unable to complete this request.')
  return data
}
export const when = (time: number) =>
  new Date(time).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
