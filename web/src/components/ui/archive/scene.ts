import { OverviewCamera } from './overview-camera';
import * as THREE from 'three';
import { ArchiveVisibility } from './archive-visibility';
import { ArchiveDrawCoverage, ArchiveShadowCoverage } from './archive-draw-coverage';
import { InstanceUpdates } from './instance-updates';
import { RenderState } from './render-state';
import { SharedDepthBokeh } from './shared-depth';
import { createArchiveLighting, type LightingLook } from './archive-lighting';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import {
  detectSoftwareWebGL,
  matchingPreset,
  renderDimensions,
  superPerformanceQuality,
  normalizeQuality,
  OVERVIEW_TRANSMISSION_LIMIT,
} from './render-quality';
import { CardAppearance } from './appearance';
import { ArchiveSlotUnderlights } from './archive-slot-underlight';
import {
  defaultArchiveStore,
  type ArchiveCardStats,
  type ArchiveDataSource,
  type ArchiveRecord,
} from './data';
import {
  type DetailHotspot,
  type PulloutCardLayout,
  type ShowcaseStatRects,
} from './detail-card-surface';
import { type DetailTextSelection } from './detail-card-selection';
import { type ModelProvider } from './model-provider';
import {
  LOOP_COLUMNS,
  LOOP_ROWS,
  COLUMN_SPACING,
  ROW_SPACING,
  type ArchiveCell,
} from './archive-loop';
import { ArchiveDrag, ArchivePlaneMomentum, type DragPosition } from './archive-drag';
import { assetUrl as publicAsset } from './asset-url';
import { fullMotion, type MotionPreferences } from './motion-preferences';
import { baselineSelectionWave } from './motion';
import { MIST_RETURN_DURATION_MS } from './mist-etch-dissolve';
import {
  ARCHIVE_CANVAS_ARIA_LABEL,
  OVERVIEW_RECT_LIGHT_Y,
  OVERVIEW_RECT_LIGHT_Z_OFFSET,
  WARM,
  ease,
  type ArchiveFieldSnapshot,
  type FixedDetailCameraBasis,
  type FixedDetailCameraPose,
  type FrozenSelectionWavePulse,
  type MistDissolveShaderUniforms,
  type RearrangeOverrides,
  type SelectionWavePulse,
} from './scene-fields';
import { ensureRectAreaLightSupport } from './scene-underlight-shaders';
import { STICKER_CORNERS, STICKER_REST_CORNER } from './scene-detail-meshes';
import { overviewSceneMethods, type OverviewSceneMethods } from './scene-runtime/overview';
import {
  detailMeshesSceneMethods,
  type DetailMeshesSceneMethods,
} from './scene-runtime/detail-meshes';
import { detailCardSceneMethods, type DetailCardSceneMethods } from './scene-runtime/detail-card';
import {
  detailCameraSceneMethods,
  type DetailCameraSceneMethods,
} from './scene-runtime/detail-camera';
import { browseSceneMethods, type BrowseSceneMethods } from './scene-runtime/browse';
import { dataSceneMethods, type DataSceneMethods } from './scene-runtime/data';
import {
  cardContentSceneMethods,
  type CardContentSceneMethods,
} from './scene-runtime/card-content';
import { badgesSceneMethods, type BadgesSceneMethods } from './scene-runtime/badges';
import { inputSceneMethods, type InputSceneMethods } from './scene-runtime/input';
import { loaderSceneMethods, type LoaderSceneMethods } from './scene-runtime/loader';
import { updateSceneMethods, type UpdateSceneMethods } from './scene-runtime/update';
import {
  frameDetailSceneMethods,
  type FrameDetailSceneMethods,
} from './scene-runtime/frame-detail';
import {
  frameVisualSceneMethods,
  type FrameVisualSceneMethods,
} from './scene-runtime/frame-visual';
import {
  frameRenderSceneMethods,
  type FrameRenderSceneMethods,
} from './scene-runtime/frame-render';
import { stateSceneMethods, type StateSceneMethods } from './scene-runtime/state';
import { ArchiveSceneState } from './scene-runtime/base';

