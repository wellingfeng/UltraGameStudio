// Moon Begin: declarative interactive visual diagram engine for isolated temporary chat.
// renderTemporaryChatVisual is serialized with toString() and injected into the sandboxed
// iframe script, so it MUST remain 100% self-contained (no outer closures or imports).
// All DOM and SVG elements are constructed via createElement / createElementNS and
// textContent — never innerHTML — preserving strict zero-XSS isolation.

export type TemporaryChatVisualTheme = 'paper' | 'dark';

export type TemporaryChatVisualUiState = {
  stateId?: string;
  activeStage?: number;
  relayMode?: 'flow' | 'step';
  presetId?: string;
  sliderVal?: number;
  toggles?: Record<string, string>;
  openSpine?: number;
  optionId?: string;
  memId?: string;
};

export type TemporaryChatVisualPinPill = {
  id: string;
  label: string;
  active: boolean;
  onSelect: () => void;
};

export type TemporaryChatVisualPinInfo = {
  cardKey: string;
  title: string;
  caption: string;
  pills?: TemporaryChatVisualPinPill[];
  onJump?: () => void;
};

export type TemporaryChatVisualOptions = {
  closed?: boolean;
  streaming?: boolean;
  theme?: TemporaryChatVisualTheme;
  cardKey?: string;
  landscape?: boolean;
  uiState?: TemporaryChatVisualUiState;
  onStateChange?: (next: TemporaryChatVisualUiState) => void;
  onPinChange?: (pinned: boolean, info?: TemporaryChatVisualPinInfo) => void;
  isPinned?: boolean;
  onExpand?: (raw: string, uiState: TemporaryChatVisualUiState) => void;
  onToggleTheme?: () => void;
};

export type TemporaryChatVisualElement = HTMLElement & {
  __ugsVisualApply?: (action: Record<string, string>) => boolean;
  __ugsVisualSetTheme?: (theme: TemporaryChatVisualTheme) => void;
  __ugsVisualSyncPin?: (pinned: boolean) => void;
};

export const TEMPORARY_CHAT_VISUAL_CSS = `
:root,[data-visual-theme="paper"]{
  --vc-font-mono:'JetBrains Mono','Cascadia Mono',Consolas,ui-monospace,monospace;
  --vc-card-bg:#fcfcfe;
  --vc-card-subtle:#f3f6fa;
  --vc-card-border:#dce3ee;
  --vc-card-divider:#e9eef5;
  --vc-ink:#14181f;
  --vc-ink-2:#546173;
  --vc-ink-3:#7d899b;
  --vc-blue:#0a84ff;
  --vc-blue-soft:#e8f3ff;
  --vc-blue-soft-border:#b8daff;
  --vc-blue-ink:#0663c2;
  --vc-orange:#ea7e24;
  --vc-orange-soft:#fff2e6;
  --vc-orange-soft-border:#fbd0a8;
  --vc-orange-ink:#b9570c;
  --vc-mint:#10a37f;
  --vc-mint-soft:#e6f8f3;
  --vc-mint-ink:#0a785d;
  --vc-rose:#e05288;
  --vc-rose-soft:#fdeef4;
  --vc-rose-ink:#a82459;
  --vc-pill-bg:#ffffff;
  --vc-pill-border:#d5dde8;
  --vc-pill-ink:#475569;
  --vc-pill-hover:#f1f5f9;
  --vc-pill-active-bg:#0a84ff;
  --vc-pill-active-ink:#ffffff;
  --vc-bar-track:#e8edf5;
  --vc-chip-bg:#1b2f4b;
  --vc-chip-border:#34598c;
  --vc-chip-ink:#93c5fd;
  --vc-chip-orange-bg:#382414;
  --vc-chip-orange-border:#7c4a1f;
  --vc-chip-orange-ink:#fdba74;
}
[data-visual-theme="dark"]{
  --vc-card-bg:#191d24;
  --vc-card-subtle:#20252e;
  --vc-card-border:#2c3340;
  --vc-card-divider:#262c37;
  --vc-ink:#eef2f8;
  --vc-ink-2:#9ba6b8;
  --vc-ink-3:#707c90;
  --vc-blue:#3b9eff;
  --vc-blue-soft:#1a2d44;
  --vc-blue-soft-border:#2d517b;
  --vc-blue-ink:#89c4ff;
  --vc-orange:#f59542;
  --vc-orange-soft:#362517;
  --vc-orange-soft-border:#664325;
  --vc-orange-ink:#f9b677;
  --vc-mint:#34d399;
  --vc-mint-soft:#163128;
  --vc-mint-ink:#6ee7b7;
  --vc-rose:#f472b6;
  --vc-rose-soft:#361c2c;
  --vc-rose-ink:#f9a8d4;
  --vc-pill-bg:#20252e;
  --vc-pill-border:#333b4a;
  --vc-pill-ink:#b2bccd;
  --vc-pill-hover:#29303c;
  --vc-pill-active-bg:#2589f5;
  --vc-pill-active-ink:#ffffff;
  --vc-bar-track:#252b36;
}
.visual-card,.visual-modal-card{
  background:var(--vc-card-bg);
  color:var(--vc-ink);
  border:1px solid var(--vc-card-border);
  border-radius:14px;
  padding:14px 14px 13px;
  margin:10px 0 12px;
  display:flex;
  flex-direction:column;
  gap:11px;
  position:relative;
  text-align:left;
  font-family:system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;
  line-height:1.5;
  transition:border-color .18s,box-shadow .18s,background-color .18s;
}
.visual-card.is-highlighted{
  border-color:var(--vc-blue);
  box-shadow:0 0 0 3px var(--vc-blue-soft);
}
.visual-card button,.pinned-visual-dock button,.visual-modal-card button{
  display:inline-flex;align-items:center;justify-content:center;
  width:auto;height:auto;border-radius:99px;
  font:inherit;cursor:pointer;flex-shrink:0;
}
.visual-card svg,.visual-modal-card svg{
  display:block;width:100%;height:auto;fill:revert;stroke:none;stroke-width:initial;overflow:visible;
}
.assistant .visual-card strong,.visual-card strong,.pinned-visual-dock strong,.visual-modal-card strong{
  color:var(--vc-ink);font-weight:700;
}
.assistant .visual-card code,.visual-card code,.visual-modal-card code{
  font-family:var(--vc-font-mono);
  font-size:11px;
  padding:1px 5px;
  border-radius:5px;
  background:var(--vc-blue-soft);
  color:var(--vc-blue-ink);
}
.vc-top{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}
.vc-head-text{min-width:0;flex:1}
.vc-kicker{
  font-family:var(--vc-font-mono);
  font-size:10px;letter-spacing:.08em;text-transform:uppercase;
  color:var(--vc-ink-3);font-weight:600;margin-bottom:2px;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
}
.assistant .visual-card h3.vc-title,.visual-card h3.vc-title,.visual-modal-card h3.vc-title{
  margin:0;font-size:16.5px;font-weight:750;letter-spacing:-.015em;
  color:var(--vc-ink);line-height:1.32;
}
.vc-actions{display:flex;align-items:center;gap:5px;flex-shrink:0}
.visual-card button.vc-icon-btn,.visual-modal-card button.vc-icon-btn{
  border:1px solid var(--vc-pill-border);
  background:var(--vc-pill-bg);
  color:var(--vc-pill-ink);
  height:26px;min-width:28px;padding:0 9px;
  border-radius:99px;font-size:11px;font-weight:600;gap:3px;
  transition:border-color .15s,background-color .15s,color .15s;
}
.visual-card button.vc-icon-btn:hover,.visual-modal-card button.vc-icon-btn:hover{border-color:var(--vc-blue);color:var(--vc-blue);background:var(--vc-blue-soft)}
.visual-card button.vc-icon-btn[aria-pressed="true"],.visual-modal-card button.vc-icon-btn[aria-pressed="true"]{
  border-color:var(--vc-blue);background:var(--vc-blue-soft);color:var(--vc-blue-ink);
}
.vc-controls-row{display:flex;flex-wrap:wrap;align-items:center;gap:7px 9px}
.vc-pill-group{display:inline-flex;flex-wrap:wrap;align-items:center;gap:6px}
.visual-card button.vc-pill,.pinned-visual-dock button.vc-pill,.visual-modal-card button.vc-pill{
  min-width:34px;height:28px;padding:0 11px;border-radius:99px;
  border:1px solid var(--vc-pill-border);background:var(--vc-pill-bg);color:var(--vc-pill-ink);
  font-size:11.5px;font-weight:600;transition:all .15s;
}
.visual-card button.vc-pill:hover,.pinned-visual-dock button.vc-pill:hover,.visual-modal-card button.vc-pill:hover{background:var(--vc-pill-hover);color:var(--vc-ink)}
.visual-card button.vc-pill[aria-pressed="true"],.pinned-visual-dock button.vc-pill[aria-pressed="true"],.visual-modal-card button.vc-pill[aria-pressed="true"]{
  background:var(--vc-pill-active-bg);border-color:var(--vc-pill-active-bg);color:var(--vc-pill-active-ink);
  box-shadow:0 2px 7px rgba(10,132,255,.26);
}
.vc-caption{font-size:12px;color:var(--vc-ink-2);font-weight:500}
.vc-inspector{
  display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-radius:9px;
  background:var(--vc-card-subtle);border:1px solid var(--vc-card-divider);
  font-size:11.5px;color:var(--vc-ink-2);line-height:1.48;
}
.vc-inspector-dot{width:7px;height:7px;border-radius:50%;background:var(--vc-blue);flex-shrink:0;margin-top:5px}
.vc-inspector.is-orange .vc-inspector-dot{background:var(--vc-orange)}
.vc-inspector-body{min-width:0;flex:1}

/* Streaming skeleton */
.vc-skeleton{gap:10px}
.vc-skel-stage{
  background:var(--vc-card-subtle);border:1px dashed var(--vc-card-border);
  border-radius:10px;padding:12px;display:flex;flex-direction:column;align-items:center;gap:8px;
}
.vc-skel-svg{width:100%;max-width:210px;animation:vc-pulse 1.5s ease-in-out infinite}
.vc-skel-note{font-size:11.5px;color:var(--vc-ink-3);font-weight:500}
@keyframes vc-pulse{0%,100%{opacity:.45}50%{opacity:.92}}

/* Archetype 1: Relay */
.relay-stepper{
  display:none;align-items:center;justify-content:space-between;gap:8px;
  padding:6px 8px;border-radius:9px;background:var(--vc-card-subtle);border:1px solid var(--vc-card-divider);
}
.relay-stepper.is-visible{display:flex}
.relay-stepper-label{font-size:11px;color:var(--vc-ink-2);font-weight:600}
.relay-stepper-dots{display:flex;flex-wrap:wrap;gap:5px}
.visual-card button.relay-step-btn{
  border:1px solid var(--vc-pill-border);background:var(--vc-pill-bg);color:var(--vc-pill-ink);
  font-size:11px;font-weight:600;padding:3px 9px;height:24px;border-radius:99px;
}
.visual-card button.relay-step-btn[aria-pressed="true"]{
  background:var(--vc-pill-active-bg);border-color:var(--vc-pill-active-bg);color:var(--vc-pill-active-ink);
}
.relay-canvas{display:flex;flex-direction:column;gap:4px;padding:4px 0 2px}
.relay-stage{
  display:flex;flex-direction:column;align-items:center;text-align:center;
  padding:9px 8px;border-radius:11px;border:1px solid transparent;cursor:pointer;
  transition:background-color .16s,border-color .16s;position:relative;
}
.relay-stage:hover{background:var(--vc-card-subtle)}
.relay-stage.is-active{background:var(--vc-card-subtle);border-color:var(--vc-blue-soft-border)}
.relay-stage-num{
  position:absolute;top:8px;left:9px;font-family:var(--vc-font-mono);
  font-size:10px;font-weight:700;color:var(--vc-ink-3);
}
.relay-head{font-size:13.5px;font-weight:700;color:var(--vc-ink);line-height:1.35;text-wrap:balance}
.relay-sub{font-size:11.5px;color:var(--vc-ink-2);margin-top:2px}
.relay-svg-box{width:100%;max-width:236px;margin:4px auto 2px;display:flex;align-items:center;justify-content:center}
.relay-foot{font-size:12.5px;font-weight:650;color:var(--vc-ink);margin-top:2px;text-wrap:balance}
.relay-note{font-size:11px;color:var(--vc-ink-2);margin-top:2px;line-height:1.45;white-space:pre-line;text-wrap:balance}
.relay-conn{display:flex;align-items:center;justify-content:center;gap:7px;padding:1px 0}
.relay-conn .arrow-v{display:block;width:20px;height:26px}
.relay-conn .arrow-h{display:none;width:44px;height:20px}
.relay-conn-pill{
  font-family:var(--vc-font-mono);font-size:10px;padding:2px 8px;border-radius:99px;
  background:var(--vc-blue-soft);color:var(--vc-blue-ink);font-weight:600;
}
.relay-conn.is-orange .relay-conn-pill{background:var(--vc-orange-soft);color:var(--vc-orange-ink)}
.relay-canvas[data-mode="step"] .relay-stage{display:none}
.relay-canvas[data-mode="step"] .relay-stage.is-step-shown{display:flex}
.relay-canvas[data-mode="step"] .relay-conn{display:none}
.visual-card.is-landscape .relay-canvas[data-mode="flow"]{
  flex-direction:row;align-items:stretch;gap:4px;padding:8px 2px 4px;
}
.visual-card.is-landscape .relay-canvas[data-mode="flow"] .relay-stage{flex:1 1 0;min-width:0;padding:8px 5px}
.visual-card.is-landscape .relay-canvas[data-mode="flow"] .relay-stage-num{display:none}
.visual-card.is-landscape .relay-canvas[data-mode="flow"] .relay-conn{
  flex:0 0 auto;flex-direction:column;justify-content:center;gap:4px;margin-top:-6px;
}
.visual-card.is-landscape .relay-canvas[data-mode="flow"] .relay-conn .arrow-v{display:none}
.visual-card.is-landscape .relay-canvas[data-mode="flow"] .relay-conn .arrow-h{display:block;width:44px}
.visual-card.is-landscape .relay-canvas[data-mode="flow"] .relay-conn-pill{font-size:9.5px;padding:1px 6px}
@container chat-stream (min-width:540px){
  .relay-canvas[data-mode="flow"]{flex-direction:row;align-items:stretch;gap:2px;padding:8px 2px 4px}
  .relay-canvas[data-mode="flow"] .relay-stage{flex:1 1 0;min-width:0;padding:8px 4px}
  .relay-canvas[data-mode="flow"] .relay-stage-num{display:none}
  .relay-canvas[data-mode="flow"] .relay-foot{font-size:12px}
  .relay-canvas[data-mode="flow"] .relay-note{font-size:10.5px}
  .relay-canvas[data-mode="flow"] .relay-conn{flex:0 0 auto;flex-direction:column;justify-content:center;gap:4px;margin-top:-6px}
  .relay-canvas[data-mode="flow"] .relay-conn .arrow-v{display:none}
  .relay-canvas[data-mode="flow"] .relay-conn .arrow-h{display:block;width:38px}
  .relay-canvas[data-mode="flow"] .relay-conn-pill{font-size:9.5px;padding:1px 6px}
}

/* Archetype 2: Probe */
.probe-slider-row{display:flex;align-items:center;gap:9px}
.probe-slider-label{font-size:11.5px;color:var(--vc-ink-2);white-space:nowrap}
.probe-slider-row input[type="range"]{flex:1;accent-color:var(--vc-blue);cursor:pointer;min-width:0}
.probe-slider-val{font-family:var(--vc-font-mono);font-size:12px;font-weight:700;color:var(--vc-ink);min-width:46px;text-align:right}
.probe-svg-wrap{background:var(--vc-card-subtle);border:1px solid var(--vc-card-divider);border-radius:10px;padding:10px 8px 6px}
.probe-meter{display:flex;flex-direction:column;gap:5px}
.probe-meter-head{display:flex;justify-content:space-between;align-items:baseline;gap:8px;font-size:11.5px;color:var(--vc-ink-2)}
.probe-meter-head strong{font-family:var(--vc-font-mono);font-size:12px;color:var(--vc-ink)}
.probe-meter-track{position:relative;height:9px;margin-bottom:18px;border-radius:99px;background:var(--vc-bar-track);overflow:visible}
.probe-meter-fill{height:100%;border-radius:99px;background:var(--vc-blue);transition:width .18s ease,background-color .18s ease}
.probe-meter-fill.is-orange{background:var(--vc-orange)}
.probe-meter-mark{position:absolute;top:-4px;bottom:-4px;width:2px;background:var(--vc-ink);border-radius:2px}
.probe-meter-mark-label{
  position:absolute;top:calc(100% + 4px);left:50%;transform:translateX(-50%);
  font-size:10px;font-weight:650;color:var(--vc-ink-2);white-space:nowrap;
}
.probe-banner{
  display:flex;align-items:center;justify-content:space-between;gap:8px;
  padding:7px 10px;border-radius:9px;background:var(--vc-blue-soft);border:1px solid var(--vc-blue-soft-border);
  color:var(--vc-blue-ink);font-size:12px;font-weight:600;
}
.probe-banner.is-orange{background:var(--vc-orange-soft);border-color:var(--vc-orange-soft-border);color:var(--vc-orange-ink)}
.probe-banner-delta{font-family:var(--vc-font-mono);font-size:11px;white-space:nowrap}

/* Archetype 3: Spine */
.spine-list{display:flex;flex-direction:column;gap:0;position:relative}
.spine-item{position:relative;padding-left:22px;padding-bottom:9px}
.spine-item:last-child{padding-bottom:0}
.spine-item::before{content:"";position:absolute;left:7px;top:15px;bottom:0;width:1.5px;background:var(--vc-card-border)}
.spine-item:last-child::before{display:none}
.spine-dot{
  position:absolute;left:2px;top:10px;width:11px;height:11px;border-radius:50%;
  background:var(--vc-card-bg);border:2px solid var(--vc-blue);z-index:1;transition:all .15s;
}
.spine-item.is-orange .spine-dot{border-color:var(--vc-orange)}
.spine-item.is-bypassed .spine-dot{border-color:var(--vc-ink-3);opacity:.55}
.spine-item.is-open .spine-dot{background:var(--vc-blue)}
.spine-item.is-open.is-orange .spine-dot{background:var(--vc-orange)}
.spine-trigger{
  width:100%!important;justify-content:flex-start!important;text-align:left;
  border:1px solid var(--vc-card-border);background:var(--vc-card-subtle);color:var(--vc-ink);
  border-radius:10px!important;padding:7px 10px!important;gap:7px;transition:border-color .15s,opacity .15s;
}
.spine-trigger:hover{border-color:var(--vc-blue-soft-border)}
.spine-item.is-bypassed .spine-trigger{opacity:.54;border-style:dashed}
.spine-name{font-size:12.5px;font-weight:650;flex:1;min-width:0}
.spine-badge{
  font-family:var(--vc-font-mono);font-size:10px;padding:2px 7px;border-radius:99px;
  background:var(--vc-blue-soft);color:var(--vc-blue-ink);font-weight:600;white-space:nowrap;
}
.spine-item.is-orange .spine-badge{background:var(--vc-orange-soft);color:var(--vc-orange-ink)}
.spine-item.is-bypassed .spine-badge{background:var(--vc-bar-track);color:var(--vc-ink-3)}
.spine-chev{font-size:12px;color:var(--vc-ink-3);transition:transform .15s}
.spine-item.is-open .spine-chev{transform:rotate(90deg)}
.spine-body{
  display:none;margin-top:6px;padding:9px 10px;border-radius:9px;
  background:var(--vc-card-bg);border:1px solid var(--vc-card-divider);
  font-size:11.5px;color:var(--vc-ink-2);line-height:1.5;
}
.spine-item.is-open .spine-body{display:block}
.spine-flow-svg{margin-bottom:6px}

/* Archetype 4: Lens */
.lens-svg-box{width:100%;max-width:280px;margin:0 auto}
.lens-bars{display:flex;flex-direction:column;gap:8px}
.lens-bar-row{display:flex;flex-direction:column;gap:3px}
.lens-bar-labels{display:flex;justify-content:space-between;gap:8px;font-size:11.5px;color:var(--vc-ink-2)}
.lens-bar-labels strong{font-family:var(--vc-font-mono);color:var(--vc-ink)}
.lens-bar-track{height:8px;border-radius:99px;background:var(--vc-bar-track);overflow:hidden}
.lens-bar-fill{height:100%;border-radius:99px;background:var(--vc-blue);transition:width .22s ease}
.lens-bar-fill.is-orange{background:var(--vc-orange)}
.lens-bar-fill.is-mint{background:var(--vc-mint)}
.lens-bar-fill.is-rose{background:var(--vc-rose)}

/* Archetype 5: Memory */
.mem-stack{display:flex;flex-direction:column;gap:8px}
.mem-row{display:flex;flex-direction:column;gap:4px}
.mem-row-head{display:flex;justify-content:space-between;gap:8px;font-size:11.5px;font-weight:650;color:var(--vc-ink)}
.mem-row-meta{font-family:var(--vc-font-mono);font-size:10.5px;font-weight:500;color:var(--vc-ink-3)}
.mem-grid{display:grid;gap:4px}
.mem-cell{
  flex-direction:column!important;width:100%!important;border-radius:7px!important;
  border:1px solid var(--vc-card-border);padding:6px 5px!important;text-align:center;
  background:var(--vc-card-subtle);color:var(--vc-ink);
  transition:transform .12s,border-color .15s,box-shadow .15s;
}
.mem-cell:hover{transform:translateY(-1px);border-color:var(--vc-blue)}
.mem-cell[aria-pressed="true"]{border-color:var(--vc-blue);box-shadow:0 0 0 2px var(--vc-blue-soft)}
.mem-cell strong{display:block;font-family:var(--vc-font-mono);font-size:11px;color:var(--vc-ink);line-height:1.25}
.mem-cell small{display:block;font-size:10px;color:var(--vc-ink-2);line-height:1.25;margin-top:1px}
.mem-cell.tone-blue{background:var(--vc-blue-soft)}
.mem-cell.tone-mint{background:var(--vc-mint-soft)}
.mem-cell.tone-orange{background:var(--vc-orange-soft)}
.mem-cell.tone-rose{background:var(--vc-rose-soft)}

/* Linked prose chips */
.term-chip{
  display:inline-flex;align-items:center;gap:3px;
  width:auto!important;height:auto!important;
  padding:0 6px!important;margin:0 1px;border-radius:6px!important;
  background:var(--vc-chip-bg);color:var(--vc-chip-ink);
  border:1px solid var(--vc-chip-border);
  font-size:12px;font-weight:600;line-height:1.5;vertical-align:baseline;
  cursor:pointer;transition:transform .12s,filter .12s;
}
.term-chip:hover{transform:translateY(-1px);filter:brightness(1.12)}
.term-chip.is-orange{
  background:var(--vc-chip-orange-bg);color:var(--vc-chip-orange-ink);border-color:var(--vc-chip-orange-border);
}

/* Pinned dock inside chat frame */
.pinned-visual-dock{
  flex:0 0 auto;background:var(--vc-card-bg);color:var(--vc-ink);
  border:1px solid var(--vc-card-border);border-radius:11px;
  padding:8px 10px;margin:2px 0 6px;display:flex;flex-direction:column;gap:6px;
  box-shadow:0 6px 18px rgba(0,0,0,.32);z-index:2;
}
.pinned-visual-dock[hidden]{display:none}
.pinned-visual-head{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--vc-ink-2)}
.pinned-visual-title{
  color:var(--vc-ink);font-weight:650;min-width:0;flex:1;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
}
.pinned-visual-btn{
  border:1px solid var(--vc-pill-border);background:var(--vc-pill-bg);color:var(--vc-pill-ink);
  font-size:10.5px;font-weight:600;padding:2px 7px!important;height:22px!important;
}
.pinned-visual-btn:hover{border-color:var(--vc-blue);color:var(--vc-blue)}
.pinned-visual-controls{display:flex;flex-wrap:wrap;align-items:center;gap:5px}

/* In-frame landscape modal fallback */
.visual-modal{
  position:fixed;inset:0;z-index:20;background:rgba(8,10,14,.74);
  display:flex;align-items:center;justify-content:center;padding:12px;backdrop-filter:blur(3px);
}
.visual-modal[hidden]{display:none}
.visual-modal-shell{
  width:min(980px,100%);max-height:92vh;overflow:auto;
  display:flex;flex-direction:column;gap:0;
}
.visual-modal-shell .visual-card{margin:0;box-shadow:0 24px 60px rgba(0,0,0,.45)}
`;

