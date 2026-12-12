import * as THREE from 'three';
import { ArchiveVisibility } from '../archive-visibility';
import { ArchiveDrawCoverage, ArchiveShadowCoverage } from '../archive-draw-coverage';
import { InstanceUpdates } from '../instance-updates';
import { RenderState } from '../render-state';
import { type LightingLook } from '../archive-lighting';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { type RenderQuality } from '../render-quality';
import { CardAppearance } from '../appearance';
import { type SurfaceRole } from '../archive-surfaces';
import { ArchiveSlotUnderlights } from '../archive-slot-underlight';
import { type ArchiveCardStats, type ArchiveDataSource, type ArchiveRecord } from '../data';
import {
  type DetailHotspot,
  type DetailSurfaceState,
  type PulloutCardLayout,
  type ShowcaseStatRects,
} from '../detail-card-surface';
import { type DetailTextSelection } from '../detail-card-selection';
import { type ArchiveCell, type ArchiveNavigation } from '../archive-loop';
import {
  ArchiveDrag,
  ArchivePlaneMomentum,
  type DragAxis,
  type DragProjection,
  type DragPosition,
} from '../archive-drag';
import { type MotionPreferences } from '../motion-preferences';
import {
  type ArchiveFieldSnapshot,
  type FixedDetailCameraBasis,
  type FixedDetailCameraPose,
  type FrozenSelectionWavePulse,
  type MistDissolveShaderUniforms,
  type RearrangeOverrides,
  type SelectionWavePulse,
} from '../scene-fields';
import type { DeferredDispose } from './lifecycle';
import { type OverviewUnderlightContext } from '../scene-underlight-shaders';
import type { OverviewSlotLightUniforms } from '../scene-fields';
import type {
  ArchiveFrameField,
  ArchiveDetailFrame,
  ArchiveRigFrame,
  ArchiveSceneHoverLift,
} from './frame-types';

