import type { CSSProperties } from 'react';
import type { ModelProvider } from '../../model-provider';
import type { ModelVoteEntry } from '../../model-votes-data';
import { GhostButton } from '../ui';
import { EtchMaskDefs } from './EtchMaskDefs';
import type { ModelVotesOverlayController } from './model-votes-overlay-controller';

interface ModelVotesOverlayViewProps {
  controller: ModelVotesOverlayController;
  entries: readonly ModelVoteEntry[];
  activeSortId: string | null;
  expanded: boolean;
  hoveredIndex: number;
  resolveProviderUrl: (provider: ModelProvider) => string;
}

export function ModelVotesOverlayView({
  controller,
  entries,
  activeSortId,
  expanded,
  hoveredIndex,
  resolveProviderUrl,
}: ModelVotesOverlayViewProps) {
  const count = entries.length;

  return (
    <aside
      id="model-votes-panel"
      ref={controller.rootRef}
      className="model-votes"
      aria-label="模型票数排行"
      style={{ '--stack-count': String(Math.max(1, count)) } as CSSProperties}
    >
      <EtchMaskDefs masks={controller.allMasks} />
      <div ref={controller.stageWrapRef} className="model-votes-stage">
        <div
          ref={controller.layoutRef}
          className="model-votes-layout"
          onPointerEnter={controller.handleLayoutPointerEnter}
          onPointerMove={controller.handleLayoutPointerMove}
          onPointerLeave={controller.handleLayoutPointerLeave}
          onFocusCapture={controller.handleLayoutFocusCapture}
          onBlurCapture={controller.handleLayoutBlurCapture}
        >
          <GhostButton
            ref={controller.barRef}
            className="model-votes-bar"
            aria-expanded={expanded}
            aria-controls="model-votes-body"
            aria-label={expanded ? '折叠模型票数排行' : '展开模型票数排行'}
            onClick={controller.handleToggleClick}
          >
            <span
              ref={controller.stackAnchorRef}
              className="model-votes-stack-anchor"
              aria-hidden="true"
            />
            <span ref={controller.barMetaRef} className="model-votes-bar-meta">
              <span className="model-votes-bar-title">模型票数</span>
              <span className="model-votes-bar-count">{count}</span>
              <span className="model-votes-chevron" aria-hidden="true">
                ▾
              </span>
            </span>
          </GhostButton>
          <ul
            id="model-votes-body"
            ref={controller.listRef}
            className="model-votes-grid"
            aria-hidden={!expanded}
            onPointerLeave={() => controller.setHoveredIndex(-1)}
          >
            {entries.map((entry, index) => {
              const isActive = activeSortId !== null && entry.id === activeSortId;
              const isHovered = hoveredIndex === index;
              const formattedScore = entry.score !== undefined ? entry.score.toFixed(2) : null;
              return (
                <li
                  key={entry.id}
                  className="model-vote-item"
                  style={{ '--i': String(index) } as CSSProperties}
                >
                  <GhostButton
                    ref={(element) => {
                      controller.rowButtonRefs.current[index] = element;
                    }}
                    className="model-vote-row"
                    data-model-id={entry.id}
                    data-index={String(index)}
                    data-active={String(isActive)}
                    data-hovered={String(isHovered)}
                    aria-pressed={isActive}
                    tabIndex={expanded ? 0 : -1}
                    onPointerEnter={(event) => controller.handleRowPointerEnter(index, event)}
                    onFocus={(event) => controller.handleRowFocus(index, event)}
                    onBlur={controller.handleRowBlur}
                    onClick={() => controller.handleRowClick(entry)}
                  >
                    <span
                      ref={(element) => {
                        controller.iconSlotRefs.current[index] = element;
                      }}
                      className="model-vote-icon-slot"
                      aria-hidden="true"
                    />
                    <div
                      ref={(element) => {
                        controller.infoRefs.current[index] = element;
                      }}
                      className="model-vote-info"
                    >
                      <strong className="model-vote-name">{entry.name}</strong>
                      <div
                        className="model-vote-metrics"
                        aria-label={
                          formattedScore !== null
                            ? `评分 ${formattedScore}，${entry.votes} 票`
                            : undefined
                        }
                      >
                        {formattedScore !== null ? (
                          <>
                            <span className="model-vote-sep" aria-hidden="true">
                              ×
                            </span>
                            <span className="model-vote-score">{formattedScore}</span>
                            <span className="model-vote-count">({entry.votes})</span>
                          </>
                        ) : (
                          <span className="model-vote-count">{entry.votes} 票</span>
                        )}
                      </div>
                    </div>
                  </GhostButton>
                </li>
              );
            })}
          </ul>
        </div>
        <div ref={controller.flyersLayerRef} className="model-votes-flyers" aria-hidden="true">
          {entries.map((entry, index) => {
            const isActive = activeSortId !== null && entry.id === activeSortId;
            const isHovered = hoveredIndex === index;
            return (
              <span
                key={entry.id}
                ref={(element) => {
                  controller.flyerRefs.current[index] = element;
                }}
                className="model-vote-flyer"
                data-active={String(isActive)}
                data-hovered={String(isHovered)}
                style={
                  {
                    '--i': String(index),
                    zIndex: count - index,
                  } as CSSProperties
                }
              >
                <span
                  ref={(element) => {
                    controller.flyerInnerRefs.current[index] = element;
                  }}
                  className="model-vote-flyer-inner"
                >
                  {entry.provider ? (
                    <img
                      className="model-vote-provider-img"
                      src={resolveProviderUrl(entry.provider)}
                      alt=""
                      decoding="async"
                      aria-hidden="true"
                    />
                  ) : (
                    <span className="model-vote-monogram" aria-hidden="true">
                      {entry.monogram}
                    </span>
                  )}
                </span>
              </span>
            );
          })}
        </div>
        <span
          ref={controller.activeBarRef}
          className="model-votes-active-bar"
          aria-hidden="true"
          hidden
        />
      </div>
    </aside>
  );
}