export class ArchiveScene extends ArchiveSceneState {
  declare revealImmediately: OverviewSceneMethods['revealImmediately'];
  declare playIntro: OverviewSceneMethods['playIntro'];
  declare finishIntro: OverviewSceneMethods['finishIntro'];
  declare finishRearrange: OverviewSceneMethods['finishRearrange'];
  declare dispose: OverviewSceneMethods['dispose'];
  declare setSuperPerformance: OverviewSceneMethods['setSuperPerformance'];
  declare overviewUnderlightContext: OverviewSceneMethods['overviewUnderlightContext'];
  declare installOverviewFloorLight: OverviewSceneMethods['installOverviewFloorLight'];
  declare installOverviewUnderlight: OverviewSceneMethods['installOverviewUnderlight'];
  declare applyOverviewUnderlight: OverviewSceneMethods['applyOverviewUnderlight'];
  declare setGroupSlotLight: OverviewSceneMethods['setGroupSlotLight'];
  declare prepareOutgoingPrewarm: OverviewSceneMethods['prepareOutgoingPrewarm'];
  declare setOverviewSlotLightGain: OverviewSceneMethods['setOverviewSlotLightGain'];
  declare appearanceInSlot: OverviewSceneMethods['appearanceInSlot'];
  declare syncOverviewSlotLights: OverviewSceneMethods['syncOverviewSlotLights'];
  declare currentRearrangeShiftX: OverviewSceneMethods['currentRearrangeShiftX'];
  declare waitInitialProviderLogo: OverviewSceneMethods['waitInitialProviderLogo'];
  declare warmUpOverview: OverviewSceneMethods['warmUpOverview'];
  declare prewarmOutgoingPrograms: OverviewSceneMethods['prewarmOutgoingPrograms'];
  declare initDetailStickerMesh: DetailMeshesSceneMethods['initDetailStickerMesh'];
  declare initDetailCoverMesh: DetailMeshesSceneMethods['initDetailCoverMesh'];
  declare resetCoverDissolveToVisible: DetailMeshesSceneMethods['resetCoverDissolveToVisible'];
  declare updateCoverDissolve: DetailMeshesSceneMethods['updateCoverDissolve'];
  declare bindCoverFrontTexture: DetailMeshesSceneMethods['bindCoverFrontTexture'];
  declare invalidateOverviewCoverCache: DetailMeshesSceneMethods['invalidateOverviewCoverCache'];
  declare drawFullDetailCover: DetailMeshesSceneMethods['drawFullDetailCover'];
  declare ensureFullDetailCover: DetailMeshesSceneMethods['ensureFullDetailCover'];
  declare bindOverviewCover: DetailMeshesSceneMethods['bindOverviewCover'];
  declare flushDetailCover: DetailMeshesSceneMethods['flushDetailCover'];
  declare initHoverStickerMesh: DetailMeshesSceneMethods['initHoverStickerMesh'];
  declare bindHoverStickerTexture: DetailMeshesSceneMethods['bindHoverStickerTexture'];
  declare initDetailToggleMesh: DetailMeshesSceneMethods['initDetailToggleMesh'];
  declare redrawDetailToggleCanvas: DetailMeshesSceneMethods['redrawDetailToggleCanvas'];
  declare handleDetailToggleOpenChange: DetailMeshesSceneMethods['handleDetailToggleOpenChange'];
  declare applyStickerPeel: DetailMeshesSceneMethods['applyStickerPeel'];
  declare redrawDetailSticker: DetailMeshesSceneMethods['redrawDetailSticker'];
  declare currentDetailSurfaceState: DetailCardSceneMethods['currentDetailSurfaceState'];
  declare clearDetailTextSelectionState: DetailCardSceneMethods['clearDetailTextSelectionState'];
  declare redrawDetailUnderlayCard: DetailCardSceneMethods['redrawDetailUnderlayCard'];
  declare scrollDetailCard: DetailCardSceneMethods['scrollDetailCard'];
  declare setDetailHover: DetailCardSceneMethods['setDetailHover'];
  declare setDetailCardOpen: DetailCardSceneMethods['setDetailCardOpen'];
  declare handleDetailHotspotClick: DetailCardSceneMethods['handleDetailHotspotClick'];
  declare pickDetailCardCanvasPoint: DetailCardSceneMethods['pickDetailCardCanvasPoint'];
  declare beginDetailTextSelection: DetailCardSceneMethods['beginDetailTextSelection'];
  declare updateDetailTextSelection: DetailCardSceneMethods['updateDetailTextSelection'];
  declare finishDetailTextSelection: DetailCardSceneMethods['finishDetailTextSelection'];
  declare clearDetailTextSelection: DetailCardSceneMethods['clearDetailTextSelection'];
  declare getSelectedDetailText: DetailCardSceneMethods['getSelectedDetailText'];
  declare selectAllDetailText: DetailCardSceneMethods['selectAllDetailText'];
  declare markDetailSelectionCopied: DetailCardSceneMethods['markDetailSelectionCopied'];
  declare copyDetailPrompt: DetailCardSceneMethods['copyDetailPrompt'];
  declare copySelectedDetailText: DetailCardSceneMethods['copySelectedDetailText'];
  declare pickDetailHotspot: DetailCameraSceneMethods['pickDetailHotspot'];
  declare captureFixedDetailCameraEntry: DetailCameraSceneMethods['captureFixedDetailCameraEntry'];
  declare applyFixedDetailCameraMove: DetailCameraSceneMethods['applyFixedDetailCameraMove'];
  declare applyFixedDetailProjection: DetailCameraSceneMethods['applyFixedDetailProjection'];
  declare overviewVisualLift: DetailCameraSceneMethods['overviewVisualLift'];
  declare usePortraitDetailSheet: DetailCameraSceneMethods['usePortraitDetailSheet'];
  declare solveFixedDetailCameraPose: DetailCameraSceneMethods['solveFixedDetailCameraPose'];
  declare fixedDetailCameraBasisChanged: DetailCameraSceneMethods['fixedDetailCameraBasisChanged'];
  declare setMode: DetailCameraSceneMethods['setMode'];
  declare setReduced: DetailCameraSceneMethods['setReduced'];
  declare setMotion: DetailCameraSceneMethods['setMotion'];
  declare setQuality: DetailCameraSceneMethods['setQuality'];
  declare cellPosition: BrowseSceneMethods['cellPosition'];
  declare rebaseCoordinates: BrowseSceneMethods['rebaseCoordinates'];
  declare isDetailBadgeActive: BrowseSceneMethods['isDetailBadgeActive'];
  declare badgeAnisotropy: BrowseSceneMethods['badgeAnisotropy'];
  declare select: BrowseSceneMethods['select'];
  declare applyReloadStateAndOverrides: BrowseSceneMethods['applyReloadStateAndOverrides'];
  declare disposeReloadCaches: BrowseSceneMethods['disposeReloadCaches'];
  declare bindReloadSelectedBadge: BrowseSceneMethods['bindReloadSelectedBadge'];
  declare flushReloadCachesAndBindSelected: BrowseSceneMethods['flushReloadCachesAndBindSelected'];
  declare reloadData: DataSceneMethods['reloadData'];
  declare invalidateOverviewFullCache: DataSceneMethods['invalidateOverviewFullCache'];
  declare refreshRecord: DataSceneMethods['refreshRecord'];
  declare emitPulse: CardContentSceneMethods['emitPulse'];
  declare freezePulses: CardContentSceneMethods['freezePulses'];
  declare createOutgoingGroup: CardContentSceneMethods['createOutgoingGroup'];
  declare acquireOutgoingGroup: CardContentSceneMethods['acquireOutgoingGroup'];
  declare releaseOutgoingGroup: CardContentSceneMethods['releaseOutgoingGroup'];
  declare disposeOutgoing: CardContentSceneMethods['disposeOutgoing'];
  declare drawLabel: CardContentSceneMethods['drawLabel'];
  declare refreshSelectedBadge: CardContentSceneMethods['refreshSelectedBadge'];
  declare loadCardPhoto: CardContentSceneMethods['loadCardPhoto'];
  declare setCardPhoto: CardContentSceneMethods['setCardPhoto'];
  declare setCardStats: CardContentSceneMethods['setCardStats'];
  declare getModelProviderLogo: CardContentSceneMethods['getModelProviderLogo'];
  declare drawOverviewHeading: CardContentSceneMethods['drawOverviewHeading'];
  declare drawHoverBadge: CardContentSceneMethods['drawHoverBadge'];
  declare bindOverviewHeaderBadge: BadgesSceneMethods['bindOverviewHeaderBadge'];
  declare bindOverviewFullBadge: BadgesSceneMethods['bindOverviewFullBadge'];
  declare ensureFullOverviewBadge: BadgesSceneMethods['ensureFullOverviewBadge'];
  declare flushOverviewBadge: BadgesSceneMethods['flushOverviewBadge'];
  declare renderFullBadgeCanvas: BadgesSceneMethods['renderFullBadgeCanvas'];
  declare drawFullOverviewBadge: BadgesSceneMethods['drawFullOverviewBadge'];
  declare ensureInstanceCapacity: BadgesSceneMethods['ensureInstanceCapacity'];
  declare canvasRect: InputSceneMethods['canvasRect'];
  declare resize: InputSceneMethods['resize'];
  declare readRenderMetrics: InputSceneMethods['readRenderMetrics'];
  declare canBrowse: InputSceneMethods['canBrowse'];
  declare setHover: InputSceneMethods['setHover'];
  declare pickCell: InputSceneMethods['pickCell'];
  declare trackCoordinate: InputSceneMethods['trackCoordinate'];
  declare dragProjection: InputSceneMethods['dragProjection'];
  declare trackPosition: InputSceneMethods['trackPosition'];
  declare navigatePlane: InputSceneMethods['navigatePlane'];
  declare stopMomentum: InputSceneMethods['stopMomentum'];
  declare bindPointer: InputSceneMethods['bindPointer'];
  declare load: LoaderSceneMethods['load'];
  declare update: UpdateSceneMethods['update'];
  declare createFrameField: UpdateSceneMethods['createFrameField'];
  declare updateDetailAndBodies: FrameDetailSceneMethods['updateDetailAndBodies'];
  declare updateVisualRig: FrameVisualSceneMethods['updateVisualRig'];
  declare renderFrame: FrameRenderSceneMethods['renderFrame'];
  declare wake: StateSceneMethods['wake'];
  declare setContextLostNotice: StateSceneMethods['setContextLostNotice'];
  declare getStats: StateSceneMethods['getStats'];

