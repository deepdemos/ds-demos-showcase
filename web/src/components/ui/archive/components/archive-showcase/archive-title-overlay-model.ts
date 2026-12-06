import type { ModelProvider } from '../../model-provider';

export interface ArchiveTitleOverlayHandle {
  finish: () => void;
  prewarmProviders: (providers: Iterable<ModelProvider>) => void;
}

export interface ArchiveTitleOverlayProps {
  title: string;
  provider: ModelProvider | undefined;
  animated: boolean;
  archiveVisible: boolean;
  surfaceAnimated: boolean;
  liveTitle: string;
  resolveProviderUrl: (provider: ModelProvider) => string;
}
