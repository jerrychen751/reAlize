export const STEP_STATUS = {
    pending: 'pending',
    running: 'running',
    success: 'success',
    failed: 'failed',
    cancelled: 'cancelled'
} as const;

export type StepStatus = typeof STEP_STATUS[keyof typeof STEP_STATUS];
