export interface ProactiveState {
    enabled: boolean;
}

export interface PlanStep {
    id: string;
    label?: string;
    title?: string;
    name?: string;
    summary?: string;
    description?: string;
    status: string;
    detail?: string;
    action: {
        type: string;
        message?: string;
        [key: string]: any;
    };
}

export interface PlanData {
    title: string;
    summary?: string;
    steps: PlanStep[];
}