  public inputEvents = new AbortController();

  get isIntroActive() {
    return this.intro !== null;
  }
  get isRearrangeActive() {
    return this.rearrange !== null;
  }

  public superPerformance = false;

  /** Override the moving slot highlight only. The constant low underlight
   *  remains visible for same-camera A/B acceptance. */

  public slotLightAttribute?: THREE.InstancedBufferAttribute;
  public neighborLightAttribute?: THREE.InstancedBufferAttribute;
  public lateralLightAttribute?: THREE.InstancedBufferAttribute;
  public topRailLightAttribute?: THREE.InstancedBufferAttribute;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  // The reference uses a long lens 72–140 units from the cassette. A 0.1 near
  // plane quantizes adjacent optical layers to the same depth (visible shimmer).
  // All visible foreground geometry is beyond 5; retain the framing and lens.
  readonly camera = new THREE.PerspectiveCamera(34, 16 / 9, 5, 300);
  public composer: EffectComposer;
  public bokeh: BokehPass;
  public instances: THREE.InstancedMesh[] = [];
  public outgoingPrewarm: THREE.Group[] = [];
  public outgoingPool: THREE.Group[] = [];
  public matrixUpdates?: InstanceUpdates;
  public slotLightUpdates?: InstanceUpdates;
  public neighborLightUpdates?: InstanceUpdates;
  public lateralLightUpdates?: InstanceUpdates;
  public topRailLightUpdates?: InstanceUpdates;
  public renderState = new RenderState();
  public shadowState = new RenderState();
  public shadowTick = 0;
  public shadowStale = false;
  public warmingUp = false;
  public idleNow = false;
  // -Infinity keeps the first press from ever matching; the archive index is
  // stored rather than the cell so a rebase cannot invalidate a pending press.
  public lastPress = { file: -1, time: -Infinity };
  public renderedFrames = 0;
  public reusedFrames = 0;
  public visibility = new ArchiveVisibility();
  public drawCoverage = new ArchiveDrawCoverage();
  public shadowCoverage?: ArchiveShadowCoverage;
  public instanceCapacity = Math.max(LOOP_COLUMNS * LOOP_ROWS, 640);
  public drawnCells: ArchiveCell[] = [];
  public readonly hiddenCellKeys = new Set<string>();
  public model = new THREE.Group();
  public appearance = new CardAppearance();
  public cursor = new THREE.Vector2();
  public raycaster = new THREE.Raycaster();
  public readonly pickInvMatrix = new THREE.Matrix4();
  public readonly pickInstMatrix = new THREE.Matrix4();
  public readonly pickIdentityMatrix = new THREE.Matrix4();
  public readonly pickLocalRay = new THREE.Ray();
  public readonly pickHitPoint = new THREE.Vector3();
  public readonly focalPointScratch = new THREE.Vector3();
  public cachedCanvasRect: DOMRect | null = null;
  public lastInspectionState = '';
  public dummy = new THREE.Object3D();
  public cells: ArchiveCell[] = [];
  public selectedCell: ArchiveCell = { lane: 2, row: 12 };
  public readonly slotUnderlights = new ArchiveSlotUnderlights(this.selectedCell);
  public coordinateOrigin: ArchiveCell = { lane: 0, row: 0 };
  public lift = { value: 0, velocity: 0 };
  public rail = { value: 0, velocity: 0 };
  public shoulder = { value: 12, velocity: 0 };
  public laneFocus = { value: 2, velocity: 0 };
  public columnCamera = { value: 0, velocity: 0 };
  public returnY: number | null = null;
  public canInspect = false;
  public clearance = 0;
  public pulseGain = 1;
  public idleGain = 0;
  public lastInteraction = 0;
  public readonly overviewCamera = new OverviewCamera();
  public cameraAim = new THREE.Vector3();
  public fixedDetailCameraHeld = false;
  public detailCameraMove = { value: 0, velocity: 0 };
  public detailCameraAimMove = { value: 0, velocity: 0 };
  public fixedDetailCameraPose?: FixedDetailCameraPose;
  public fixedDetailTargetPose?: FixedDetailCameraPose;
  public fixedDetailLiftTarget?: number;
  public fixedDetailCameraBasis?: FixedDetailCameraBasis;
  public overviewCameraReady = false;
  public cameraInitialized = false;
  public disposed = false;
  public softwareWebGL = false;
  public contextLost = false;
  public contextLostNotice: HTMLElement | null = null;
  public consecutiveReusedFrames = 0;
  public lastRenderedFocusDepth?: number;
  public readonly modelBounds = new THREE.Box3();
  public outgoing: {
    group: THREE.Group;
    slot: number;
    cell: ArchiveCell;
    lift: { value: number; velocity: number };
    returnY: number | null;
  }[] = [];
  public pulses: SelectionWavePulse[] = [];
  public frozenPulses: FrozenSelectionWavePulse[] = [];
  public pendingPulse: ArchiveCell | null = null;
  public selectedSlot = 76;
  public detail = 0;
  public targetDetail = 0;
  public reveal = 0;
  public targetReveal = 0;
  public intro: {
    elapsed: number;
    fullLiftUnlocked: boolean;
    started: boolean;
  } | null = null;
  public introRelease: {
    elapsed: number;
    age: number;
    cell: ArchiveCell;
  } | null = null;
  public rearrange: {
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
  } | null = null;
  public rearrangeRelease: {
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
  } | null = null;
  public rearrangeRowOffsets = new Map<number, number>();