export function renderTemporaryChatVisual(
  doc: Document,
  raw: string,
  options?: TemporaryChatVisualOptions,
): TemporaryChatVisualElement | null {
  const opts = options || {};
  const SVG_NS = 'http://www.w3.org/2000/svg';
  let currentTheme: TemporaryChatVisualTheme = opts.theme === 'dark' ? 'dark' : 'paper';
  let pinned = !!opts.isPinned;
  const uiState: TemporaryChatVisualUiState = opts.uiState ? Object.assign({}, opts.uiState) : {};
  const isLandscape = !!opts.landscape;

  const h = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const sEl = (tag: string, attrs?: Record<string, string | number>, text?: string): SVGElement => {
    const node = doc.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const key in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, key)) {
          node.setAttribute(key, String(attrs[key]));
        }
      }
    }
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const asText = (value: unknown, fallback = ''): string => {
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return fallback;
  };

  const asNum = (value: unknown, fallback: number, min?: number, max?: number): number => {
    let n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : fallback;
    if (!Number.isFinite(n)) n = fallback;
    if (min !== undefined && n < min) n = min;
    if (max !== undefined && n > max) n = max;
    return n;
  };

  const appendRichText = (parent: Node, text: string): void => {
    const parts = text.split(/`([^`\n]+)`/g);
    for (let i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      if (i % 2 === 1) {
        const code = h('code', '', parts[i]);
        parent.appendChild(code);
      } else {
        parent.appendChild(doc.createTextNode(parts[i]));
      }
    }
  };

  const palette = () => {
    if (currentTheme === 'dark') {
      return {
        ink: '#e5edf7',
        inkSoft: '#9aa8bc',
        gridWhite: '#1e2430',
        outline: '#6f7e94',
        outlineStrong: '#e6eef8',
        blueA: '#24456e',
        blueB: '#1c3352',
        blueSide: '#172c47',
        mintTop: '#1c4237',
        mintSide: '#143128',
        roseTop: '#4a2438',
        roseSide: '#361929',
        sandTop: '#463720',
        sandSide: '#342817',
        quadBlue: '#254874',
        quadBlueSide: '#1a3556',
        quadOrange: '#7a4720',
        quadOrangeSide: '#5b3315',
        barBlue: '#5aa7ff',
        barGreen: '#46cc88',
        arrowMuted: '#8ca0ba',
        arrowStrong: '#ffd5a8',
        tileBase: '#232934',
        tileSide: '#181c24',
        dotFill: '#11161f',
        dotStroke: '#f1f5f9',
        vrs1x1: '#254874',
        vrs2x2: '#7a4720',
        vrsMint: '#1c4237',
        vrsRose: '#4a2438',
        vrsNeutral: '#2a313e',
        nativeBg: '#1b2029',
        nativeStroke: '#4c576b',
        innerBlue: '#1a3656',
        innerBlueStroke: '#3b9eff',
        innerOrange: '#4a2c15',
        innerOrangeStroke: '#f59542',
        blue: '#3b9eff',
        orange: '#f59542',
        mint: '#34d399',
        rose: '#f472b6',
      };
    }
    return {
      ink: '#1e293b',
      inkSoft: '#475569',
      gridWhite: '#ffffff',
      outline: '#4b5563',
      outlineStrong: '#111827',
      blueA: '#c6ddfa',
      blueB: '#e6f0fd',
      blueSide: '#a9c7ec',
      mintTop: '#cdebd5',
      mintSide: '#abd7b7',
      roseTop: '#f6d2dc',
      roseSide: '#e5b2c1',
      sandTop: '#f9e6c6',
      sandSide: '#e7cb9d',
      quadBlue: '#c6ddfa',
      quadBlueSide: '#9ec0ea',
      quadOrange: '#f9c79b',
      quadOrangeSide: '#e5a36b',
      barBlue: '#4f93f7',
      barGreen: '#56b870',
      arrowMuted: '#6b7b92',
      arrowStrong: '#111827',
      tileBase: '#eef1f6',
      tileSide: '#d7dde7',
      dotFill: '#ffffff',
      dotStroke: '#111827',
      vrs1x1: '#c6ddfa',
      vrs2x2: '#f9c79b',
      vrsMint: '#cdebd5',
      vrsRose: '#f6d2dc',
      vrsNeutral: '#e2e8f0',
      nativeBg: '#f1f5f9',
      nativeStroke: '#94a3b8',
      innerBlue: '#dbeafe',
      innerBlueStroke: '#0a84ff',
      innerOrange: '#ffedd5',
      innerOrangeStroke: '#ea7e24',
      blue: '#0a84ff',
      orange: '#ea7e24',
      mint: '#10a37f',
      rose: '#e05288',
    };
  };

  // 2.5D Oblique-Isometric projection matching reference editorial angle
  const UX = 1.0;
  const UY = 0.27;
  const VX = -0.52;
  const VY = 0.62;
  const iso = (u: number, v: number, ox: number, oy: number, s: number): [number, number] => [
    ox + (u * UX + v * VX) * s,
    oy + (u * UY + v * VY) * s,
  ];
  const pts = (list: [number, number][]): string =>
    list.map((pair) => `${pair[0].toFixed(1)},${pair[1].toFixed(1)}`).join(' ');

  const appendSlab = (
    svg: SVGElement,
    cols: number,
    rows: number,
    ox: number,
    oy: number,
    s: number,
    thick: number,
    fillSide: string,
    stroke: string,
  ): void => {
    const bl = iso(0, rows, ox, oy, s);
    const br = iso(cols, rows, ox, oy, s);
    const tr = iso(cols, 0, ox, oy, s);
    const bl2: [number, number] = [bl[0], bl[1] + thick];
    const br2: [number, number] = [br[0], br[1] + thick];
    const tr2: [number, number] = [tr[0], tr[1] + thick];
    svg.appendChild(sEl('polygon', { points: pts([bl, br, br2, bl2]), fill: fillSide, stroke, 'stroke-width': 0.9, 'stroke-linejoin': 'round' }));
    svg.appendChild(sEl('polygon', { points: pts([br, tr, tr2, br2]), fill: fillSide, stroke, 'stroke-width': 0.9, 'stroke-linejoin': 'round' }));
  };

  const buildSkeleton = (): TemporaryChatVisualElement => {
    const card = h('div', 'visual-card vc-skeleton') as TemporaryChatVisualElement;
    card.setAttribute('data-visual-theme', currentTheme);
    card.setAttribute('data-visual-skeleton', 'true');
    const titleMatch = raw.match(/"title"\s*:\s*"([^"\\]{1,80})/);
    const kickerMatch = raw.match(/"kicker"\s*:\s*"([^"\\]{1,60})/);
    const top = h('div', 'vc-top');
    const head = h('div', 'vc-head-text');
    head.appendChild(h('div', 'vc-kicker', kickerMatch ? kickerMatch[1] : 'INTERACTIVE VISUAL'));
    head.appendChild(h('h3', 'vc-title', titleMatch ? titleMatch[1] : '正在绘制交互图解…'));
    top.appendChild(head);
    card.appendChild(top);

    const stage = h('div', 'vc-skel-stage');
    const wrap = h('div', 'vc-skel-svg');
    const p = palette();
    const svg = sEl('svg', { viewBox: '0 0 220 116', 'aria-hidden': 'true' });
    const s = 24;
    const ox = 86;
    const oy = 18;
    appendSlab(svg, 4, 4, ox, oy + 18, s, 4, p.mintSide, p.outline);
    svg.appendChild(sEl('polygon', {
      points: pts([iso(0, 0, ox, oy + 18, s), iso(4, 0, ox, oy + 18, s), iso(4, 4, ox, oy + 18, s), iso(0, 4, ox, oy + 18, s)]),
      fill: p.mintTop, stroke: p.outline, 'stroke-width': 1,
    }));
    appendSlab(svg, 4, 4, ox, oy, s, 4, p.blueSide, p.outline);
    svg.appendChild(sEl('polygon', {
      points: pts([iso(0, 0, ox, oy, s), iso(4, 0, ox, oy, s), iso(4, 4, ox, oy, s), iso(0, 4, ox, oy, s)]),
      fill: p.blueB, stroke: p.outline, 'stroke-width': 1.1, 'stroke-dasharray': '4 3',
    }));
    wrap.appendChild(svg);
    stage.appendChild(wrap);
    stage.appendChild(h('div', 'vc-skel-note', '结构化图解生成中，闭合后自动激活交互…'));
    card.appendChild(stage);
    return card;
  };

  if (opts.closed === false && opts.streaming) {
    return buildSkeleton();
  }

  const parseJson = (text: string): Record<string, unknown> | null => {
    const trimmed = text.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      // Tolerate common LLM JSON slips: // comments outside strings & trailing commas
      try {
        let cleaned = '';
        let inStr = false;
        let esc = false;
        for (let i = 0; i < trimmed.length; i++) {
          const ch = trimmed[i];
          if (inStr) {
            cleaned += ch;
            if (esc) esc = false;
            else if (ch === '\\') esc = true;
            else if (ch === '"') inStr = false;
            continue;
          }
          if (ch === '"') {
            inStr = true;
            cleaned += ch;
            continue;
          }
          if (ch === '/' && trimmed[i + 1] === '/') {
            while (i < trimmed.length && trimmed[i] !== '\n') i++;
            cleaned += '\n';
            continue;
          }
          cleaned += ch;
        }
        cleaned = cleaned.replace(/,\s*([}\]])/g, '$1');
        const parsed = JSON.parse(cleaned);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
      } catch {
        return null;
      }
    }
  };

  const spec = parseJson(raw);
  if (!spec) {
    if (opts.closed === false) return buildSkeleton();
    return null;
  }

  const rawType = asText(spec.type).toLowerCase();
  const typeAlias: Record<string, string> = {
    relay: 'relay',
    flow: 'relay',
    probe: 'probe',
    slider: 'probe',
    threshold: 'probe',
    spine: 'spine',
    pipeline: 'spine',
    lens: 'lens',
    compare: 'lens',
    matrix: 'lens',
    memory: 'memory',
    layout: 'memory',
    channels: 'memory',
  };
  const visualType = typeAlias[rawType];
  if (!visualType) return null;

  const title = asText(spec.title, '交互式图解');
  const kicker = asText(spec.kicker, `UGS VISUAL / ${visualType.toUpperCase()}`);
  const cardId = asText(spec.id);

  const emitState = () => {
    if (opts.onStateChange) opts.onStateChange(Object.assign({}, uiState));
  };

  const card = h('div', `visual-card${isLandscape ? ' is-landscape' : ''}`) as TemporaryChatVisualElement;
  card.setAttribute('data-visual-type', visualType);
  card.setAttribute('data-visual-theme', currentTheme);
  if (cardId) card.setAttribute('data-visual-id', cardId);

  const top = h('div', 'vc-top');
  const headText = h('div', 'vc-head-text');
  headText.appendChild(h('div', 'vc-kicker', kicker));
  headText.appendChild(h('h3', 'vc-title', title));
  top.appendChild(headText);
  const actions = h('div', 'vc-actions');
  top.appendChild(actions);
  card.appendChild(top);

  const safeScrollIntoView = (el: HTMLElement) => {
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  let modeBtn: HTMLButtonElement | null = null;
  let themeBtn: HTMLButtonElement | null = null;
  let pinBtn: HTMLButtonElement | null = null;
  let rerender = () => {};
  let getPinInfo = (): TemporaryChatVisualPinInfo => ({
    cardKey: opts.cardKey || cardId || title,
    title,
    caption: kicker,
    onJump: () => {
      safeScrollIntoView(card);
      card.classList.add('is-highlighted');
      setTimeout(() => card.classList.remove('is-highlighted'), 1100);
    },
  });

  const syncThemeButton = () => {
    if (!themeBtn) return;
    themeBtn.textContent = currentTheme === 'paper' ? '暗色' : '纸面';
    themeBtn.title = currentTheme === 'paper' ? '切换图卡为全暗色校准' : '切换图卡为编辑纸面风';
  };

  const addCommonActions = (includeStep: boolean): HTMLButtonElement | null => {
    let stepButton: HTMLButtonElement | null = null;
    if (includeStep && !isLandscape) {
      stepButton = h('button', 'vc-icon-btn', uiState.relayMode === 'step' ? '流式' : '单步');
      stepButton.type = 'button';
      stepButton.setAttribute('aria-pressed', String(uiState.relayMode === 'step'));
      stepButton.title = '切换竖排流式或单步聚焦';
      modeBtn = stepButton;
      actions.appendChild(stepButton);
    }
    if (opts.onToggleTheme) {
      themeBtn = h('button', 'vc-icon-btn');
      themeBtn.type = 'button';
      syncThemeButton();
      themeBtn.onclick = () => opts.onToggleTheme && opts.onToggleTheme();
      actions.appendChild(themeBtn);
    }
    if (opts.onPinChange && !isLandscape) {
      pinBtn = h('button', 'vc-icon-btn', '📌');
      pinBtn.type = 'button';
      pinBtn.setAttribute('aria-label', '置顶图卡');
      pinBtn.title = '置顶图卡，边滚文字边对照';
      pinBtn.setAttribute('aria-pressed', String(pinned));
      pinBtn.onclick = () => {
        pinned = !pinned;
        if (pinBtn) pinBtn.setAttribute('aria-pressed', String(pinned));
        if (opts.onPinChange) opts.onPinChange(pinned, pinned ? getPinInfo() : undefined);
      };
      actions.appendChild(pinBtn);
    }
    if (opts.onExpand && !isLandscape) {
      const expandBtn = h('button', 'vc-icon-btn', '⤢');
      expandBtn.type = 'button';
      expandBtn.setAttribute('aria-label', '横向展开图卡');
      expandBtn.title = '在宽屏视图中横向展开';
      expandBtn.onclick = () => opts.onExpand && opts.onExpand(raw, Object.assign({}, uiState));
      actions.appendChild(expandBtn);
    }
    return stepButton;
  };

  const notifyPinIfActive = () => {
    if (pinned && opts.onPinChange) opts.onPinChange(true, getPinInfo());
  };

  // =========================================================================
  // ARCHETYPE 1: RELAY (2.5D Isometric Multi-Stage Flow)
  // =========================================================================
  if (visualType === 'relay') {
    const rawStates = Array.isArray(spec.states) && spec.states.length
      ? spec.states.slice(0, 8)
      : Array.isArray(spec.stages) && spec.stages.length
        ? [{ id: 'default', label: '', caption: asText(spec.caption), connectors: spec.connectors, stages: spec.stages }]
        : [];
    if (!rawStates.length) return null;

    type RelayStage = {
      head: string;
      sub: string;
      foot: string;
      note: string;
      inspect: string;
      visual: Record<string, unknown>;
    };
    type RelayConn = { label: string; tone: 'blue' | 'orange' };
    type RelayState = { id: string; label: string; caption: string; connectors: RelayConn[]; stages: RelayStage[] };

    const states: RelayState[] = rawStates.map((st: unknown, sIdx: number) => {
      const obj = (st && typeof st === 'object' ? st : {}) as Record<string, unknown>;
      const rawStages = Array.isArray(obj.stages) ? obj.stages.slice(0, 5) : [];
      const stages: RelayStage[] = rawStages.map((item: unknown, idx: number) => {
        const it = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        const head = asText(it.head || it.title || it.label, `阶段 0${idx + 1}`);
        const sub = asText(it.sub || it.subtitle);
        const foot = asText(it.foot || it.summary);
        const note = asText(it.note || it.detail);
        const inspect = asText(it.inspect || it.explain || note || foot || `${head}${sub ? ' · ' + sub : ''}`);
        const visual = (it.visual && typeof it.visual === 'object' && !Array.isArray(it.visual))
          ? (it.visual as Record<string, unknown>)
          : { kind: 'boxes', items: [{ label: head, sub, tone: idx % 2 === 1 ? 'orange' : 'blue' }] };
        return { head, sub, foot, note, inspect, visual };
      });
      const rawConns = Array.isArray(obj.connectors) ? obj.connectors : [];
      const connectors: RelayConn[] = rawConns.map((c: unknown, idx: number) => {
        if (typeof c === 'string') return { label: c.trim(), tone: idx % 2 === 1 ? 'orange' : 'blue' };
        const co = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
        return { label: asText(co.label), tone: asText(co.tone) === 'orange' ? 'orange' : idx % 2 === 1 ? 'orange' : 'blue' };
      });
      const id = asText(obj.id || obj.label, `S${sIdx}`);
      return {
        id,
        label: asText(obj.label, id),
        caption: asText(obj.caption),
        connectors,
        stages,
      };
    }).filter((st) => st.stages.length > 0);
    if (!states.length) return null;

    const defaultStateId = asText(spec.defaultState);
    let currentStateId = uiState.stateId && states.some((st) => st.id === uiState.stateId)
      ? uiState.stateId
      : defaultStateId && states.some((st) => st.id === defaultStateId)
        ? defaultStateId
        : states[0].id;
    let activeStage = typeof uiState.activeStage === 'number' ? Math.max(0, uiState.activeStage) : 0;
    let relayMode: 'flow' | 'step' = !isLandscape && uiState.relayMode === 'step' ? 'step' : 'flow';

    const relayModeBtn = addCommonActions(true);

    const controlsRow = h('div', 'vc-controls-row');
    const pillGroup = h('div', 'vc-pill-group');
    pillGroup.setAttribute('role', 'group');
    pillGroup.setAttribute('aria-label', '状态档位');
    const captionEl = h('span', 'vc-caption');
    if (states.length > 1) controlsRow.appendChild(pillGroup);
    controlsRow.appendChild(captionEl);
    card.appendChild(controlsRow);

    const stepperBar = h('div', 'relay-stepper');
    stepperBar.appendChild(h('span', 'relay-stepper-label', '分步聚焦'));
    const stepperDots = h('div', 'relay-stepper-dots');
    stepperBar.appendChild(stepperDots);
    card.appendChild(stepperBar);

    const canvas = h('div', 'relay-canvas');
    card.appendChild(canvas);

    const inspector = h('div', 'vc-inspector');
    inspector.appendChild(h('span', 'vc-inspector-dot'));
    const inspectorBody = h('span', 'vc-inspector-body');
    inspector.appendChild(inspectorBody);
    card.appendChild(inspector);

    const renderStageSvg = (vis: Record<string, unknown>): SVGElement => {
      const p = palette();
      const kind = asText(vis.kind, 'boxes').toLowerCase();

      if (kind === 'stack') {
        const layers = Math.round(asNum(vis.layers, 3, 1, 4));
        const gridArr = Array.isArray(vis.grid) ? vis.grid : [4, 4];
        const cols = Math.round(asNum(gridArr[0], 4, 2, 8));
        const rows = Math.round(asNum(gridArr[1], cols, 2, 8));
        const group = Math.round(asNum(vis.group, cols === 4 && rows === 4 ? 2 : 0, 0, 4));
        const maxDim = Math.max(cols, rows);
        const s = 122 / maxDim;
        const ox = 86;
        const oy = layers >= 4 ? 12 : 18;
        const gap = layers >= 4 ? 10 : 12;
        const svg = sEl('svg', { viewBox: '0 0 230 156', 'aria-hidden': 'true' });

        const lowerColors: [string, string][] = [
          [p.mintTop, p.mintSide],
          [p.roseTop, p.roseSide],
          [p.sandTop, p.sandSide],
        ];
        for (let l = layers - 1; l >= 1; l--) {
          const ly = oy + gap * l;
          const pair = lowerColors[(l - 1) % lowerColors.length];
          appendSlab(svg, cols, rows, ox, ly, s, 4, pair[1], p.outline);
          svg.appendChild(sEl('polygon', {
            points: pts([iso(0, 0, ox, ly, s), iso(cols, 0, ox, ly, s), iso(cols, rows, ox, ly, s), iso(0, rows, ox, ly, s)]),
            fill: pair[0], stroke: p.outline, 'stroke-width': 1,
          }));
        }

        const hlMap = new Map<string, string>();
        if (Array.isArray(vis.highlights)) {
          for (const hl of vis.highlights.slice(0, 32)) {
            if (!hl || typeof hl !== 'object') continue;
            const ho = hl as Record<string, unknown>;
            const c = Math.round(asNum(ho.col, -1, 0, cols - 1));
            const r = Math.round(asNum(ho.row, -1, 0, rows - 1));
            const tone = asText(ho.tone, 'orange');
            hlMap.set(`${c},${r}`, tone === 'orange' ? p.quadOrange : tone === 'mint' ? p.mintTop : tone === 'rose' ? p.roseTop : p.blueA);
          }
        }

        appendSlab(svg, cols, rows, ox, oy, s, 4.5, p.blueSide, p.outline);
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const hlFill = hlMap.get(`${c},${r}`);
            const parity = group > 0 ? ((Math.floor(r / group) + Math.floor(c / group)) % 2 === 0) : ((r + c) % 2 === 0);
            const fill = hlFill || (parity ? p.blueA : p.blueB);
            svg.appendChild(sEl('polygon', {
              points: pts([iso(c, r, ox, oy, s), iso(c + 1, r, ox, oy, s), iso(c + 1, r + 1, ox, oy, s), iso(c, r + 1, ox, oy, s)]),
              fill, stroke: p.gridWhite, 'stroke-width': 1,
            }));
          }
        }
        if (group > 0) {
          for (let c = group; c < cols; c += group) {
            const a = iso(c, 0, ox, oy, s);
            const b = iso(c, rows, ox, oy, s);
            svg.appendChild(sEl('line', { x1: a[0].toFixed(1), y1: a[1].toFixed(1), x2: b[0].toFixed(1), y2: b[1].toFixed(1), stroke: p.outline, 'stroke-width': 1.05 }));
          }
          for (let r = group; r < rows; r += group) {
            const a = iso(0, r, ox, oy, s);
            const b = iso(cols, r, ox, oy, s);
            svg.appendChild(sEl('line', { x1: a[0].toFixed(1), y1: a[1].toFixed(1), x2: b[0].toFixed(1), y2: b[1].toFixed(1), stroke: p.outline, 'stroke-width': 1.05 }));
          }
        }
        svg.appendChild(sEl('polygon', {
          points: pts([iso(0, 0, ox, oy, s), iso(cols, 0, ox, oy, s), iso(cols, rows, ox, oy, s), iso(0, rows, ox, oy, s)]),
          fill: 'none', stroke: p.outline, 'stroke-width': 1.2, 'stroke-linejoin': 'round',
        }));

        if (Array.isArray(vis.dots)) {
          for (const d of vis.dots.slice(0, 16)) {
            if (!Array.isArray(d) || d.length < 2) continue;
            const u = asNum(d[0], 0.5, 0.2, cols - 0.2);
            const v = asNum(d[1], 0.5, 0.2, rows - 0.2);
            const pos = iso(u, v, ox, oy, s);
            svg.appendChild(sEl('ellipse', {
              cx: pos[0].toFixed(1), cy: pos[1].toFixed(1), rx: 6.2, ry: 4.1,
              transform: `rotate(14 ${pos[0].toFixed(1)} ${pos[1].toFixed(1)})`,
              fill: p.dotFill, stroke: p.dotStroke, 'stroke-width': 1.75,
            }));
          }
        }
        return svg;
      }

      if (kind === 'quads') {
        const cols = Math.round(asNum(vis.cols, 2, 1, 4));
        const rows = Math.round(asNum(vis.rows, 2, 1, 4));
        const s = 108 / Math.max(cols, rows);
        const ox = 92;
        const oy = 32;
        const svg = sEl('svg', { viewBox: '0 0 230 156', 'aria-hidden': 'true' });
        const accentSet = new Set<string>();
        if (Array.isArray(vis.accentCells)) {
          for (const pair of vis.accentCells.slice(0, 16)) {
            if (Array.isArray(pair) && pair.length >= 2) {
              accentSet.add(`${Math.round(asNum(pair[0], -1))},${Math.round(asNum(pair[1], -1))}`);
            }
          }
        }
        const showVectors = vis.vectors !== false;
        const showBars = vis.bars !== false;
        const th = 5;
        for (let c = 0; c < cols; c++) {
          const isOr = accentSet.has(`${c},${rows - 1}`);
          const a = iso(c, rows, ox, oy, s);
          const b = iso(c + 1, rows, ox, oy, s);
          svg.appendChild(sEl('polygon', {
            points: pts([a, b, [b[0], b[1] + th], [a[0], a[1] + th]]),
            fill: isOr ? p.quadOrangeSide : p.quadBlueSide, stroke: p.outline, 'stroke-width': 0.9,
          }));
        }
        for (let r = 0; r < rows; r++) {
          const isOr = accentSet.has(`${cols - 1},${r}`);
          const a = iso(cols, r, ox, oy, s);
          const b = iso(cols, r + 1, ox, oy, s);
          svg.appendChild(sEl('polygon', {
            points: pts([a, b, [b[0], b[1] + th], [a[0], a[1] + th]]),
            fill: isOr ? p.quadOrangeSide : p.quadBlueSide, stroke: p.outline, 'stroke-width': 0.9,
          }));
        }
        const dirs: [number, number][] = [[12, -11], [15, -10], [-3, -14], [8, -14]];
        const labels = Array.isArray(vis.labels) ? vis.labels : [];
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const orange = accentSet.has(`${c},${r}`);
            svg.appendChild(sEl('polygon', {
              points: pts([iso(c, r, ox, oy, s), iso(c + 1, r, ox, oy, s), iso(c + 1, r + 1, ox, oy, s), iso(c, r + 1, ox, oy, s)]),
              fill: orange ? p.quadOrange : p.quadBlue, stroke: p.outline, 'stroke-width': 1.15, 'stroke-linejoin': 'round',
            }));
            const cellIdx = r * cols + c;
            const cellLabel = asText(labels[cellIdx]);
            if (cellLabel) {
              const center = iso(c + 0.5, r + 0.56, ox, oy, s);
              svg.appendChild(sEl('text', {
                x: center[0].toFixed(1), y: center[1].toFixed(1), 'text-anchor': 'middle',
                'font-size': 9.5, 'font-weight': 700, fill: p.ink,
              }, cellLabel.slice(0, 10)));
            } else if (showVectors) {
              const center = iso(c + 0.5, r + 0.52, ox, oy, s);
              const dir = dirs[cellIdx % dirs.length];
              const x1 = center[0] - dir[0] * 0.35;
              const y1 = center[1] - dir[1] * 0.35;
              const x2 = center[0] + dir[0] * 0.65;
              const y2 = center[1] + dir[1] * 0.65;
              const ang = Math.atan2(y2 - y1, x2 - x1);
              const hx1 = x2 - 6 * Math.cos(ang - 0.52);
              const hy1 = y2 - 6 * Math.sin(ang - 0.52);
              const hx2 = x2 - 6 * Math.cos(ang + 0.52);
              const hy2 = y2 - 6 * Math.sin(ang + 0.52);
              const stroke = orange ? p.arrowStrong : p.arrowMuted;
              const sw = orange ? 1.85 : 1.45;
              svg.appendChild(sEl('line', { x1: x1.toFixed(1), y1: y1.toFixed(1), x2: x2.toFixed(1), y2: y2.toFixed(1), stroke, 'stroke-width': sw, 'stroke-linecap': 'round' }));
              svg.appendChild(sEl('path', { d: `M${hx1.toFixed(1)} ${hy1.toFixed(1)} L${x2.toFixed(1)} ${y2.toFixed(1)} L${hx2.toFixed(1)} ${hy2.toFixed(1)}`, fill: 'none', stroke, 'stroke-width': sw, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
            }
            if (showBars && !cellLabel) {
              const b1a = iso(c + 0.14, r + 0.78, ox, oy, s);
              const b1b = iso(c + 0.46, r + 0.78, ox, oy, s);
              const b2a = iso(c + 0.54, r + 0.78, ox, oy, s);
              const b2b = iso(c + 0.86, r + 0.78, ox, oy, s);
              svg.appendChild(sEl('line', { x1: b1a[0].toFixed(1), y1: b1a[1].toFixed(1), x2: b1b[0].toFixed(1), y2: b1b[1].toFixed(1), stroke: p.barBlue, 'stroke-width': 3.2, 'stroke-linecap': 'round' }));
              svg.appendChild(sEl('line', { x1: b2a[0].toFixed(1), y1: b2a[1].toFixed(1), x2: b2b[0].toFixed(1), y2: b2b[1].toFixed(1), stroke: p.barGreen, 'stroke-width': 3.2, 'stroke-linecap': 'round' }));
            }
          }
        }
        return svg;
      }

      if (kind === 'tile') {
        const size = Math.round(asNum(vis.size, 8, 4, 10));
        const s = 124 / size;
        const ox = 86;
        const oy = 24;
        const svg = sEl('svg', { viewBox: '0 0 230 156', 'aria-hidden': 'true' });
        appendSlab(svg, size, size, ox, oy, s, 4.5, p.tileSide, p.outline);
        const defFocus = [Math.floor(size / 2) - 1, Math.floor(size / 2) - 1, 2, 2];
        const fArr = Array.isArray(vis.focus) && vis.focus.length >= 4 ? vis.focus : defFocus;
        const fc = Math.round(asNum(fArr[0], defFocus[0], 0, size - 1));
        const fr = Math.round(asNum(fArr[1], defFocus[1], 0, size - 1));
        const fw = Math.round(asNum(fArr[2], 2, 1, size - fc));
        const fh = Math.round(asNum(fArr[3], 2, 1, size - fr));
        const halo = Array.isArray(vis.halo) && vis.halo.length >= 4
          ? [
              Math.round(asNum(vis.halo[0], 0, 0, size - 1)),
              Math.round(asNum(vis.halo[1], 0, 0, size - 1)),
              Math.round(asNum(vis.halo[2], 2, 1, size)),
              Math.round(asNum(vis.halo[3], 2, 1, size)),
            ]
          : null;
        const accentSet = new Set<string>();
        if (Array.isArray(vis.accentCells)) {
          for (const pair of vis.accentCells.slice(0, 24)) {
            if (Array.isArray(pair) && pair.length >= 2) {
              accentSet.add(`${Math.round(asNum(pair[0], -1))},${Math.round(asNum(pair[1], -1))}`);
            }
          }
        }
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            let fill = p.tileBase;
            if (halo && c >= halo[0] && c < halo[0] + halo[2] && r >= halo[1] && r < halo[1] + halo[3]) fill = p.blueB;
            if (c >= fc && c < fc + fw && r >= fr && r < fr + fh) fill = p.quadBlue;
            if (accentSet.has(`${c},${r}`)) fill = p.quadOrange;
            svg.appendChild(sEl('polygon', {
              points: pts([iso(c, r, ox, oy, s), iso(c + 1, r, ox, oy, s), iso(c + 1, r + 1, ox, oy, s), iso(c, r + 1, ox, oy, s)]),
              fill, stroke: p.gridWhite, 'stroke-width': 1,
            }));
          }
        }
        svg.appendChild(sEl('polygon', {
          points: pts([iso(0, 0, ox, oy, s), iso(size, 0, ox, oy, s), iso(size, size, ox, oy, s), iso(0, size, ox, oy, s)]),
          fill: 'none', stroke: p.outline, 'stroke-width': 1.15, 'stroke-linejoin': 'round',
        }));
        if (halo) {
          svg.appendChild(sEl('polygon', {
            points: pts([
              iso(halo[0], halo[1], ox, oy, s), iso(Math.min(size, halo[0] + halo[2]), halo[1], ox, oy, s),
              iso(Math.min(size, halo[0] + halo[2]), Math.min(size, halo[1] + halo[3]), ox, oy, s), iso(halo[0], Math.min(size, halo[1] + halo[3]), ox, oy, s),
            ]),
            fill: 'none', stroke: p.barBlue, 'stroke-width': 1.2, 'stroke-dasharray': '3 2',
          }));
        }
        svg.appendChild(sEl('polygon', {
          points: pts([iso(fc, fr, ox, oy, s), iso(fc + fw, fr, ox, oy, s), iso(fc + fw, fr + fh, ox, oy, s), iso(fc, fr + fh, ox, oy, s)]),
          fill: 'none', stroke: p.outlineStrong, 'stroke-width': 1.5, 'stroke-linejoin': 'round',
        }));
        if (fw >= 2 && fh >= 2) {
          svg.appendChild(sEl('polygon', {
            points: pts([
              iso(fc + fw * 0.25, fr + fh * 0.25, ox, oy, s), iso(fc + fw * 0.75, fr + fh * 0.25, ox, oy, s),
              iso(fc + fw * 0.75, fr + fh * 0.75, ox, oy, s), iso(fc + fw * 0.25, fr + fh * 0.75, ox, oy, s),
            ]),
            fill: 'none', stroke: p.outlineStrong, 'stroke-width': 1.15, 'stroke-linejoin': 'round',
          }));
        }
        return svg;
      }

      // Default / 'boxes': crisp editorial isometric block cards (universal for any domain)
      const rawItems = Array.isArray(vis.items) && vis.items.length ? vis.items.slice(0, 4) : [{ label: '阶段节点', tone: 'blue' }];
      const svg = sEl('svg', { viewBox: '0 0 230 132', 'aria-hidden': 'true' });
      const count = rawItems.length;
      const gap = 10;
      const boxH = count <= 2 ? 42 : count === 3 ? 32 : 25;
      const totalH = count * boxH + (count - 1) * gap;
      const startY = Math.max(8, (132 - totalH) / 2);
      const toneFills: Record<string, [string, string, string]> = {
        blue: [p.blueA, p.blueSide, p.blue],
        orange: [p.quadOrange, p.quadOrangeSide, p.orange],
        mint: [p.mintTop, p.mintSide, p.mint],
        rose: [p.roseTop, p.roseSide, p.rose],
        neutral: [p.tileBase, p.tileSide, p.outline],
      };
      rawItems.forEach((rawItem: unknown, idx: number) => {
        const it = (rawItem && typeof rawItem === 'object' ? rawItem : { label: String(rawItem) }) as Record<string, unknown>;
        const label = asText(it.label || it.title, `块 ${idx + 1}`).slice(0, 22);
        const sub = asText(it.sub || it.detail).slice(0, 28);
        const tone = toneFills[asText(it.tone, 'blue')] || toneFills.blue;
        const y = startY + idx * (boxH + gap);
        // Subtle 2.5D extruded drop plate
        svg.appendChild(sEl('rect', { x: 25, y: (y + 3.5).toFixed(1), width: 184, height: boxH, rx: 7, fill: tone[1], stroke: p.outline, 'stroke-width': 0.85 }));
        svg.appendChild(sEl('rect', { x: 22, y: y.toFixed(1), width: 184, height: boxH, rx: 7, fill: tone[0], stroke: p.outline, 'stroke-width': 1.1 }));
        svg.appendChild(sEl('rect', { x: 22, y: y.toFixed(1), width: 5, height: boxH, rx: 2, fill: tone[2] }));
        if (sub && boxH >= 30) {
          svg.appendChild(sEl('text', { x: 116, y: (y + boxH * 0.44).toFixed(1), 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 700, fill: p.ink }, label));
          svg.appendChild(sEl('text', { x: 116, y: (y + boxH * 0.78).toFixed(1), 'text-anchor': 'middle', 'font-size': 9.2, fill: p.inkSoft }, sub));
        } else {
          svg.appendChild(sEl('text', { x: 116, y: (y + boxH * 0.62).toFixed(1), 'text-anchor': 'middle', 'font-size': 10.8, 'font-weight': 700, fill: p.ink }, label));
        }
        if (idx < count - 1) {
          const ay = y + boxH + 1;
          svg.appendChild(sEl('line', { x1: 114, y1: ay.toFixed(1), x2: 114, y2: (ay + gap - 2).toFixed(1), stroke: tone[2], 'stroke-width': 1.5, 'stroke-linecap': 'round' }));
        }
      });
      return svg;
    };

    const makeArrowSvg = (dir: 'v' | 'h', color: string): SVGElement => {
      if (dir === 'v') {
        const svg = sEl('svg', { viewBox: '0 0 20 26', 'aria-hidden': 'true' });
        svg.setAttribute('class', 'arrow-v');
        svg.appendChild(sEl('line', { x1: 10, y1: 2, x2: 10, y2: 20, stroke: color, 'stroke-width': 1.8, 'stroke-linecap': 'round' }));
        svg.appendChild(sEl('path', { d: 'M5.5 15.5 L10 21.5 L14.5 15.5', fill: 'none', stroke: color, 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
        return svg;
      }
      const svg = sEl('svg', { viewBox: '0 0 48 20', 'aria-hidden': 'true' });
      svg.setAttribute('class', 'arrow-h');
      svg.appendChild(sEl('line', { x1: 2, y1: 10, x2: 41, y2: 10, stroke: color, 'stroke-width': 1.8, 'stroke-linecap': 'round' }));
      svg.appendChild(sEl('path', { d: 'M36 5.5 L42.5 10 L36 14.5', fill: 'none', stroke: color, 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
      return svg;
    };

    const currentStateObj = () => states.find((st) => st.id === currentStateId) || states[0];

    getPinInfo = () => {
      const st = currentStateObj();
      return {
        cardKey: opts.cardKey || cardId || title,
        title: states.length > 1 ? `${title}（${st.label}）` : title,
        caption: st.caption || kicker,
        pills: states.length > 1
          ? states.map((item) => ({
              id: item.id,
              label: item.label,
              active: item.id === currentStateId,
              onSelect: () => {
                currentStateId = item.id;
                uiState.stateId = currentStateId;
                emitState();
                rerender();
                notifyPinIfActive();
              },
            }))
          : undefined,
        onJump: () => {
          safeScrollIntoView(card);
          card.classList.add('is-highlighted');
          setTimeout(() => card.classList.remove('is-highlighted'), 1100);
        },
      };
    };

    rerender = () => {
      const st = currentStateObj();
      const p = palette();
      if (activeStage >= st.stages.length) activeStage = 0;

      if (states.length > 1) {
        pillGroup.replaceChildren();
        states.forEach((item) => {
          const btn = h('button', 'vc-pill', item.label);
          btn.type = 'button';
          btn.setAttribute('aria-pressed', String(item.id === currentStateId));
          btn.onclick = () => {
            currentStateId = item.id;
            uiState.stateId = currentStateId;
            emitState();
            rerender();
            notifyPinIfActive();
          };
          pillGroup.appendChild(btn);
        });
      }
      captionEl.textContent = st.caption;
      controlsRow.hidden = states.length <= 1 && !st.caption;

      canvas.setAttribute('data-mode', relayMode);
      stepperBar.classList.toggle('is-visible', relayMode === 'step');
      if (modeBtn) {
        modeBtn.setAttribute('aria-pressed', String(relayMode === 'step'));
        modeBtn.textContent = relayMode === 'step' ? '流式' : '单步';
      }
      stepperDots.replaceChildren();
      st.stages.forEach((stage, idx) => {
        const dot = h('button', 'relay-step-btn', `0${idx + 1} ${stage.head.slice(0, 6)}`);
        dot.type = 'button';
        dot.setAttribute('aria-pressed', String(idx === activeStage));
        dot.onclick = () => {
          activeStage = idx;
          uiState.activeStage = activeStage;
          emitState();
          rerender();
        };
        stepperDots.appendChild(dot);
      });

      canvas.replaceChildren();
      st.stages.forEach((stage, idx) => {
        const stageEl = h('div', `relay-stage${idx === activeStage ? ' is-active is-step-shown' : ''}`);
        stageEl.setAttribute('data-stage', String(idx));
        stageEl.appendChild(h('span', 'relay-stage-num', `0${idx + 1}`));
        stageEl.appendChild(h('div', 'relay-head', stage.head));
        if (stage.sub) stageEl.appendChild(h('div', 'relay-sub', stage.sub));
        const svgBox = h('div', 'relay-svg-box');
        svgBox.appendChild(renderStageSvg(stage.visual));
        stageEl.appendChild(svgBox);
        if (stage.foot) stageEl.appendChild(h('div', 'relay-foot', stage.foot));
        if (stage.note) stageEl.appendChild(h('div', 'relay-note', stage.note));
        stageEl.onclick = () => {
          activeStage = idx;
          uiState.activeStage = activeStage;
          emitState();
          rerender();
        };
        canvas.appendChild(stageEl);

        if (idx < st.stages.length - 1) {
          const conn = st.connectors[idx] || { label: '', tone: idx % 2 === 1 ? 'orange' : 'blue' };
          const connEl = h('div', `relay-conn${conn.tone === 'orange' ? ' is-orange' : ''}`);
          const arrowColor = conn.tone === 'orange' ? p.orange : p.blue;
          connEl.appendChild(makeArrowSvg('v', arrowColor));
          connEl.appendChild(makeArrowSvg('h', arrowColor));
          if (conn.label) connEl.appendChild(h('span', 'relay-conn-pill', conn.label));
          canvas.appendChild(connEl);
        }
      });

      const activeObj = st.stages[activeStage];
      inspector.classList.toggle('is-orange', activeStage === 1 && currentStateId !== states[0]?.id || (st.connectors[activeStage]?.tone === 'orange' && activeStage > 0));
      inspectorBody.replaceChildren();
      appendRichText(inspectorBody, activeObj ? activeObj.inspect : '');
    };

    if (relayModeBtn) {
      relayModeBtn.onclick = () => {
        relayMode = relayMode === 'flow' ? 'step' : 'flow';
        uiState.relayMode = relayMode;
        emitState();
        rerender();
      };
    }

    card.__ugsVisualApply = (action) => {
      let changed = false;
      if (action.state && states.some((st) => st.id.toLowerCase() === action.state.toLowerCase())) {
        const hit = states.find((st) => st.id.toLowerCase() === action.state.toLowerCase())!;
        currentStateId = hit.id;
        uiState.stateId = currentStateId;
        changed = true;
      }
      if (action.stage !== undefined) {
        const idx = Number(action.stage);
        if (Number.isInteger(idx) && idx >= 0 && idx < currentStateObj().stages.length) {
          activeStage = idx;
          uiState.activeStage = activeStage;
          changed = true;
        }
      }
      if (action.mode === 'step' || action.mode === 'flow') {
        relayMode = action.mode;
        uiState.relayMode = relayMode;
        changed = true;
      }
      if (changed) {
        emitState();
        rerender();
        notifyPinIfActive();
      }
      return changed;
    };
  }

  // =========================================================================
  // ARCHETYPE 2: PROBE (Interactive Slider / Formula Threshold Probe)
  // =========================================================================
  else if (visualType === 'probe') {
    const rawSlider = (spec.slider && typeof spec.slider === 'object' ? spec.slider : {}) as Record<string, unknown>;
    const sliderMin = asNum(rawSlider.min, 0);
    const sliderMax = asNum(rawSlider.max, sliderMin + 100);
    if (sliderMax <= sliderMin) return null;
    const sliderStep = asNum(rawSlider.step, (sliderMax - sliderMin) <= 10 ? 0.5 : 5, 0.001);
    const sliderDefault = asNum(rawSlider.default, (sliderMin + sliderMax) / 2, sliderMin, sliderMax);
    const sliderLabel = asText(rawSlider.label, '参数比例');
    const sliderUnit = asText(rawSlider.unit, '%');

    type ProbePreset = { id: string; label: string; caption: string; baseW: number; baseH: number; factor: number; offset: number };
    const rawPresets = Array.isArray(spec.presets) ? spec.presets.slice(0, 6) : [];
    const presets: ProbePreset[] = rawPresets.map((item: unknown, idx: number) => {
      const po = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      const id = asText(po.id || po.label, `p${idx}`);
      const baseW = asNum(po.baseW ?? po.w, 1920, 1);
      const baseH = asNum(po.baseH ?? po.h, 1080, 1);
      return {
        id,
        label: asText(po.label, id),
        caption: asText(po.caption, po.baseW || po.w ? `输出 ${baseW} × ${baseH}` : ''),
        baseW,
        baseH,
        factor: asNum(po.factor ?? po.coeff, 1),
        offset: asNum(po.offset, 0),
      };
    });

    const rawFormula = (spec.formula && typeof spec.formula === 'object' ? spec.formula : {}) as Record<string, unknown>;
    const fKind = asText(rawFormula.kind, presets.length && presets[0].baseW > 100 ? 'area-scale' : 'linear').toLowerCase();
    const fCoeff = asNum(rawFormula.coeff, 1);
    const fOffset = asNum(rawFormula.offset, 0);
    const fDivisor = asNum(rawFormula.divisor, fKind === 'area-scale' ? 10000 : 1, 0.0001);
    const fDecimals = Math.round(asNum(rawFormula.decimals, 1, 0, 3));
    const metricLabel = asText(rawFormula.metricLabel, fKind === 'area-scale' ? '内部渲染像素' : '计算结果');
    const unitLabel = asText(rawFormula.unitLabel, fKind === 'area-scale' ? '万 px' : '');
    const rawPoints = Array.isArray(rawFormula.points) ? rawFormula.points.slice(0, 32) : [];
    const points = rawPoints
      .map((pt: unknown) => {
        const o = (pt && typeof pt === 'object' ? pt : {}) as Record<string, unknown>;
        return { x: asNum(o.x, 0), y: asNum(o.y, 0), detail: asText(o.detail) };
      })
      .sort((a, b) => a.x - b.x);

    const rawThr = (spec.threshold && typeof spec.threshold === 'object' ? spec.threshold : null) as Record<string, unknown> | null;
    const thrValue = rawThr ? asNum(rawThr.value, 0) : null;
    const thrCompare = rawThr ? asText(rawThr.compare, '<=') : '<=';
    const thrLabel = rawThr ? asText(rawThr.label, `${thrValue}${unitLabel ? ' ' + unitLabel : ''} 阈值`) : '';
    const thrPassText = rawThr ? asText(rawThr.passText, '满足阈值条件') : '';
    const thrFailText = rawThr ? asText(rawThr.failText, '超出阈值上限') : '';
    const thrMaxScale = rawThr ? asNum(rawThr.maxScale, thrValue ? Math.abs(thrValue) * 2 : 100, 0.001) : 100;

    const defPreset = asText(spec.defaultPreset || spec.defaultState);
    let currentPresetId = uiState.presetId && presets.some((pr) => pr.id === uiState.presetId)
      ? uiState.presetId
      : defPreset && presets.some((pr) => pr.id === defPreset)
        ? defPreset
        : presets[0]?.id || '';
    let sliderVal = typeof uiState.sliderVal === 'number'
      ? Math.min(sliderMax, Math.max(sliderMin, uiState.sliderVal))
      : sliderDefault;

    addCommonActions(false);

    const controlsRow = h('div', 'vc-controls-row');
    const pillGroup = h('div', 'vc-pill-group');
    const captionEl = h('span', 'vc-caption');
    if (presets.length) {
      controlsRow.appendChild(pillGroup);
      controlsRow.appendChild(captionEl);
      card.appendChild(controlsRow);
    }

    const sliderRow = h('div', 'probe-slider-row');
    sliderRow.appendChild(h('span', 'probe-slider-label', sliderLabel));
    const rangeInput = h('input') as HTMLInputElement;
    rangeInput.type = 'range';
    rangeInput.min = String(sliderMin);
    rangeInput.max = String(sliderMax);
    rangeInput.step = String(sliderStep);
    rangeInput.value = String(sliderVal);
    rangeInput.setAttribute('aria-label', sliderLabel);
    const sliderValEl = h('span', 'probe-slider-val');
    sliderRow.appendChild(rangeInput);
    sliderRow.appendChild(sliderValEl);
    card.appendChild(sliderRow);

    const svgWrap = h('div', 'probe-svg-wrap');
    card.appendChild(svgWrap);

    const meterBox = h('div', 'probe-meter');
    const meterHead = h('div', 'probe-meter-head');
    meterHead.appendChild(h('span', '', metricLabel));
    const meterValEl = h('strong');
    meterHead.appendChild(meterValEl);
    const meterTrack = h('div', 'probe-meter-track');
    const meterFill = h('div', 'probe-meter-fill');
    meterTrack.appendChild(meterFill);
    const meterMark = h('div', 'probe-meter-mark');
    const meterMarkLabel = h('span', 'probe-meter-mark-label');
    meterMark.appendChild(meterMarkLabel);
    meterTrack.appendChild(meterMark);
    meterBox.appendChild(meterHead);
    meterBox.appendChild(meterTrack);
    card.appendChild(meterBox);

    const banner = h('div', 'probe-banner');
    const bannerText = h('span');
    const bannerDelta = h('span', 'probe-banner-delta');
    banner.appendChild(bannerText);
    banner.appendChild(bannerDelta);
    card.appendChild(banner);

    const evalAt = (x: number, preset?: ProbePreset): { val: number; iw?: number; ih?: number; detail?: string } => {
      const mult = preset ? preset.factor : 1;
      const add = preset ? preset.offset : 0;
      if (fKind === 'area-scale') {
        const bw = preset ? preset.baseW : 1920;
        const bh = preset ? preset.baseH : 1080;
        const iw = Math.round((bw * x) / 100);
        const ih = Math.round((bh * x) / 100);
        return { val: (iw * ih) / fDivisor, iw, ih };
      }
      if (fKind === 'quadratic') {
        return { val: (fOffset + add) + fCoeff * mult * x * x };
      }
      if (fKind === 'inverse') {
        return { val: (fOffset + add) + (fCoeff * mult) / Math.max(Math.abs(x), 0.0001) };
      }
      if (fKind === 'points' && points.length) {
        if (x <= points[0].x) return { val: points[0].y, detail: points[0].detail };
        if (x >= points[points.length - 1].x) {
          const last = points[points.length - 1];
          return { val: last.y, detail: last.detail };
        }
        for (let i = 0; i < points.length - 1; i++) {
          const a = points[i];
          const b = points[i + 1];
          if (x >= a.x && x <= b.x) {
            const t = b.x === a.x ? 0 : (x - a.x) / (b.x - a.x);
            return { val: a.y + (b.y - a.y) * t, detail: t < 0.5 ? a.detail : b.detail };
          }
        }
      }
      return { val: (fOffset + add) + fCoeff * mult * x };
    };

    const passesThreshold = (val: number): boolean => {
      if (thrValue === null) return true;
      if (thrCompare === '<') return val < thrValue;
      if (thrCompare === '>=') return val >= thrValue;
      if (thrCompare === '>') return val > thrValue;
      return val <= thrValue;
    };

    const currentPreset = () => presets.find((pr) => pr.id === currentPresetId);

    getPinInfo = () => {
      const pr = currentPreset();
      const res = evalAt(sliderVal, pr);
      return {
        cardKey: opts.cardKey || cardId || title,
        title: `${title}（${sliderVal}${sliderUnit}）`,
        caption: `${res.val.toFixed(fDecimals)} ${unitLabel}`.trim(),
        pills: presets.length
          ? presets.map((item) => ({
              id: item.id,
              label: item.label,
              active: item.id === currentPresetId,
              onSelect: () => {
                currentPresetId = item.id;
                uiState.presetId = currentPresetId;
                emitState();
                rerender();
                notifyPinIfActive();
              },
            }))
          : undefined,
        onJump: () => {
          safeScrollIntoView(card);
          card.classList.add('is-highlighted');
          setTimeout(() => card.classList.remove('is-highlighted'), 1100);
        },
      };
    };

    rerender = () => {
      const p = palette();
      const pr = currentPreset();
      if (presets.length) {
        pillGroup.replaceChildren();
        presets.forEach((item) => {
          const btn = h('button', 'vc-pill', item.label);
          btn.type = 'button';
          btn.setAttribute('aria-pressed', String(item.id === currentPresetId));
          btn.onclick = () => {
            currentPresetId = item.id;
            uiState.presetId = currentPresetId;
            emitState();
            rerender();
            notifyPinIfActive();
          };
          pillGroup.appendChild(btn);
        });
        captionEl.textContent = pr ? pr.caption : '';
      }

      rangeInput.value = String(sliderVal);
      sliderValEl.textContent = `${sliderVal}${sliderUnit}`;
      const res = evalAt(sliderVal, pr);
      const passed = passesThreshold(res.val);
      const dimExtra = res.iw && res.ih ? `（${res.iw} × ${res.ih}）` : '';
      meterValEl.textContent = `${res.val.toFixed(fDecimals)}${unitLabel ? ' ' + unitLabel : ''}${dimExtra}`;

      const maxScale = thrValue !== null ? Math.max(thrMaxScale, thrValue * 1.4, res.val * 1.05, 1) : Math.max(Math.abs(evalAt(sliderMax, pr).val), Math.abs(evalAt(sliderMin, pr).val), 1);
      const pct = Math.min(100, Math.max(0, (res.val / maxScale) * 100));
      meterFill.style.width = `${pct.toFixed(1)}%`;
      meterFill.classList.toggle('is-orange', !passed);

      if (thrValue !== null) {
        const markPct = Math.min(96, Math.max(4, (thrValue / maxScale) * 100));
        meterMark.hidden = false;
        meterMark.style.left = `${markPct.toFixed(1)}%`;
        meterMarkLabel.textContent = `▲ ${thrLabel}`;
        banner.hidden = false;
        banner.classList.toggle('is-orange', !passed);
        bannerText.textContent = passed ? thrPassText : thrFailText;
        const diff = Math.abs(res.val - thrValue).toFixed(fDecimals);
        bannerDelta.textContent = passed ? `余量 ${diff}${unitLabel ? ' ' + unitLabel : ''}` : `超出 +${diff}${unitLabel ? ' ' + unitLabel : ''}`;
      } else {
        meterMark.hidden = true;
        banner.hidden = !res.detail;
        banner.classList.remove('is-orange');
        bannerText.textContent = res.detail || '';
        bannerDelta.textContent = '';
      }

      svgWrap.replaceChildren();
      if (fKind === 'area-scale') {
        const bw = pr ? pr.baseW : 1920;
        const bh = pr ? pr.baseH : 1080;
        const scaleRatio = Math.min(1, Math.max(0.15, sliderVal / 100));
        const outerW = 240;
        const outerH = 122;
        const ox = 28;
        const oy = 14;
        const innerW = outerW * scaleRatio;
        const innerH = outerH * scaleRatio;
        const fillInner = passed ? p.innerBlue : p.innerOrange;
        const strokeInner = passed ? p.innerBlueStroke : p.innerOrangeStroke;
        const svg = sEl('svg', { viewBox: '0 0 296 150', 'aria-hidden': 'true' });
        svg.appendChild(sEl('rect', { x: ox, y: oy, width: outerW, height: outerH, rx: 6, fill: p.nativeBg, stroke: p.nativeStroke, 'stroke-width': 1.1, 'stroke-dasharray': '4 3' }));
        svg.appendChild(sEl('text', { x: ox + outerW - 4, y: oy + outerH - 6, 'text-anchor': 'end', 'font-size': 9.5, 'font-family': 'var(--vc-font-mono)', fill: p.inkSoft }, `原生 ${bw}×${bh}`));
        svg.appendChild(sEl('rect', { x: ox, y: oy, width: innerW.toFixed(1), height: innerH.toFixed(1), rx: 5, fill: fillInner, stroke: strokeInner, 'stroke-width': 1.6 }));
        for (let i = 1; i < 6; i++) {
          const gx = ox + (innerW * i) / 6;
          svg.appendChild(sEl('line', { x1: gx.toFixed(1), y1: oy, x2: gx.toFixed(1), y2: (oy + innerH).toFixed(1), stroke: strokeInner, 'stroke-opacity': 0.22, 'stroke-width': 0.8 }));
        }
        for (let j = 1; j < 4; j++) {
          const gy = oy + (innerH * j) / 4;
          svg.appendChild(sEl('line', { x1: ox, y1: gy.toFixed(1), x2: (ox + innerW).toFixed(1), y2: gy.toFixed(1), stroke: strokeInner, 'stroke-opacity': 0.22, 'stroke-width': 0.8 }));
        }
        svg.appendChild(sEl('text', { x: (ox + innerW / 2).toFixed(1), y: (oy + innerH / 2 - 2).toFixed(1), 'text-anchor': 'middle', 'font-size': 11.5, 'font-weight': 700, 'font-family': 'var(--vc-font-mono)', fill: strokeInner }, `${res.iw} × ${res.ih}`));
        svg.appendChild(sEl('text', { x: (ox + innerW / 2).toFixed(1), y: (oy + innerH / 2 + 13).toFixed(1), 'text-anchor': 'middle', 'font-size': 10, fill: p.inkSoft }, `${res.val.toFixed(fDecimals)} ${unitLabel}`));
        svgWrap.appendChild(svg);
      } else {
        // Clean curve & threshold chart for linear / quadratic / inverse / points
        const svg = sEl('svg', { viewBox: '0 0 296 132', 'aria-hidden': 'true' });
        const padL = 34;
        const padR = 14;
        const padT = 14;
        const padB = 24;
        const plotW = 296 - padL - padR;
        const plotH = 132 - padT - padB;
        const samples = 24;
        const curvePts: [number, number][] = [];
        let yMin = 0;
        let yMax = thrValue !== null ? thrValue * 1.2 : 1;
        for (let i = 0; i <= samples; i++) {
          const x = sliderMin + ((sliderMax - sliderMin) * i) / samples;
          const y = evalAt(x, pr).val;
          curvePts.push([x, y]);
          if (y > yMax) yMax = y;
          if (y < yMin) yMin = y;
        }
        if (yMax <= yMin) yMax = yMin + 1;
        const mapX = (x: number) => padL + ((x - sliderMin) / (sliderMax - sliderMin)) * plotW;
        const mapY = (y: number) => padT + plotH - ((y - yMin) / (yMax - yMin)) * plotH;

        svg.appendChild(sEl('rect', { x: padL, y: padT, width: plotW, height: plotH, rx: 4, fill: p.nativeBg, stroke: p.nativeStroke, 'stroke-width': 0.8 }));
        if (thrValue !== null && thrValue >= yMin && thrValue <= yMax) {
          const ty = mapY(thrValue);
          svg.appendChild(sEl('line', { x1: padL, y1: ty.toFixed(1), x2: padL + plotW, y2: ty.toFixed(1), stroke: p.orange, 'stroke-width': 1.2, 'stroke-dasharray': '4 3' }));
          svg.appendChild(sEl('text', { x: padL + plotW - 4, y: (ty - 4).toFixed(1), 'text-anchor': 'end', 'font-size': 9, fill: p.orange, 'font-weight': 600 }, thrLabel));
        }
        const dPath = curvePts.map((pt, i) => `${i === 0 ? 'M' : 'L'}${mapX(pt[0]).toFixed(1)} ${mapY(pt[1]).toFixed(1)}`).join(' ');
        const strokeColor = passed ? p.blue : p.orange;
        svg.appendChild(sEl('path', { d: dPath, fill: 'none', stroke: strokeColor, 'stroke-width': 2.1, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
        const cx = mapX(sliderVal);
        const cy = mapY(res.val);
        svg.appendChild(sEl('line', { x1: cx.toFixed(1), y1: padT, x2: cx.toFixed(1), y2: padT + plotH, stroke: strokeColor, 'stroke-opacity': 0.35, 'stroke-width': 1, 'stroke-dasharray': '2 2' }));
        svg.appendChild(sEl('circle', { cx: cx.toFixed(1), cy: cy.toFixed(1), r: 5, fill: p.dotFill, stroke: strokeColor, 'stroke-width': 2.2 }));
        svg.appendChild(sEl('text', { x: padL, y: 124, 'font-size': 9, 'font-family': 'var(--vc-font-mono)', fill: p.inkSoft }, `${sliderMin}${sliderUnit}`));
        svg.appendChild(sEl('text', { x: padL + plotW, y: 124, 'text-anchor': 'end', 'font-size': 9, 'font-family': 'var(--vc-font-mono)', fill: p.inkSoft }, `${sliderMax}${sliderUnit}`));
        svg.appendChild(sEl('text', { x: padL - 4, y: padT + 7, 'text-anchor': 'end', 'font-size': 8.5, 'font-family': 'var(--vc-font-mono)', fill: p.inkSoft }, yMax.toFixed(0)));
        svgWrap.appendChild(svg);
      }
    };

    rangeInput.addEventListener('input', () => {
      sliderVal = asNum(rangeInput.value, sliderDefault, sliderMin, sliderMax);
      uiState.sliderVal = sliderVal;
      emitState();
      rerender();
      notifyPinIfActive();
    });

    card.__ugsVisualApply = (action) => {
      let changed = false;
      if (action.preset && presets.some((pr) => pr.id.toLowerCase() === action.preset.toLowerCase())) {
        currentPresetId = presets.find((pr) => pr.id.toLowerCase() === action.preset.toLowerCase())!.id;
        uiState.presetId = currentPresetId;
        changed = true;
      }
      if (action.value !== undefined) {
        const next = asNum(action.value, sliderVal, sliderMin, sliderMax);
        sliderVal = next;
        uiState.sliderVal = sliderVal;
        changed = true;
      }
      if (changed) {
        emitState();
        rerender();
        notifyPinIfActive();
      }
      return changed;
    };
  }

  // =========================================================================
  // ARCHETYPE 3: SPINE (Collapsible Vertical Pipeline Spine)
  // =========================================================================
  else if (visualType === 'spine') {
    const rawNodes = Array.isArray(spec.nodes) ? spec.nodes.slice(0, 12) : [];
    if (!rawNodes.length) return null;

    type ToggleOpt = { id: string; label: string };
    type ToggleGroup = { id: string; options: ToggleOpt[]; defaultId: string };
    const rawToggles = Array.isArray(spec.toggles) ? spec.toggles.slice(0, 3) : [];
    const toggles: ToggleGroup[] = rawToggles.map((tg: unknown, idx: number) => {
      const o = (tg && typeof tg === 'object' ? tg : {}) as Record<string, unknown>;
      const rawOpts = Array.isArray(o.options) ? o.options.slice(0, 5) : [];
      const options: ToggleOpt[] = rawOpts.map((op: unknown, oIdx: number) => {
        if (typeof op === 'string') return { id: op, label: op };
        const oo = (op && typeof op === 'object' ? op : {}) as Record<string, unknown>;
        const id = asText(oo.id || oo.label, `opt${oIdx}`);
        return { id, label: asText(oo.label, id) };
      });
      const id = asText(o.id, `t${idx}`);
      const def = asText(o.default);
      return { id, options, defaultId: options.some((x) => x.id === def) ? def : options[0]?.id || '' };
    }).filter((tg) => tg.options.length > 0);

    const toggleState: Record<string, string> = {};
    toggles.forEach((tg) => {
      const saved = uiState.toggles && uiState.toggles[tg.id];
      toggleState[tg.id] = saved && tg.options.some((o) => o.id === saved) ? saved : tg.defaultId;
    });
    let openIdx = typeof uiState.openSpine === 'number'
      ? uiState.openSpine
      : Math.round(asNum(spec.defaultOpen, 0, -1, rawNodes.length - 1));

    addCommonActions(false);

    const controlsRow = h('div', 'vc-controls-row');
    if (toggles.length) card.appendChild(controlsRow);

    const listEl = h('div', 'spine-list');
    card.appendChild(listEl);

    const interpolate = (text: string): string =>
      text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
        const tg = toggles.find((t) => t.id === key);
        const val = toggleState[key];
        if (!tg) return val || '';
        const opt = tg.options.find((o) => o.id === val);
        return opt ? opt.label : val || '';
      });

    const resolveNode = (rawNode: unknown, idx: number) => {
      const base = (rawNode && typeof rawNode === 'object' ? rawNode : {}) as Record<string, unknown>;
      const merged: Record<string, unknown> = Object.assign({}, base);
      if (base.when && typeof base.when === 'object' && !Array.isArray(base.when)) {
        const whenObj = base.when as Record<string, unknown>;
        for (const condKey in whenObj) {
          if (!Object.prototype.hasOwnProperty.call(whenObj, condKey)) continue;
          const clauses = condKey.split('&').map((s) => s.trim()).filter(Boolean);
          const matched = clauses.length > 0 && clauses.every((clause) => {
            if (clause.includes('=')) {
              const parts = clause.split('=');
              return toggleState[parts[0].trim()] === parts[1].trim();
            }
            return Object.values(toggleState).includes(clause);
          });
          if (matched && whenObj[condKey] && typeof whenObj[condKey] === 'object') {
            Object.assign(merged, whenObj[condKey]);
          }
        }
      }
      return {
        id: asText(merged.id, `n${idx}`),
        name: interpolate(asText(merged.name || merged.title, `0${idx + 1} · 步骤`)),
        badge: interpolate(asText(merged.badge)),
        tone: asText(merged.tone) === 'orange' ? 'orange' : 'blue',
        bypassed: !!merged.bypassed,
        detail: interpolate(asText(merged.detail || merged.note)),
        flow: Array.isArray(merged.flow) ? merged.flow.slice(0, 4) : [],
      };
    };

    const renderMiniFlow = (flow: unknown[], tone: string): SVGElement => {
      const p = palette();
      const svg = sEl('svg', { viewBox: '0 0 280 54', 'aria-hidden': 'true' });
      svg.setAttribute('class', 'spine-flow-svg');
      const count = flow.length;
      const gap = 18;
      const padX = 8;
      const boxW = Math.floor((280 - padX * 2 - gap * (count - 1)) / count);
      const toneFill = (t: string) => t === 'orange' ? p.quadOrange : t === 'mint' ? p.mintTop : t === 'rose' ? p.roseTop : t === 'neutral' ? p.tileBase : p.blueA;
      flow.forEach((rawItem, idx) => {
        const it = (rawItem && typeof rawItem === 'object' ? rawItem : { label: String(rawItem) }) as Record<string, unknown>;
        const x = padX + idx * (boxW + gap);
        const itemTone = asText(it.tone, idx === count - 1 && tone === 'orange' ? 'orange' : 'blue');
        const label = interpolate(asText(it.label, `环节 ${idx + 1}`)).slice(0, 14);
        const sub = interpolate(asText(it.sub)).slice(0, 16);
        svg.appendChild(sEl('rect', {
          x, y: 9, width: boxW, height: 36, rx: 6,
          fill: toneFill(itemTone), stroke: itemTone === 'orange' ? p.innerOrangeStroke : p.outline, 'stroke-width': 1.1,
        }));
        if (sub) {
          svg.appendChild(sEl('text', { x: x + boxW / 2, y: 24, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 700, fill: p.ink }, label));
          svg.appendChild(sEl('text', { x: x + boxW / 2, y: 37, 'text-anchor': 'middle', 'font-size': 8.5, fill: p.inkSoft }, sub));
        } else {
          svg.appendChild(sEl('text', { x: x + boxW / 2, y: 31, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 700, fill: p.ink }, label));
        }
        if (idx < count - 1) {
          const ax1 = x + boxW + 2;
          const ax2 = x + boxW + gap - 4;
          const color = tone === 'orange' ? p.orange : p.blue;
          svg.appendChild(sEl('line', { x1: ax1, y1: 27, x2: ax2, y2: 27, stroke: color, 'stroke-width': 1.5 }));
          svg.appendChild(sEl('polygon', { points: `${ax2 - 2},23.5 ${ax2 + 3},27 ${ax2 - 2},30.5`, fill: color }));
        }
      });
      return svg;
    };

    getPinInfo = () => {
      const firstToggle = toggles[0];
      const summary = toggles.map((tg) => tg.options.find((o) => o.id === toggleState[tg.id])?.label || '').filter(Boolean).join(' · ');
      return {
        cardKey: opts.cardKey || cardId || title,
        title,
        caption: summary || kicker,
        pills: firstToggle
          ? firstToggle.options.map((opt) => ({
              id: opt.id,
              label: opt.label,
              active: toggleState[firstToggle.id] === opt.id,
              onSelect: () => {
                toggleState[firstToggle.id] = opt.id;
                uiState.toggles = Object.assign({}, toggleState);
                emitState();
                rerender();
                notifyPinIfActive();
              },
            }))
          : undefined,
        onJump: () => {
          safeScrollIntoView(card);
          card.classList.add('is-highlighted');
          setTimeout(() => card.classList.remove('is-highlighted'), 1100);
        },
      };
    };

    rerender = () => {
      if (toggles.length) {
        controlsRow.replaceChildren();
        toggles.forEach((tg) => {
          const group = h('div', 'vc-pill-group');
          tg.options.forEach((opt) => {
            const btn = h('button', 'vc-pill', opt.label);
            btn.type = 'button';
            btn.setAttribute('aria-pressed', String(toggleState[tg.id] === opt.id));
            btn.onclick = () => {
              toggleState[tg.id] = opt.id;
              uiState.toggles = Object.assign({}, toggleState);
              emitState();
              rerender();
              notifyPinIfActive();
            };
            group.appendChild(btn);
          });
          controlsRow.appendChild(group);
        });
      }

      listEl.replaceChildren();
      rawNodes.forEach((rawNode, idx) => {
        const node = resolveNode(rawNode, idx);
        const isOpen = idx === openIdx;
        const item = h('div', `spine-item${node.tone === 'orange' ? ' is-orange' : ''}${node.bypassed ? ' is-bypassed' : ''}${isOpen ? ' is-open' : ''}`);
        item.appendChild(h('span', 'spine-dot'));
        const trigger = h('button', 'spine-trigger');
        trigger.type = 'button';
        trigger.setAttribute('aria-expanded', String(isOpen));
        trigger.appendChild(h('span', 'spine-name', node.name));
        if (node.badge) trigger.appendChild(h('span', 'spine-badge', node.badge));
        trigger.appendChild(h('span', 'spine-chev', '›'));
        trigger.onclick = () => {
          openIdx = openIdx === idx ? -1 : idx;
          uiState.openSpine = openIdx;
          emitState();
          rerender();
        };
        item.appendChild(trigger);

        const body = h('div', 'spine-body');
        if (node.flow.length) body.appendChild(renderMiniFlow(node.flow, node.tone));
        if (node.detail) {
          const detailDiv = h('div');
          appendRichText(detailDiv, node.detail);
          body.appendChild(detailDiv);
        }
        item.appendChild(body);
        listEl.appendChild(item);
      });
    };

    card.__ugsVisualApply = (action) => {
      let changed = false;
      if (action.toggle && action.toggle.includes(':')) {
        const parts = action.toggle.split(':');
        const tg = toggles.find((t) => t.id === parts[0]);
        if (tg && tg.options.some((o) => o.id === parts[1])) {
          toggleState[tg.id] = parts[1];
          uiState.toggles = Object.assign({}, toggleState);
          changed = true;
        }
      }
      if (action.node !== undefined || action.stage !== undefined) {
        const idx = Number(action.node ?? action.stage);
        if (Number.isInteger(idx) && idx >= 0 && idx < rawNodes.length) {
          openIdx = idx;
          uiState.openSpine = openIdx;
          changed = true;
        }
      }
      if (changed) {
        emitState();
        rerender();
        notifyPinIfActive();
      }
      return changed;
    };
  }

  // =========================================================================
  // ARCHETYPE 4: LENS (A/B & Quality Tier Comparison Lens)
  // =========================================================================
  else if (visualType === 'lens') {
    const rawOpts = Array.isArray(spec.options) ? spec.options.slice(0, 8) : [];
    if (!rawOpts.length) return null;

    type LensMetric = { label: string; value: string; pct: number; tone: string };
    type LensOpt = { id: string; label: string; caption: string; note: string; grid?: Record<string, unknown>; metrics: LensMetric[] };

    const optionsList: LensOpt[] = rawOpts.map((item: unknown, idx: number) => {
      const o = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      const id = asText(o.id || o.label, `o${idx}`);
      const rawMetrics = Array.isArray(o.metrics) ? o.metrics.slice(0, 6) : [];
      const metrics: LensMetric[] = rawMetrics.map((m: unknown) => {
        const mo = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>;
        const pct = asNum(mo.pct, 50, 0, 100);
        return {
          label: asText(mo.label, '指标'),
          value: asText(mo.value, `${Math.round(pct)}%`),
          pct,
          tone: asText(mo.tone, 'blue'),
        };
      });
      return {
        id,
        label: asText(o.label, id),
        caption: asText(o.caption),
        note: asText(o.note || o.detail),
        grid: o.grid && typeof o.grid === 'object' && !Array.isArray(o.grid) ? (o.grid as Record<string, unknown>) : undefined,
        metrics,
      };
    });

    const defId = asText(spec.defaultState || spec.defaultOption);
    let currentOptId = uiState.optionId && optionsList.some((x) => x.id === uiState.optionId)
      ? uiState.optionId
      : defId && optionsList.some((x) => x.id === defId)
        ? defId
        : optionsList[0].id;

    addCommonActions(false);

    const controlsRow = h('div', 'vc-controls-row');
    const pillGroup = h('div', 'vc-pill-group');
    const captionEl = h('span', 'vc-caption');
    controlsRow.appendChild(pillGroup);
    controlsRow.appendChild(captionEl);
    card.appendChild(controlsRow);

    const svgBox = h('div', 'lens-svg-box');
    card.appendChild(svgBox);

    const barsBox = h('div', 'lens-bars');
    card.appendChild(barsBox);

    const inspector = h('div', 'vc-inspector');
    inspector.appendChild(h('span', 'vc-inspector-dot'));
    const inspectorBody = h('span', 'vc-inspector-body');
    inspector.appendChild(inspectorBody);
    card.appendChild(inspector);

    const currentOpt = () => optionsList.find((x) => x.id === currentOptId) || optionsList[0];

    const renderLensGrid = (grid: Record<string, unknown>): SVGElement => {
      const p = palette();
      const size = Math.round(asNum(grid.size, 4, 2, 6));
      const s = 116 / size;
      const ox = 104;
      const oy = 14;
      const svg = sEl('svg', { viewBox: '0 0 264 156', 'aria-hidden': 'true' });
      appendSlab(svg, size, size, ox, oy, s, 4, p.tileSide, p.outline);
      const pattern = asText(grid.pattern, '').toLowerCase();
      const cells = Array.isArray(grid.cells) ? grid.cells : null;
      const toneFill = (t: string) =>
        t === 'orange' ? p.vrs2x2 : t === 'mint' ? p.vrsMint : t === 'rose' ? p.vrsRose : t === 'neutral' ? p.vrsNeutral : p.vrs1x1;

      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          let tone = 'blue';
          let cellText = '';
          if (cells && Array.isArray(cells[r]) && cells[r][c] !== undefined) {
            const rawCell = cells[r][c];
            if (typeof rawCell === 'string') {
              cellText = rawCell;
              tone = rawCell.includes('2') || rawCell.includes('4') ? 'orange' : 'blue';
            } else if (rawCell && typeof rawCell === 'object') {
              const co = rawCell as Record<string, unknown>;
              tone = asText(co.tone, 'blue');
              cellText = asText(co.label);
            }
          } else {
            const isBorder = r === 0 || c === 0 || r === size - 1 || c === size - 1;
            const isCenter = r >= 1 && r <= size - 2 && c >= 1 && c <= size - 2;
            const coarse = pattern === 'all' ? true : pattern === 'border' ? isBorder : pattern === 'outer' ? !isCenter : pattern === 'checker' ? (r + c) % 2 === 0 : false;
            tone = coarse ? 'orange' : 'blue';
            cellText = coarse ? asText(grid.coarseLabel, '2×2') : asText(grid.fineLabel, '1×1');
          }
          svg.appendChild(sEl('polygon', {
            points: pts([iso(c, r, ox, oy, s), iso(c + 1, r, ox, oy, s), iso(c + 1, r + 1, ox, oy, s), iso(c, r + 1, ox, oy, s)]),
            fill: toneFill(tone), stroke: p.gridWhite, 'stroke-width': 1.1,
          }));
          if (cellText) {
            const center = iso(c + 0.5, r + 0.56, ox, oy, s);
            svg.appendChild(sEl('text', {
              x: center[0].toFixed(1), y: center[1].toFixed(1), 'text-anchor': 'middle',
              'font-size': 8.5, 'font-family': 'var(--vc-font-mono)', 'font-weight': 700, fill: p.ink,
            }, cellText.slice(0, 6)));
          }
        }
      }
      svg.appendChild(sEl('polygon', {
        points: pts([iso(0, 0, ox, oy, s), iso(size, 0, ox, oy, s), iso(size, size, ox, oy, s), iso(0, size, ox, oy, s)]),
        fill: 'none', stroke: p.outline, 'stroke-width': 1.2,
      }));
      const legend = Array.isArray(grid.legend) && grid.legend.length
        ? grid.legend.slice(0, 3)
        : [{ label: asText(grid.coarseLegend, '粗粒度 / 省开销'), tone: 'orange' }, { label: asText(grid.fineLegend, '精细 / 高保真'), tone: 'blue' }];
      const startX = legend.length === 2 ? 42 : 16;
      const stepX = legend.length === 2 ? 104 : 82;
      legend.forEach((lg: unknown, idx: number) => {
        const lo = (lg && typeof lg === 'object' ? lg : {}) as Record<string, unknown>;
        const x = startX + idx * stepX;
        svg.appendChild(sEl('rect', { x, y: 136, width: 11, height: 11, rx: 2.5, fill: toneFill(asText(lo.tone, 'blue')), stroke: p.outline, 'stroke-width': 0.8 }));
        svg.appendChild(sEl('text', { x: x + 15, y: 145, 'font-size': 9.8, fill: p.inkSoft }, asText(lo.label).slice(0, 12)));
      });
      return svg;
    };

    getPinInfo = () => {
      const cur = currentOpt();
      return {
        cardKey: opts.cardKey || cardId || title,
        title: `${title}（${cur.label}）`,
        caption: cur.caption || kicker,
        pills: optionsList.map((item) => ({
          id: item.id,
          label: item.label,
          active: item.id === currentOptId,
          onSelect: () => {
            currentOptId = item.id;
            uiState.optionId = currentOptId;
            emitState();
            rerender();
            notifyPinIfActive();
          },
        })),
        onJump: () => {
          safeScrollIntoView(card);
          card.classList.add('is-highlighted');
          setTimeout(() => card.classList.remove('is-highlighted'), 1100);
        },
      };
    };

    rerender = () => {
      const cur = currentOpt();
      pillGroup.replaceChildren();
      optionsList.forEach((item) => {
        const btn = h('button', 'vc-pill', item.label);
        btn.type = 'button';
        btn.setAttribute('aria-pressed', String(item.id === currentOptId));
        btn.onclick = () => {
          currentOptId = item.id;
          uiState.optionId = currentOptId;
          emitState();
          rerender();
          notifyPinIfActive();
        };
        pillGroup.appendChild(btn);
      });
      captionEl.textContent = cur.caption;

      svgBox.replaceChildren();
      if (cur.grid) {
        svgBox.hidden = false;
        svgBox.appendChild(renderLensGrid(cur.grid));
      } else {
        svgBox.hidden = true;
      }

      barsBox.replaceChildren();
      barsBox.hidden = cur.metrics.length === 0;
      cur.metrics.forEach((m) => {
        const row = h('div', 'lens-bar-row');
        const labels = h('div', 'lens-bar-labels');
        labels.appendChild(h('span', '', m.label));
        labels.appendChild(h('strong', '', m.value));
        const track = h('div', 'lens-bar-track');
        const fill = h('div', `lens-bar-fill${m.tone === 'orange' ? ' is-orange' : m.tone === 'mint' ? ' is-mint' : m.tone === 'rose' ? ' is-rose' : ''}`);
        fill.style.width = `${m.pct.toFixed(1)}%`;
        track.appendChild(fill);
        row.appendChild(labels);
        row.appendChild(track);
        barsBox.appendChild(row);
      });

      inspector.hidden = !cur.note;
      inspectorBody.replaceChildren();
      if (cur.note) appendRichText(inspectorBody, cur.note);
    };

    card.__ugsVisualApply = (action) => {
      const target = action.option || action.state;
      if (target && optionsList.some((x) => x.id.toLowerCase() === target.toLowerCase())) {
        currentOptId = optionsList.find((x) => x.id.toLowerCase() === target.toLowerCase())!.id;
        uiState.optionId = currentOptId;
        emitState();
        rerender();
        notifyPinIfActive();
        return true;
      }
      return false;
    };
  }

  // =========================================================================
  // ARCHETYPE 5: MEMORY (Vertical Channel / Struct / Packet Slicer)
  // =========================================================================
  else if (visualType === 'memory') {
    const rawRows = Array.isArray(spec.rows) ? spec.rows.slice(0, 8) : [];
    if (!rawRows.length) return null;

    type MemField = { id: string; label: string; sub: string; span: number; tone: string; detail: string };
    type MemRow = { name: string; meta: string; columns: number; fields: MemField[] };
    const allFields: MemField[] = [];
    const rows: MemRow[] = rawRows.map((rawRow: unknown, rIdx: number) => {
      const ro = (rawRow && typeof rawRow === 'object' ? rawRow : {}) as Record<string, unknown>;
      const rawFields = Array.isArray(ro.fields) ? ro.fields.slice(0, 8) : [];
      let totalSpan = 0;
      const fields: MemField[] = rawFields.map((rawF: unknown, fIdx: number) => {
        const fo = (rawF && typeof rawF === 'object' ? rawF : {}) as Record<string, unknown>;
        const span = Math.round(asNum(fo.span, 1, 1, 6));
        totalSpan += span;
        const field: MemField = {
          id: asText(fo.id, `r${rIdx}_f${fIdx}`),
          label: asText(fo.label || fo.name, `F${fIdx}`),
          sub: asText(fo.sub),
          span,
          tone: asText(fo.tone, 'blue'),
          detail: asText(fo.detail || fo.note, asText(fo.label || fo.name)),
        };
        allFields.push(field);
        return field;
      });
      const columns = Math.round(asNum(ro.columns, Math.min(6, Math.max(totalSpan, fields.length, 1)), 1, 6));
      return {
        name: asText(ro.name || ro.title, `Row ${rIdx + 1}`),
        meta: asText(ro.meta),
        columns,
        fields,
      };
    }).filter((r) => r.fields.length > 0);
    if (!rows.length || !allFields.length) return null;

    const defFocus = asText(spec.defaultFocus);
    let activeFieldId = uiState.memId && allFields.some((f) => f.id === uiState.memId)
      ? uiState.memId
      : defFocus && allFields.some((f) => f.id === defFocus)
        ? defFocus
        : allFields[0].id;

    addCommonActions(false);

    const stackEl = h('div', 'mem-stack');
    card.appendChild(stackEl);

    const inspector = h('div', 'vc-inspector');
    inspector.appendChild(h('span', 'vc-inspector-dot'));
    const inspectorBody = h('span', 'vc-inspector-body');
    inspector.appendChild(inspectorBody);
    card.appendChild(inspector);

    getPinInfo = () => {
      const f = allFields.find((x) => x.id === activeFieldId) || allFields[0];
      return {
        cardKey: opts.cardKey || cardId || title,
        title,
        caption: `${f.label}${f.sub ? ' · ' + f.sub : ''}`,
        onJump: () => {
          safeScrollIntoView(card);
          card.classList.add('is-highlighted');
          setTimeout(() => card.classList.remove('is-highlighted'), 1100);
        },
      };
    };

    rerender = () => {
      stackEl.replaceChildren();
      rows.forEach((row) => {
        const rowEl = h('div', 'mem-row');
        const head = h('div', 'mem-row-head');
        head.appendChild(h('span', '', row.name));
        if (row.meta) head.appendChild(h('span', 'mem-row-meta', row.meta));
        rowEl.appendChild(head);

        const grid = h('div', 'mem-grid');
        grid.style.gridTemplateColumns = `repeat(${row.columns}, minmax(0, 1fr))`;
        row.fields.forEach((f) => {
          const toneClass = f.tone === 'mint' ? ' tone-mint' : f.tone === 'orange' ? ' tone-orange' : f.tone === 'rose' ? ' tone-rose' : f.tone === 'blue' ? ' tone-blue' : '';
          const cell = h('button', `mem-cell${toneClass}`);
          cell.type = 'button';
          cell.setAttribute('aria-pressed', String(f.id === activeFieldId));
          if (f.span > 1) cell.style.gridColumn = `span ${Math.min(f.span, row.columns)}`;
          cell.appendChild(h('strong', '', f.label));
          if (f.sub) cell.appendChild(h('small', '', f.sub));
          cell.onclick = () => {
            activeFieldId = f.id;
            uiState.memId = activeFieldId;
            emitState();
            rerender();
            notifyPinIfActive();
          };
          grid.appendChild(cell);
        });
        rowEl.appendChild(grid);
        stackEl.appendChild(rowEl);
      });

      const activeField = allFields.find((f) => f.id === activeFieldId) || allFields[0];
      inspector.classList.toggle('is-orange', activeField.tone === 'orange');
      inspectorBody.replaceChildren();
      const strong = h('strong', '', `${activeField.label}：`);
      inspectorBody.appendChild(strong);
      appendRichText(inspectorBody, activeField.detail);
    };

    card.__ugsVisualApply = (action) => {
      const target = action.focus || action.field || action.id;
      if (target && allFields.some((f) => f.id.toLowerCase() === target.toLowerCase())) {
        activeFieldId = allFields.find((f) => f.id.toLowerCase() === target.toLowerCase())!.id;
        uiState.memId = activeFieldId;
        emitState();
        rerender();
        notifyPinIfActive();
        return true;
      }
      return false;
    };
  }

  card.__ugsVisualSetTheme = (nextTheme) => {
    currentTheme = nextTheme === 'dark' ? 'dark' : 'paper';
    card.setAttribute('data-visual-theme', currentTheme);
    syncThemeButton();
    rerender();
  };
  card.__ugsVisualSyncPin = (nextPinned) => {
    pinned = nextPinned;
    if (pinBtn) pinBtn.setAttribute('aria-pressed', String(pinned));
  };

  rerender();
  return card;
}
// Moon End
