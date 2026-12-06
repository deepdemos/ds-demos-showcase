export interface ArchiveCoverPreviewHandle {
  finish: () => void;
  resize: () => void;
}

export interface ArchiveCoverPreviewProps {
  src: string | null;
  visible: boolean;
  animated: boolean;
  touchInteractive: boolean;
  modalOpen: boolean;
  onTouchOpen: () => void;
  onReturnFocusToScene?: () => void;
}
