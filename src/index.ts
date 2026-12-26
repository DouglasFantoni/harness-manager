// Public API — para quem importar o harness como lib
export { runSync } from './sync.js'
export { runInit } from './commands/init.js'
export { diagnose } from './doctor/index.js'
export type { DoctorReport, Finding, Severity } from './doctor/index.js'
export type {
  HarnessConfig,
  ProjectDetails,
  ToolConfig,
  Registry,
  SyncFlags,
  AdapterResult,
} from './types.js'