export interface ArchiveSceneRuntime {
  inputEvents: AbortController;
  revealImmediately(): void;
  readonly isIntroActive: boolean;
  readonly isRearrangeActive: boolean;
  playIntro(): void;
  finishIntro(snapBar?: boolean, skipBadgeRefresh?: boolean): void;
  finishRearrange(snapBar?: boolean, skipBadgeRefresh?: boolean): void;
  waitInitialProviderLogo(timeoutMs?: number): Promise<void>;
  warmUpOverview(): Promise<void>;
  dispose(): void;
  superPerformance: boolean;
  setSuperPerformance(enabled: boolean): void;
  overviewUnderlightContext(): OverviewUnderlightContext;
  installOverviewFloorLight(material: THREE.MeshStandardMaterial): void;
  installOverviewUnderlight(
    material: THREE.MeshStandardMaterial,
    role: SurfaceRole,
    mode: 'selected' | 'neighbor',
    instanced?: boolean,
  ): OverviewSlotLightUniforms | undefined;
  applyOverviewUnderlight(group: THREE.Group, mode: 'selected' | 'neighbor'): void;
  setGroupSlotLight(
    group: THREE.Group,
    direct: number,
    reflection: number,
    lateral: number,
    topRail: number,
  ): void;
  prepareOutgoingPrewarm(name: string): THREE.Group<THREE.Object3DEventMap>;
  prewarmOutgoingPrograms(): Promise<void>;
  setOverviewSlotLightGain(gain: number): number;
  appearanceInSlot(lift: number, directLight: number): number;
  syncOverviewSlotLights(): void;
  slotLightAttribute?: THREE.InstancedBufferAttribute | undefined;
  neighborLightAttribute?: THREE.InstancedBufferAttribute | undefined;
  lateralLightAttribute?: THREE.InstancedBufferAttribute | undefined;
  topRailLightAttribute?: THREE.InstancedBufferAttribute | undefined;
  renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  composer: EffectComposer;
  bokeh: BokehPass;
  readonly overviewBottomLight: { value: number };
  readonly overviewSelectedSlotProximity: { value: number };
  readonly arrayBottomLight: { value: number };
  readonly overviewTrackOffset: { value: THREE.Vector2 };
  readonly overviewSlotLightGain: { value: number };
  readonly overviewSlotLightsUniform: { value: Array<THREE.Vector3> };
  readonly overviewAreaLight: THREE.RectAreaLight;
  readonly overviewLightStripMaterial: THREE.MeshBasicMaterial;
  readonly overviewLightStrip: THREE.Mesh<
    THREE.PlaneGeometry,
    THREE.MeshBasicMaterial,
    THREE.Object3DEventMap
  >;
  readonly studioSkyLight: THREE.HemisphereLight;
  instances: Array<
    THREE.InstancedMesh<
      THREE.BufferGeometry<THREE.NormalBufferAttributes, THREE.BufferGeometryEventMap>,
      THREE.Material | Array<THREE.Material>,
      THREE.InstancedMeshEventMap
    >
  >;
  outgoingPrewarm: Array<THREE.Group<THREE.Object3DEventMap>>;
  outgoingPool: Array<THREE.Group<THREE.Object3DEventMap>>;
  matrixUpdates?: InstanceUpdates | undefined;
  slotLightUpdates?: InstanceUpdates | undefined;
  neighborLightUpdates?: InstanceUpdates | undefined;
  lateralLightUpdates?: InstanceUpdates | undefined;
  topRailLightUpdates?: InstanceUpdates | undefined;
  renderState: RenderState;
  shadowState: RenderState;
  shadowTick: number;
  shadowStale: boolean;
  warmingUp: boolean;
  idleNow: boolean;
  lastPress: { file: number; time: number };
  renderedFrames: number;
  reusedFrames: number;
  visibility: ArchiveVisibility;
  drawCoverage: ArchiveDrawCoverage;
  shadowCoverage?: ArchiveShadowCoverage | undefined;
  instanceCapacity: number;
  drawnCells: Array<ArchiveCell>;
  readonly hiddenCellKeys: Set<string>;
  model: THREE.Group<THREE.Object3DEventMap>;
  appearance: CardAppearance;
  cursor: THREE.Vector2;
  raycaster: THREE.Raycaster;
  readonly pickInvMatrix: THREE.Matrix4;
  readonly pickInstMatrix: THREE.Matrix4;
  readonly pickIdentityMatrix: THREE.Matrix4;
  readonly pickLocalRay: THREE.Ray;
  readonly pickHitPoint: THREE.Vector3;
  readonly focalPointScratch: THREE.Vector3;
  cachedCanvasRect: DOMRect | null;
  lastInspectionState: string;
  dummy: THREE.Object3D<THREE.Object3DEventMap>;
  cells: Array<ArchiveCell>;
  selectedCell: ArchiveCell;
  readonly slotUnderlights: ArchiveSlotUnderlights;
  coordinateOrigin: ArchiveCell;
  lift: { value: number; velocity: number };
  rail: { value: number; velocity: number };
  shoulder: { value: number; velocity: number };
  laneFocus: { value: number; velocity: number };
  columnCamera: { value: number; velocity: number };
  returnY: number | null;
  canInspect: boolean;
  clearance: number;
  pulseGain: number;
  idleGain: number;
  lastInteraction: number;
  readonly overviewCamera: import('../overview-camera').OverviewCamera;
  cameraAim: THREE.Vector3;
  fixedDetailCameraHeld: boolean;
  detailCameraMove: { value: number; velocity: number };
  detailCameraAimMove: { value: number; velocity: number };
  fixedDetailCameraPose?: FixedDetailCameraPose | undefined;
  fixedDetailTargetPose?: FixedDetailCameraPose | undefined;
  fixedDetailLiftTarget?: number | undefined;
  fixedDetailCameraBasis?: FixedDetailCameraBasis | undefined;
  overviewCameraReady: boolean;
  cameraInitialized: boolean;
  disposed: boolean;
  softwareWebGL: boolean;
  readonly deferredDispose: DeferredDispose;
  contextLost: boolean;
  contextLostNotice: HTMLElement | null;
  consecutiveReusedFrames: number;
  lastRenderedFocusDepth?: number | undefined;
  readonly modelBounds: THREE.Box3;
  outgoing: Array<{
    group: THREE.Group;
    slot: number;
    cell: ArchiveCell;
    lift: { value: number; velocity: number };
    returnY: number | null;
  }>;
  pulses: Array<SelectionWavePulse>;
  frozenPulses: Array<FrozenSelectionWavePulse>;
  pendingPulse: ArchiveCell | null;
  selectedSlot: number;
  detail: number;
  targetDetail: number;
  reveal: number;
  targetReveal: number;
  intro: { elapsed: number; fullLiftUnlocked: boolean; started: boolean } | null;
  introRelease: { elapsed: number; age: number; cell: ArchiveCell } | null;
  rearrange: {
    elapsed: number;
    startElapsed: number;
    started: boolean;
    badgeCleared: boolean;
    swapped: boolean;
    swapStage: 0 | 1 | 2 | 3;
    fullLiftUnlocked: boolean;
    startLift: number;
    startTerrace: number;
    startLightGain: number;
    startBarRowOffset: number;
    startSwapElapsed: number | null;
    startSwapOriginRow: number;
    startSwapScale: number;
    prevField: ArchiveFieldSnapshot | null;
    overrides: RearrangeOverrides;
  } | null;
  rearrangeRelease: {
    elapsed: number;
    startElapsed: number;
    startTerrace: number;
    startSwapElapsed: number | null;
    startSwapOriginRow: number;
    startSwapScale: number;
    prevField: ArchiveFieldSnapshot | null;
    prevFieldBlend: number;
    age: number;
    cell: ArchiveCell;
  } | null;
  rearrangeRowOffsets: Map<number, number>;
  currentRearrangeShiftX(row: number): number;
  last: number | null;
  pointer: THREE.Vector2;
  dragging: boolean;
  hoverCell: ArchiveCell | null;
  hoverLifts: Map<string, number>;
  archiveDrag: ArchiveDrag;
  dragTrack: DragPosition | null;
  navigatingDrag: boolean;
  archiveMomentum: { motion: ArchivePlaneMomentum; time: number } | null;
  holdingArchive: boolean;
  cancelPointer: () => void;
  pendingHover: Pick<PointerEvent, 'clientX' | 'clientY' | 'pointerType'> | null;
  flushHover: () => void;
  refreshDetailHover: () => void;
  detailHoverRefreshPending: boolean;
  rotation: number;
  targetRotation: number;
  light: THREE.SpotLight;
  fillLight: THREE.DirectionalLight;
  clock: number;
  pulseClock: number;
  loaded: boolean;
  labelCanvas: HTMLCanvasElement;
  labelTexture?: THREE.CanvasTexture<HTMLCanvasElement> | undefined;
  overviewBadgeCanvas: HTMLCanvasElement;
  overviewBadgeTexture?: THREE.CanvasTexture<HTMLCanvasElement> | undefined;
  readonly overviewBadgeUniform: { value: THREE.Texture | undefined };
  readonly overviewBadgeHeadingEdge: { value: number };
  readonly overviewBadgeHeightFraction: { value: number };
  overviewBadgeFullHeadingEdge: number;
  overviewBadgeFullIndex: number;
  overviewBadgeFullDirty: boolean;
  overviewBadgeFullAfter: number;
  overviewBadgeDirty: boolean;
  overviewHeaderCache: Map<
    number,
    {
      canvas: HTMLCanvasElement;
      texture: THREE.CanvasTexture;
      headingEdge: number;
      providerLoaded: boolean;
    }
  >;
  overviewFullCache: Map<
    number,
    {
      canvas: HTMLCanvasElement;
      texture: THREE.CanvasTexture;
      headingEdge: number;
      providerLoaded: boolean;
      hasPhoto: boolean;
    }
  >;
  pendingOverviewBadgeRefresh: boolean;
  hoverBadgeFallback?: THREE.CanvasTexture<HTMLCanvasElement> | undefined;
  hoverBadgeCache: Map<number, { canvas: HTMLCanvasElement; texture: THREE.CanvasTexture }>;
  readonly hoverBadgeUniform: { value: THREE.CanvasTexture | undefined };
  readonly hoverBadgeInstance: { value: number };
  hoverBadgeIndex: number;
  readonly modelProviderImages: Map<
    | 'meta'
    | 'deepseek'
    | 'openai'
    | 'anthropic'
    | 'google'
    | 'xai'
    | 'zhipu'
    | 'tencent'
    | 'alibaba'
    | 'moonshot'
    | 'bytedance'
    | 'minimax'
    | 'mistral'
    | 'baidu'
    | 'stepfun'
    | 'xiaomi'
    | 'nvidia'
    | 'microsoft'
    | 'aws'
    | 'cohere'
    | 'perplexity'
    | 'ibm'
    | 'ai21'
    | 'yi'
    | 'baichuan'
    | 'stability'
    | 'bfl'
    | 'midjourney'
    | 'kling'
    | 'runway'
    | 'suno'
    | 'adobe'
    | 'sensenova'
    | 'spark'
    | 'apple',
    HTMLImageElement
  >;
  cardPhotos: Map<number, HTMLImageElement | null>;
  cardPhotoSrc: Map<number, string>;
  cardPhotoTokens: Map<number, number>;
  cardPhotoSeq: number;
  cardStatsOverrides: Map<number, ArchiveCardStats>;
  hasBakedCardTexture: boolean;
  selectedIndex: number;
  cardPlaneZ: number;
  glassFrontZ: number;
  lastShowcaseStatRects: ShowcaseStatRects;
  detailHoveredHotspot: DetailHotspot | null;
  detailDrawerOpen: boolean;
  detailDrawer: { value: number; velocity: number };
  detailCardScrollY: number;
  detailCopiedRecord?: ArchiveRecord | undefined;
  detailCopiedTimer: number;
  detailTextSelection: DetailTextSelection | null;
  detailTextSelecting: boolean;
  detailTextDragClient: { x: number; y: number } | null;
  detailTextAutoScrollSpeed: number;
  detailSelectionCopied: boolean;
  detailSelectionCopiedTimer: number;
  detailUnderlayCanvas: HTMLCanvasElement;
  detailUnderlayTexture?: THREE.CanvasTexture<HTMLCanvasElement> | undefined;
  detailPulloutLayout: PulloutCardLayout | null;
  detailStickerGroup?: THREE.Group<THREE.Object3DEventMap> | undefined;
  detailStickerGeom?: THREE.PlaneGeometry | undefined;
  detailStickerBasePos?: Float32Array<ArrayBufferLike> | undefined;
  readonly detailStickerCornerPeel: Array<{ value: number; velocity: number }>;
  readonly detailStickerPeelScratch: Float32Array<ArrayBuffer>;
  detailStickerLastPeels: Array<number>;
  detailStickerHoverCorner: number;
  detailStickerShadowPeel: { value: THREE.Vector4 };
  detailStickerCanvas: HTMLCanvasElement;
  detailStickerDirty: boolean;
  detailStickerTexture?: THREE.CanvasTexture<HTMLCanvasElement> | undefined;
  detailStickerBackTexture?: THREE.CanvasTexture<HTMLCanvasElement> | undefined;
  detailStickerShadowTexture?: THREE.CanvasTexture<HTMLCanvasElement> | undefined;
  detailStickerFrontMat?: THREE.MeshPhysicalMaterial | undefined;
  detailStickerBackMat?: THREE.MeshPhysicalMaterial | undefined;
  detailStickerShadowMat?: THREE.MeshBasicMaterial | undefined;
  detailCoverGroup?: THREE.Group<THREE.Object3DEventMap> | undefined;
  detailCoverCanvas: HTMLCanvasElement;
  detailCoverTexture?: THREE.CanvasTexture<HTMLCanvasElement> | undefined;
  detailCoverBackTexture?: THREE.CanvasTexture<HTMLCanvasElement> | undefined;
  detailCoverShadowTexture?: THREE.CanvasTexture<HTMLCanvasElement> | undefined;
  detailCoverFrontMat?: THREE.MeshPhysicalMaterial | undefined;
  detailCoverBackMat?: THREE.MeshPhysicalMaterial | undefined;
  detailCoverShadowMat?: THREE.MeshBasicMaterial | undefined;
  readonly detailCoverDissolveProgress: { value: number };
  detailCoverDissolveMode: 'visible' | 'hide' | 'hidden' | 'reveal';
  detailCoverFullIndex: number;
  detailCoverFullDirty: boolean;
  detailCoverDirty: boolean;
  detailCoverBoundIndex: number;
  overviewCoverCache: Map<
    number,
    { canvas: HTMLCanvasElement; texture: THREE.CanvasTexture; hasPhoto: boolean; stale: boolean }
  >;
  hoverStickerGroup?: THREE.Group<THREE.Object3DEventMap> | undefined;
  hoverStickerFrontMat?: THREE.MeshPhysicalMaterial | undefined;
  hoverStickerShadowMat?: THREE.MeshBasicMaterial | undefined;
  hoverStickerCell: ArchiveCell | null;
  hoverStickerIndex: number;
  hoverStickerCache: Map<number, { canvas: HTMLCanvasElement; texture: THREE.CanvasTexture }>;
  readonly hoverStickerMatrix: THREE.Matrix4;
  readonly hoverStickerPos: THREE.Vector3;
  readonly hoverStickerQuat: THREE.Quaternion;
  detailToggleGroup?: THREE.Group<THREE.Object3DEventMap> | undefined;
  detailToggleInMesh?:
    | THREE.Mesh<
        THREE.BufferGeometry<THREE.NormalBufferAttributes, THREE.BufferGeometryEventMap>,
        THREE.Material | Array<THREE.Material>,
        THREE.Object3DEventMap
      >
    | undefined;
  detailToggleOutMesh?:
    | THREE.Mesh<
        THREE.BufferGeometry<THREE.NormalBufferAttributes, THREE.BufferGeometryEventMap>,
        THREE.Material | Array<THREE.Material>,
        THREE.Object3DEventMap
      >
    | undefined;
  detailToggleInCanvas: HTMLCanvasElement;
  detailToggleOutCanvas: HTMLCanvasElement;
  detailToggleInTexture?: THREE.CanvasTexture<HTMLCanvasElement> | undefined;
  detailToggleOutTexture?: THREE.CanvasTexture<HTMLCanvasElement> | undefined;
  detailToggleInUniforms?: MistDissolveShaderUniforms | undefined;
  detailToggleOutUniforms?: MistDissolveShaderUniforms | undefined;
  detailToggleMode: 'visible' | 'hide' | 'hidden' | 'reveal';
  detailToggleElapsed: number;
  detailToggleDuration: number;
  detailToggleVisibility: number;
  detailToggleLabelOpen: boolean;
  detailToggleSwitchActive: boolean;
  detailToggleSwitchElapsed: number;
  readonly hoverStickerScale: THREE.Vector3;
  readonly detailPickPlane: THREE.Plane;
  readonly detailPickPoint: THREE.Vector3;
  labelMark: HTMLImageElement;
  motion: MotionPreferences;
  quality: RenderQuality;
  appliedQuality: string;
  smaa: SMAAPass;
  onSelect?: ((index: number, cell?: ArchiveCell) => void) | undefined;
  onOpen?: ((index: number) => void) | undefined;
  onHover?: ((index: number | null) => void) | undefined;
  onNavigate?: ((axis: 'row' | 'lane', direction: number) => void) | undefined;
  onIntroChange?: ((active: boolean) => void) | undefined;
  onCopyPrompt?: ((text: string) => Promise<boolean>) | undefined;
  onCopySelection?: ((text: string) => Promise<boolean>) | undefined;
  onDetailCardOpenChange?: (() => void) | undefined;
  container: HTMLElement;
  readonly selectionPulse: (distance: number, age: number) => number;
  readonly deferSelectionPulse: boolean;
  readonly lightingLook: LightingLook;
  readonly data: ArchiveDataSource;
  readonly resolveAssetUrl: (path: string) => string;
  load(assetUrl?: string): Promise<void>;
  initDetailStickerMesh(): void;
  initDetailCoverMesh(): void;
  resetCoverDissolveToVisible(): void;
  updateCoverDissolve(dt: number, immediate: boolean): void;
  bindCoverFrontTexture(texture: THREE.CanvasTexture): void;
  invalidateOverviewCoverCache(index: number): void;
  drawFullDetailCover(index: number): void;
  ensureFullDetailCover(index: number): void;
  bindOverviewCover(index: number): void;
  flushDetailCover(): void;
  initHoverStickerMesh(): void;
  bindHoverStickerTexture(index: number): void;
  initDetailToggleMesh(): void;
  redrawDetailToggleCanvas(
    canvas: HTMLCanvasElement,
    texture: THREE.CanvasTexture | undefined,
    drawerOpen: boolean,
    hovered: boolean,
  ): void;
  handleDetailToggleOpenChange(prevOpen: boolean, nextOpen: boolean): void;
  applyStickerPeel(peels: ArrayLike<number>): void;
  redrawDetailSticker(): void;
  currentDetailSurfaceState(interactive: boolean): DetailSurfaceState;
  clearDetailTextSelectionState(redraw?: boolean): void;
  redrawDetailUnderlayCard(): void;
  scrollDetailCard(delta: number): void;
  setDetailHover(next: DetailHotspot | null): void;
  readonly isDetailCardOpen: boolean;
  readonly detailHover: DetailHotspot | null;
  setDetailCardOpen(open: boolean): void;
  copyDetailPrompt(): Promise<void>;
  handleDetailHotspotClick(hit: DetailHotspot | null): void;
  pickDetailCardCanvasPoint(
    clientX: number,
    clientY: number,
    clampToPlane?: boolean,
  ): { cx: number; cy: number } | null;
  beginDetailTextSelection(
    clientX: number,
    clientY: number,
    options: { shiftKey: boolean; clickCount: number },
  ): boolean;
  updateDetailTextSelection(clientX: number, clientY: number): void;
  finishDetailTextSelection(_moved: boolean): void;
  clearDetailTextSelection(): void;
  getSelectedDetailText(): string;
  selectAllDetailText(): boolean;
  markDetailSelectionCopied(): void;
  copySelectedDetailText(): Promise<void>;
  pickDetailHotspot(clientX: number, clientY: number): DetailHotspot | null;
  captureFixedDetailCameraEntry(): void;
  applyFixedDetailCameraMove(orbitAmount: number, aimAmount: number): void;
  applyFixedDetailProjection(amount: number): void;
  overviewVisualLift(): number;
  usePortraitDetailSheet(): boolean;
  solveFixedDetailCameraPose(basis: FixedDetailCameraBasis): FixedDetailCameraPose | undefined;
  fixedDetailCameraBasisChanged(next: FixedDetailCameraBasis): boolean;
  setMode(mode: 'archive' | 'detail'): void;
  setReduced(value: boolean): void;
  setMotion(value: MotionPreferences): void;
  setQuality(value: RenderQuality | boolean): void;
  cellPosition(cell: ArchiveCell): THREE.Vector3;
  rebaseCoordinates(): void;
  isDetailBadgeActive(): boolean;
  badgeAnisotropy(): number;
  select(index: number, navigation?: ArchiveNavigation): void;
  applyReloadStateAndOverrides(overrides?: RearrangeOverrides): void;
  disposeReloadCaches(): void;
  bindReloadSelectedBadge(target: number): void;
  flushReloadCachesAndBindSelected(target: number, overrides?: RearrangeOverrides): void;
  reloadData(nextIndex?: number, options?: { animate?: boolean; rearrange?: boolean }): void;
  invalidateOverviewFullCache(index: number): void;
  refreshRecord(index: number, options?: { coverChanged?: boolean; statsChanged?: boolean }): void;
  emitPulse(cell: ArchiveCell): void;
  freezePulses(): void;
  createOutgoingGroup(): THREE.Group<THREE.Object3DEventMap>;
  acquireOutgoingGroup(): THREE.Group<THREE.Object3DEventMap>;
  releaseOutgoingGroup(group: THREE.Group): void;
  disposeOutgoing(group: THREE.Group): void;
  drawLabel(index: number): void;
  refreshSelectedBadge(index: number, forceFull?: boolean): void;
  loadCardPhoto(src: string | null, index?: number, refreshBadge?: boolean): void;
  setCardPhoto(src: string | null, index?: number): void;
  setCardStats(stats: ArchiveCardStats | null, index?: number): void;
  getModelProviderLogo(model: string): HTMLImageElement | undefined;
  drawOverviewHeading(c: CanvasRenderingContext2D, index: number, showModel: boolean): number;
  drawHoverBadge(index: number): void;
  bindOverviewHeaderBadge(index: number): void;
  bindOverviewFullBadge(index: number): void;
  ensureFullOverviewBadge(index: number): void;
  flushOverviewBadge(): void;
  renderFullBadgeCanvas(canvas: HTMLCanvasElement, index: number, scale: number): number | null;
  drawFullOverviewBadge(index: number): void;
  ensureInstanceCapacity(required: number): void;
  adaptiveScale: number;
  readonly useCleanEcoBudget: boolean;
  shouldEnableBokeh(): boolean;
  readonly transmissionScale: number;
  canvasRect(): DOMRect;
  resize(): void;
  readRenderMetrics(): Record<string, unknown>;
  canBrowse(): boolean;
  setHover(cell: ArchiveCell | null): void;
  pickCell(x: number, y: number): { lane: number; row: number } | null;
  trackCoordinate(axis: DragAxis, value: number): number;
  dragProjection(): DragProjection;
  trackPosition(axis: DragAxis, coordinate: number): number;
  navigatePlane(coordinate: DragPosition): void;
  stopMomentum(): void;
  bindPointer(): void;
  update(time: number): void;
  readonly idleAmount: number;
  readonly isIdle: boolean;
  readonly isSettled: boolean;
  wake(): void;
  setContextLostNotice(visible: boolean): void;
  readonly detailVisibility: number;
  getStats(): {
    cardPlaneZ: number;
    topLeft: Array<number>;
    topRight: Array<number>;
    detailCassetteBottom: number | null;
    labelTopLeft: Array<number>;
    labelBottomLeft: Array<number>;
    stickerCenter: Array<number>;
    modelPosition: Array<number>;
    cameraPosition: Array<number>;
    fieldOfView: number;
    loaded: boolean;
    contextLost: boolean;
    drawCalls: number;
    renderedFrames: number;
    reusedFrames: number;
    superPerformance: boolean;
    triangles: number;
    archiveCount: number;
    archiveCandidates: number;
    archiveCulled: number;
    archiveCapacity: number;
    returningFiles: number;
    selectionPhase: string;
    pendingPulse: { lane: number; row: number } | null;
    pulses: Array<{ row: number; lane: number; time: number }>;
    frozenPulses: Array<{ row: number; lane: number; time: number; stoppedAt: number }>;
    selectedSlot: number;
    selectedLane: number;
    selectedCell: { lane: number; row: number };
    hoverCell: { lane: number; row: number } | null;
    hoverLifts: { [k: string]: number };
    dragTrack: { lane: number; row: number } | null;
    archiveMomentum: { phase: string; value: DragPosition; velocity: DragPosition } | null;
    holdingArchive: boolean;
    dragProjection: DragProjection;
    dragMapping: string | null;
    coordinateOrigin: { lane: number; row: number };
    poolBounds: { minLane: number; maxLane: number; minRow: number; maxRow: number };
    laneFocus: number;
    columnCamera: number;
    rotation: number;
    clearance: number;
    canInspect: boolean;
    detailCardOpen: boolean;
    detailDrawer: number;
    detailHover: DetailHotspot | null;
    detailSelection: { active: boolean; length: number };
    detailToggle: {
      state: 'visible' | 'hide' | 'hidden' | 'reveal';
      visibility: number;
      switching: boolean;
    };
    coverDissolve: { state: 'visible' | 'hide' | 'hidden' | 'reveal'; visibility: number };
    returnPhase: string;
    extraction: number;
    appearance: number;
    cameraDetail: number;
    idleGain: number;
    cameraDistance: number;
    cameraNear: number;
    cameraFar: number;
    fogNear: number;
    fogFar: number;
    overviewSlotLights: {
      activeGain: number;
      baseline: 'constant';
      maximum: number;
      bar: { lane: number; row: number };
      selected: { cell: { lane: number; row: number }; intensity: number };
      active: Array<{
        cell: { lane: number; row: number };
        intensity: number;
        position: Array<number>;
      }>;
      sameLane: Array<{ offset: number; direct: number; reflection: number }>;
      lateralNeighbors: Array<{
        laneOffset: number;
        rowOffset: number;
        reflection: number;
        lateral: number;
        topRail: number;
      }>;
    };
    overviewAreaLight: {
      slot: number;
      selectedCell: { lane: number; row: number };
      selectedIntensity: number;
      position: Array<number>;
      intensity: number;
      width: number;
      height: number;
    };
    returningAppearance: Array<{
      slot: number;
      clarity: number | undefined;
      cell: { lane: number; row: number };
      lift: number;
      quality: number;
      rotation: number;
      worldY: number;
      phase: string;
    }>;
    rail: number;
    intro: { elapsed: number; fullLiftUnlocked: boolean } | null;
    rearrange: {
      elapsed: number;
      phase: 'press' | 'swap' | 'rise' | 'light';
      swapped: boolean;
      fullLiftUnlocked: boolean;
      swapShiftX: number;
    } | null;
  };
  createFrameField(time: number, dt: number): ArchiveFrameField;
  updateDetailAndBodies(
    dt: number,
    detailBlend: number,
    trackX: number,
    hoverLift: ArchiveSceneHoverLift,
    frame: ArchiveFrameField,
  ): ArchiveDetailFrame;
  updateVisualRig(
    dt: number,
    trackX: number,
    hoverLift: ArchiveSceneHoverLift,
    frame: ArchiveFrameField,
    detailFrame: ArchiveDetailFrame,
  ): ArchiveRigFrame;
  renderFrame(
    idle: boolean,
    trackX: number,
    hoverLift: ArchiveSceneHoverLift,
    frame: ArchiveFrameField,
    detailFrame: ArchiveDetailFrame,
    rigFrame: ArchiveRigFrame,
  ): void;
}
