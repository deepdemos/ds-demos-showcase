import * as THREE from 'three';
import { MAX_OVERVIEW_SLOT_LIGHTS } from '../archive-slot-underlight';
import { OVERVIEW_RECT_LIGHT_HEIGHT, OVERVIEW_RECT_LIGHT_WIDTH } from '../scene-fields';
import { DeferredDispose } from './lifecycle';

/** ArchiveScene 中独立初始化的总览灯光状态。 */
export class ArchiveSceneState {
  public readonly deferredDispose = new DeferredDispose();
  public readonly overviewBottomLight = { value: 1 };
  public readonly overviewSelectedSlotProximity = { value: 1 };
  public readonly arrayBottomLight = { value: 1 };
  public readonly overviewTrackOffset = { value: new THREE.Vector2() };
  public readonly overviewSlotLightGain = { value: 1 };
  public readonly overviewSlotLightsUniform = {
    value: Array.from({ length: MAX_OVERVIEW_SLOT_LIGHTS }, () => new THREE.Vector3()),
  };
  public readonly overviewAreaLight = new THREE.RectAreaLight(
    '#ffba60',
    0,
    OVERVIEW_RECT_LIGHT_WIDTH,
    OVERVIEW_RECT_LIGHT_HEIGHT,
  );
  public readonly overviewLightStripMaterial = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#ffd28a'),
    transparent: true,
    opacity: 0,
    depthWrite: false,
    toneMapped: false,
  });
  public readonly overviewLightStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(46, 0.22),
    this.overviewLightStripMaterial,
  );
  public readonly studioSkyLight = new THREE.HemisphereLight('#fff3e8', '#b88b68', 0);
}