  public last: number | null = null;
  public pointer = new THREE.Vector2();
  public dragging = false;
  public hoverCell: ArchiveCell | null = null;
  public hoverLifts = new Map<string, number>();
  public archiveDrag = new ArchiveDrag();
  public dragTrack: DragPosition | null = null;
  public navigatingDrag = false;
  public archiveMomentum: {
    motion: ArchivePlaneMomentum;
    time: number;
  } | null = null;
  public holdingArchive = false;
  public cancelPointer = () => {};
  public pendingHover: Pick<PointerEvent, 'clientX' | 'clientY' | 'pointerType'> | null = null;
  public flushHover = () => {};
  /** 详情旋转或拖动结束后，用最后的指针位置补算一次悬停。 */
  public refreshDetailHover = () => {};
  public detailHoverRefreshPending = false;
  public rotation = 0;
  public targetRotation = 0;
  public light: THREE.SpotLight;
  public fillLight: THREE.DirectionalLight;
  public clock = 0;
  public pulseClock = 0;
  public loaded = false;
  public labelCanvas = document.createElement('canvas');
  public labelTexture?: THREE.CanvasTexture;
  public overviewBadgeCanvas = document.createElement('canvas');
  public overviewBadgeTexture?: THREE.CanvasTexture;
  public readonly overviewBadgeUniform = {
    value: undefined as THREE.Texture | undefined,
  };
  public readonly overviewBadgeHeadingEdge = { value: 1 };
  public readonly overviewBadgeHeightFraction = { value: 1 };
  public overviewBadgeFullHeadingEdge = 1;
  public overviewBadgeFullIndex = -1;
  public overviewBadgeFullDirty = true;
  public overviewBadgeFullAfter = 0;
  public overviewBadgeDirty = false;
  public overviewHeaderCache = new Map<
    number,
    {
      canvas: HTMLCanvasElement;
      texture: THREE.CanvasTexture;
      headingEdge: number;
      providerLoaded: boolean;
    }
  >();
  public overviewFullCache = new Map<
    number,
    {
      canvas: HTMLCanvasElement;
      texture: THREE.CanvasTexture;
      headingEdge: number;
      providerLoaded: boolean;
      hasPhoto: boolean;
    }
  >();
  public pendingOverviewBadgeRefresh = false;
  public hoverBadgeFallback?: THREE.CanvasTexture;
  public hoverBadgeCache = new Map<
    number,
    {
      canvas: HTMLCanvasElement;
      texture: THREE.CanvasTexture;
    }
  >();
  public readonly hoverBadgeUniform = {
    value: undefined as THREE.CanvasTexture | undefined,
  };
  public readonly hoverBadgeInstance = { value: -1 };
  public hoverBadgeIndex = -1;
  public readonly modelProviderImages = new Map<ModelProvider, HTMLImageElement>();
  public cardPhotos = new Map<number, HTMLImageElement | null>();
  public cardPhotoSrc = new Map<number, string>();
  public cardPhotoTokens = new Map<number, number>();
  public cardPhotoSeq = 0;
  public cardStatsOverrides = new Map<number, ArchiveCardStats>();
  /** GLB 是否内置了烘焙的 REF 卡面贴图（用于判断总览与离场副本是否共享烘焙卡面）。 */
  public hasBakedCardTexture = false;
  public selectedIndex = 0;
  /** 卡面前表面的模型局部 Z；旧模型没有 card 角色时保留旧铭牌平面值。 */
  public cardPlaneZ = 0.255;
  public glassFrontZ = 0.0505;
  public lastShowcaseStatRects: ShowcaseStatRects = {};
  public detailHoveredHotspot: DetailHotspot | null = null;
  public detailDrawerOpen = false;
  public detailDrawer = { value: 0, velocity: 0 };
  public detailCardScrollY = 0;
  public detailCopiedRecord?: ArchiveRecord;
  public detailCopiedTimer = 0;
  public detailTextSelection: DetailTextSelection | null = null;
  public detailTextSelecting = false;
  public detailTextDragClient: { x: number; y: number } | null = null;
  public detailTextAutoScrollSpeed = 0;
  public detailSelectionCopied = false;
  public detailSelectionCopiedTimer = 0;
  public detailUnderlayCanvas = document.createElement('canvas');
  public detailUnderlayTexture?: THREE.CanvasTexture;
  public detailPulloutLayout: PulloutCardLayout | null = null;
  public detailStickerGroup?: THREE.Group;
  public detailStickerGeom?: THREE.PlaneGeometry;
  public detailStickerBasePos?: Float32Array;
  /** 四角卷翘弹簧，顺序与 STICKER_CORNERS 一致；只有右下角在静置时保留轻卷。 */
  public readonly detailStickerCornerPeel = STICKER_CORNERS.map((_, corner) => ({
    value: corner === STICKER_REST_CORNER ? 0.24 : 0,
    velocity: 0,
  }));
  public readonly detailStickerPeelScratch = new Float32Array(STICKER_CORNERS.length);
  public detailStickerLastPeels = [-1, -1, -1, -1];
  /** 指针当前落在哪个角（-1 表示不在贴纸上），仅在贴纸上时参与掀起。 */
  public detailStickerHoverCorner = -1;
  public detailStickerShadowPeel = {
    value: new THREE.Vector4(0, 0.24, 0, 0),
  };
  public detailStickerCanvas = document.createElement('canvas');
  public detailStickerDirty = true;
  public detailStickerTexture?: THREE.CanvasTexture;
  public detailStickerBackTexture?: THREE.CanvasTexture;
  public detailStickerShadowTexture?: THREE.CanvasTexture;
  public detailStickerFrontMat?: THREE.MeshPhysicalMaterial;
  public detailStickerBackMat?: THREE.MeshPhysicalMaterial;
  public detailStickerShadowMat?: THREE.MeshBasicMaterial;
  public detailCoverGroup?: THREE.Group;
  public detailCoverCanvas = document.createElement('canvas');
  public detailCoverTexture?: THREE.CanvasTexture;
  public detailCoverBackTexture?: THREE.CanvasTexture;
  public detailCoverShadowTexture?: THREE.CanvasTexture;
  public detailCoverFrontMat?: THREE.MeshPhysicalMaterial;
  public detailCoverBackMat?: THREE.MeshPhysicalMaterial;
  public detailCoverShadowMat?: THREE.MeshBasicMaterial;
  public readonly detailCoverDissolveProgress = { value: 0 };
  public detailCoverDissolveMode: 'visible' | 'hide' | 'hidden' | 'reveal' = 'visible';
  public detailCoverFullIndex = -1;
  public detailCoverFullDirty = true;
  public detailCoverDirty = true;
  public detailCoverBoundIndex = -1;
  public overviewCoverCache = new Map<
    number,
    {
      canvas: HTMLCanvasElement;
      texture: THREE.CanvasTexture;
      hasPhoto: boolean;
      stale: boolean;
    }
  >();
  public hoverStickerGroup?: THREE.Group;
  public hoverStickerFrontMat?: THREE.MeshPhysicalMaterial;
  public hoverStickerShadowMat?: THREE.MeshBasicMaterial;
  public hoverStickerCell: ArchiveCell | null = null;
  public hoverStickerIndex = -1;
  public hoverStickerCache = new Map<
    number,
    { canvas: HTMLCanvasElement; texture: THREE.CanvasTexture }
  >();
  public readonly hoverStickerMatrix = new THREE.Matrix4();
  public readonly hoverStickerPos = new THREE.Vector3();
  public readonly hoverStickerQuat = new THREE.Quaternion();
  public detailToggleGroup?: THREE.Group;
  public detailToggleInMesh?: THREE.Mesh;
  public detailToggleOutMesh?: THREE.Mesh;
  public detailToggleInCanvas = document.createElement('canvas');
  public detailToggleOutCanvas = document.createElement('canvas');
  public detailToggleInTexture?: THREE.CanvasTexture;
  public detailToggleOutTexture?: THREE.CanvasTexture;
  public detailToggleInUniforms?: MistDissolveShaderUniforms;
  public detailToggleOutUniforms?: MistDissolveShaderUniforms;
  public detailToggleMode: 'hidden' | 'reveal' | 'visible' | 'hide' = 'hidden';
  public detailToggleElapsed = 0;
  public detailToggleDuration = MIST_RETURN_DURATION_MS / 1000;
  public detailToggleVisibility = 0;
  public detailToggleLabelOpen = false;
  public detailToggleSwitchActive = false;
  public detailToggleSwitchElapsed = 0;
  public readonly hoverStickerScale = new THREE.Vector3();
  public readonly detailPickPlane = new THREE.Plane();
  public readonly detailPickPoint = new THREE.Vector3();
  public labelMark = new Image();
  public motion: MotionPreferences = fullMotion();
  public adaptiveScale = 1;
  public quality = normalizeQuality(undefined);
  public appliedQuality = '';
  public smaa = new SMAAPass();
  onSelect?: (index: number, cell?: ArchiveCell) => void;
  /** A second press on the already selected card within the double-press window. */
  onOpen?: (index: number) => void;
  onHover?: (index: number | null) => void;
  onNavigate?: (axis: 'row' | 'lane', direction: number) => void;
  onIntroChange?: (active: boolean) => void;
  onCopyPrompt?: (text: string) => Promise<boolean>;
  onCopySelection?: (text: string) => Promise<boolean>;
  onDetailCardOpenChange?: () => void;
  constructor(
    public container: HTMLElement,
    public readonly selectionPulse = baselineSelectionWave,
    public readonly deferSelectionPulse = false,
    public readonly lightingLook: LightingLook = 'baseline',
    public readonly data: ArchiveDataSource = defaultArchiveStore,
    public readonly resolveAssetUrl: (path: string) => string = publicAsset,
  ) {
    super();
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.softwareWebGL = detectSoftwareWebGL(this.renderer.getContext());
    this.renderer.debug.checkShaderErrors = import.meta.env.DEV;
    const initW = Math.max(1, container.clientWidth);
    const initH = Math.max(1, container.clientHeight);
    const rect = container.getBoundingClientRect();
    const initial = renderDimensions(
      this.softwareWebGL ? superPerformanceQuality : this.quality,
      initW,
      initH,
      rect.width > 0 ? rect.width / initW : 1,
      devicePixelRatio,
      this.renderer.capabilities.maxTextureSize,
      this.softwareWebGL ? 921600 : 2073600,
    );
    this.renderer.setPixelRatio(initial.ratio);
    this.renderer.setSize(initW, initH);
    this.renderer.info.autoReset = false;
    this.renderer.shadowMap.enabled = !this.softwareWebGL;
    // All composer passes see the same geometry within one application frame.
    // Generate the shadow map in the beauty pass and reuse it in depth/normal passes.
    this.renderer.shadowMap.autoUpdate = false;
    // PCFSoftShadowMap 在 Three.js r18x 已弃用，运行时会被自动降级到 PCFShadowMap，
    // 这里直接设成 PCFShadowMap，避免以后版本移除后报错。
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.domElement.setAttribute('aria-label', ARCHIVE_CANVAS_ARIA_LABEL);
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.addEventListener(
      'webglcontextlost',
      (event) => {
        event.preventDefault();
        this.contextLost = true;
        this.consecutiveReusedFrames = 0;
        this.setContextLostNotice(true);
      },
      { signal: this.inputEvents.signal },
    );
    this.renderer.domElement.addEventListener(
      'webglcontextrestored',
      () => {
        this.contextLost = false;
        this.consecutiveReusedFrames = 0;
        this.setContextLostNotice(false);
        this.renderState.invalidate();
        this.shadowState.invalidate();
        this.shadowStale = false;
        this.shadowTick = 0;
      },
      { signal: this.inputEvents.signal },
    );
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) this.updateCoverDissolve(0, true);
      },
      { signal: this.inputEvents.signal },
    );
    this.scene.background = new THREE.Color(WARM.field);
    // The frame updates world matrices once after simulation; subsequent
    // beauty, normal, depth and transmission renders reuse those same matrices.
    this.scene.matrixWorldAutoUpdate = false;
    this.scene.fog = new THREE.Fog(WARM.field, 22, 47);
    ensureRectAreaLightSupport();
    const { key, fill } = createArchiveLighting(this.renderer, this.scene, lightingLook);
    this.light = key;
    this.fillLight = fill;
    this.light.castShadow = true;
    this.light.target.position.set(0, -2.2, 0);
    this.light.shadow.camera.near = 0.5;
    this.light.shadow.camera.far = 120;
    this.light.shadow.camera.updateProjectionMatrix();
    this.light.shadow.mapSize.set(2048, 2048);
    this.light.shadow.normalBias = lightingLook === 'refined' ? 0.018 : 0.035;
    this.light.shadow.bias = lightingLook === 'refined' ? -0.00012 : -0.0003;
    this.light.shadow.radius = 4;
    // Rotate local -Z onto world +Y once. The long local X edge stays on X.
    this.overviewAreaLight.rotation.x = Math.PI / 2;
    this.overviewAreaLight.position.set(
      (this.selectedCell.lane - 2) * COLUMN_SPACING,
      OVERVIEW_RECT_LIGHT_Y,
      (this.selectedCell.row - 15.5) * ROW_SPACING + OVERVIEW_RECT_LIGHT_Z_OFFSET,
    );
    this.scene.add(this.overviewAreaLight);
    this.overviewLightStrip.rotation.x = -Math.PI / 2;
    this.overviewLightStrip.position.set(
      (this.selectedCell.lane - 2) * COLUMN_SPACING,
      -4.52,
      (this.selectedCell.row - 15.5) * ROW_SPACING + OVERVIEW_RECT_LIGHT_Z_OFFSET,
    );
    this.overviewLightStrip.name = 'archive-overview-light-strip';
    this.scene.add(this.overviewLightStrip);
    this.scene.add(this.studioSkyLight);
    const floorMaterial = new THREE.MeshStandardMaterial({
      color: WARM.floor,
      roughness: 0.95,
    });
    this.installOverviewFloorLight(floorMaterial);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), floorMaterial);
    floor.rotation.x = -Math.PI / 2;
    floor.name = 'archive-floor';
    floor.position.y = -4.63;
    floor.receiveShadow = true;
    floor.renderOrder = -1;
    this.scene.add(floor);
    this.camera.position.set(-62.26, 35.98, 43.28);
    this.cameraAim.set(-0.5, 1.1, 0.4);
    this.camera.fov = 6.15;
    this.camera.lookAt(this.cameraAim);
    const composerSize = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const composerDepth = new THREE.DepthTexture(
      Math.max(1, composerSize.x),
      Math.max(1, composerSize.y),
    );
    composerDepth.format = THREE.DepthFormat;
    composerDepth.type = THREE.UnsignedIntType;
    const composerTarget = new THREE.WebGLRenderTarget(
      Math.max(1, composerSize.x),
      Math.max(1, composerSize.y),
      {
        type: THREE.HalfFloatType,
        depthTexture: composerDepth,
      },
    );
    this.composer = new EffectComposer(this.renderer, composerTarget);
    const logicalSize = this.renderer.getSize(new THREE.Vector2());
    this.composer.setSize(Math.max(1, logicalSize.x), Math.max(1, logicalSize.y));
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bokeh = new SharedDepthBokeh(this.scene, this.camera, {
      focus: 25,
      aperture: 0.0018,
      maxblur: 0.011,
    });
    this.composer.addPass(this.bokeh);
    this.smaa.enabled = false;
    this.composer.addPass(this.smaa);
    this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(initW, initH), 0.18, 0.5, 0.88));
    this.composer.addPass(new OutputPass());
    this.bindPointer();
  }

  public get isDetailCardOpen() {
    return this.detailDrawerOpen;
  }
  public get detailHover() {
    return this.detailHoveredHotspot;
  }

  /** Blend along a monotonic spherical arc from overview to detail framing. */

  /** Solve a 3/4-front hero close-up pose at constant telephoto FOV. */

  // Legacy review pages use the old whole-scene toggle.

  public get useCleanEcoBudget() {
    return !this.superPerformance && matchingPreset(this.quality) === 'original';
  }
  public shouldEnableBokeh() {
    return this.quality.depthOfField > 0 && (this.detail > 0.01 || this.targetDetail > 0);
  }
  public get transmissionScale() {
    return Math.min(this.quality.transmission, OVERVIEW_TRANSMISSION_LIMIT);
  }

  /** Previous metrics for this container; a corrupt value simply restarts them. */

  /** 0 while the array is driven by input, approaches 1 once it only breathes. */
  get idleAmount() {
    return this.idleGain;
  }
  /** True while the array is in its settled breathing state. */
  get isIdle() {
    return this.idleNow;
  }
  /** True once consecutive frames reuse exact state with zero WebGL draws, or while WebGL context is lost. */
  get isSettled() {
    if (!this.contextLost && this.detailTextSelecting && this.detailTextAutoScrollSpeed !== 0) {
      return false;
    }
    return this.contextLost || (this.consecutiveReusedFrames >= 2 && !this.renderState.isDirty);
  }
  /** Cheap wake signal for the frame governor and the idle settle timer. */

  get detailVisibility() {
    return ease((this.detail - 0.25) / 0.55);
  }
}

Object.assign(
  ArchiveScene.prototype,
  overviewSceneMethods,
  detailMeshesSceneMethods,
  detailCardSceneMethods,
  detailCameraSceneMethods,
  browseSceneMethods,
  dataSceneMethods,
  cardContentSceneMethods,
  badgesSceneMethods,
  inputSceneMethods,
  loaderSceneMethods,
  updateSceneMethods,
  frameDetailSceneMethods,
  frameVisualSceneMethods,
  frameRenderSceneMethods,
  stateSceneMethods,
);
