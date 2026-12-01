// @ossuary/skeleton/ui: the browser-safe UI kit entry (D-82). It imports only React and files in this
// folder, so client components can use it without pulling the database driver into the bundle.
export { AIBadge } from "./ai-badge.tsx";
export { ApprovalCard, type ApprovalCardProps } from "./approval-card.tsx";
export { ActionPreview, type ActionPreviewProps } from "./action-preview.tsx";
export { DiffView } from "./diff-view.tsx";
export { diffLines, type DiffLine } from "./diff.ts";
export { Citations, type Citation } from "./citations.tsx";
export { ProgressTracker, type ProgressStep } from "./progress-tracker.tsx";
export { FeedbackControl } from "./feedback-control.tsx";
export { Orb, clampLevel, type OrbState } from "./orb.tsx";
export { Captions, type CaptionLine } from "./captions.tsx";
export { StopButton } from "./stop-button.tsx";
export { StateNotice, type ViewState } from "./state-notice.tsx";
export { BonesDashboard, CalibrationPanel, ControlsPanel } from "./bones-dashboard.tsx";
export { useTask, nextSteps, type TaskView, type TaskState, type PendingApproval } from "./use-task.ts";
export { TaskScreen, endedMessage, type TaskScreenProps } from "./task-screen.tsx";
export { AppHeader, AppIcon, PageHeading, type AppIconName } from "./app-frame.tsx";
