// Moon Begin: isolated, text-only chat surface. No UGS runtime or provider imports.
import { renderTemporaryChatMarkdown } from './markdown';
import { renderTemporaryChatVisual, TEMPORARY_CHAT_VISUAL_CSS } from './visuals';
import katexSource from 'katex/dist/katex.min.js?raw';
import { THINKING_LEVEL_DEFAULT_ID } from '@/lib/thinkingLevels';
import { DEFAULT_SHORTCUT_SETTINGS, describeShortcutBinding, normalizeShortcutKey } from '@/lib/keyboardShortcuts';
import { MAX_PREVIEW_ZOOM, MIN_PREVIEW_ZOOM, PREVIEW_ZOOM_STEP, wheelZoomSource } from '@/lib/wheelZoom';
import { clipboardMediaFiles } from '@/lib/clipboardMedia';

export const TEMPORARY_CHAT_SANDBOX = 'allow-scripts';
export const TEMPORARY_CHAT_PERMISSIONS = [
  'camera', 'microphone', 'geolocation', 'display-capture', 'clipboard-read',
  'clipboard-write', 'usb', 'serial', 'hid', 'bluetooth', 'local-fonts',
  'payment', 'publickey-credentials-get', 'publickey-credentials-create',
].map((permission) => `${permission} 'none'`).join('; ');

export function temporaryChatDocument({ fileTab = false, pasteImages = false, hostExpand = false }: { fileTab?: boolean; pasteImages?: boolean; hostExpand?: boolean } = {}): string {
  const nonce = crypto.randomUUID().replace(/-/g, '');
  const defaultSendShortcut = DEFAULT_SHORTCUT_SETTINGS['temporary-chat-send'];
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
*{box-sizing:border-box}html,body{height:100%;margin:0}body{display:flex;flex-direction:column;background:#131314;color:#e3e3e3;font:14px/1.6 system-ui,"Microsoft YaHei",sans-serif;padding:0 10px 10px;color-scheme:dark}
main{flex:1;min-height:0;overflow:auto;padding:16px 6px;scrollbar-width:thin;overflow-wrap:anywhere;container-type:inline-size;container-name:chat-stream}
main>*{zoom:var(--chat-zoom,1)}
h1{font-size:18px;font-weight:500;line-height:1.5;margin:0 0 7px}p{margin:0;color:#96969c;font-size:12px}
.composer{position:relative;flex-shrink:0;background:#202022;border:1px solid #303033;border-radius:20px;padding:12px 12px 8px}
.composer:focus-within{border-color:#56565d}
body.drop-active .composer{border-color:#a8c7fa;box-shadow:0 0 0 2px #a8c7fa33}
.composer-resize{position:absolute;z-index:1;top:-5px;left:14px;right:14px;height:11px;cursor:ns-resize;touch-action:none}.composer-resize:hover::after,.composer-resize:focus-visible::after{content:"";position:absolute;top:5px;left:0;right:0;border-top:2px solid #a8c7fa}.composer-resize:focus-visible{outline:2px solid #a8c7fa;outline-offset:2px}
.reference{display:flex;align-items:center;gap:7px;margin:0 0 10px;padding:6px 8px;border-radius:10px;background:#303137;color:#cbd9f4;font-size:11px;line-height:1.4}.reference[hidden]{display:none}.reference-label{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.reference button{width:22px;height:22px;font-size:17px}
.composer textarea{display:block;resize:none;width:100%;height:64px;max-height:128px;max-height:min(128px,40vh);min-height:64px;padding:0;border:0;outline:0;background:none;color:#ececef;font:calc(14px * var(--chat-zoom,1))/1.7 system-ui,"Microsoft YaHei",sans-serif;scrollbar-width:thin}
.composer textarea::placeholder{color:#a0a0a6}
.prompt-suggestions{display:flex;flex-direction:row;flex-wrap:wrap;align-items:center;gap:4px 6px;flex-shrink:0;min-width:0;margin:0 0 6px;padding:0;zoom:var(--chat-zoom,1)}
.prompt-suggestions[hidden]{display:none}
.prompt-suggestion{display:inline-flex;flex-direction:row;align-items:center;justify-content:flex-start;gap:4px;flex:0 1 auto;min-width:0;width:auto;max-width:100%;height:auto;padding:3px 8px;border-radius:999px;font-size:11px;line-height:1.35;color:#9a9aa3;text-align:left;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.05);overflow:hidden}
.prompt-suggestion:hover{background:rgba(255,255,255,.07);color:#c8c8d0;border-color:rgba(255,255,255,.1)}
.prompt-suggestion:focus-visible{outline:1px solid #8fa8cc;outline-offset:-1px}
.prompt-suggestion-icon{display:grid;place-items:center;flex-shrink:0;width:12px;height:12px;color:#8692a6}
.prompt-suggestion-icon svg{width:12px;height:12px}
.prompt-suggestion:nth-child(2) .prompt-suggestion-icon{color:#928aa8}
.prompt-suggestion:nth-child(3) .prompt-suggestion-icon{color:#7f9c8a}
.prompt-suggestion-text{min-width:0;flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.composer-actions{display:flex;align-items:center;justify-content:flex-end;gap:6px;margin-top:6px}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
button{display:grid;place-items:center;flex-shrink:0;width:28px;height:28px;padding:0;font:inherit;border:0;border-radius:50%;cursor:pointer;color:#b8b8bf;background:transparent}
button:hover{background:#36363a;color:#eee}button:focus-visible{outline:2px solid #a8c7fa;outline-offset:2px}
button:disabled{color:#828289;background:#303034;cursor:not-allowed}button[hidden],.count[hidden]{display:none}
svg{display:block;width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.count{font-size:10px;color:#a3a3aa;font-variant-numeric:tabular-nums}
.models{display:flex;align-items:center;gap:4px;margin-right:auto;min-width:0;position:relative}
.models #refresh{width:24px;height:24px;font-size:15px}
.models .picker-trigger{display:flex;align-items:center;gap:5px;width:auto;min-width:0;height:28px;padding:0 6px;border-radius:6px;font-size:11px;white-space:nowrap;flex-shrink:1}
.models #channel-picker{flex-shrink:0;max-width:42%}
.picker-trigger span{overflow:hidden;text-overflow:ellipsis}.picker-trigger small{color:#a5a7b0;font-size:10px}.picker-trigger::after{content:'⌄';color:#a5a7b0}
.picker-menu{position:absolute;z-index:4;left:0;bottom:calc(100% + 6px);display:flex;flex-direction:column;width:min(290px,calc(100vw - 46px));max-height:min(320px,51vh);padding:4px;border:1px solid #424247;border-radius:8px;background:#232326;box-shadow:0 8px 24px #0009}
.picker-menu[hidden],.picker-menu [hidden]{display:none}.picker-search{width:100%;padding:6px 8px;margin-bottom:4px;border:0;border-bottom:1px solid #424247;background:transparent;color:#eee;font:inherit;font-size:12px;outline-offset:-1px}
.picker-results{min-height:0;overflow:auto;scrollbar-width:thin}.picker-group{padding:6px 8px 3px;color:#8e8e96;font-size:10px;font-weight:600;letter-spacing:.03em;text-transform:uppercase}.picker-group:not(:first-child){margin-top:4px;border-top:1px solid #35353a}.picker-row{display:flex;align-items:center;gap:2px}.picker-menu button{height:28px;border-radius:5px;font-size:12px}.picker-menu .picker-choice,.picker-menu .picker-back{display:block;width:100%;min-width:0;padding:0 8px;overflow:hidden;text-align:left;text-overflow:ellipsis;white-space:nowrap}.picker-menu .picker-choice{flex:1}.picker-choice[aria-pressed=true]{background:#34383f;color:#eee}.picker-menu .picker-next{font-size:17px}.picker-empty{padding:5px 8px}
.picker-menu .picker-back[hidden]{display:none}
.session-toolbar{display:flex;align-items:center;gap:5px;position:relative;flex-shrink:0;padding:0 0 4px}.session-toolbar .session-toggle{display:flex;width:auto;gap:5px;padding:0 8px;border-radius:8px;font-size:12px}.session-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#96969c;font-size:11px}.session-toolbar .session-new{font-size:20px}.session-menu{position:absolute;z-index:3;top:32px;left:0;right:0;max-height:min(300px,55vh);overflow:auto;padding:5px;background:#232326;border:1px solid #424247;border-radius:10px;box-shadow:0 8px 24px #0009}.session-menu[hidden]{display:none}.session-row{display:flex;align-items:center;gap:2px;border-radius:7px}.session-row[data-active=true]{background:#34383f}.session-row .session-open{display:block;flex:1;width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left;padding:0 8px;border-radius:7px;font-size:12px}.session-row .session-delete{width:26px;font-size:17px}.session-row .session-confirm,.session-row .session-cancel{width:auto;padding:0 6px;border-radius:6px;font-size:11px}.session-confirm{color:#f2aaa5}
.zoom-controls{display:flex;flex-shrink:0;align-items:center;gap:4px;padding-left:5px;border-left:1px solid #303033;color:#b8b8bf;font-size:12px}
.zoom-controls button{width:24px;height:24px;border-radius:4px}.zoom-controls button:disabled{background:transparent;color:inherit;opacity:.4;cursor:default}
.zoom-controls svg{width:13px;height:13px;stroke-width:2}.zoom-controls output{width:40px;text-align:center;font-variant-numeric:tabular-nums}
.message{white-space:pre-wrap;font-size:14px;line-height:1.75}.user{margin:0 0 14px 28px;background:#29292d;border-radius:14px 14px 3px 14px;padding:10px 14px}.assistant{margin:0 0 4px;padding:0 4px}.turn{margin-bottom:22px}.turn-progress{display:flex;align-items:center;gap:7px;margin:4px 4px 2px;color:#9ea3b0;font-size:12px;line-height:1.5}.turn-progress-dot{width:6px;height:6px;border-radius:50%;background:#a8c7fa;flex-shrink:0;animation:turn-pulse 1.2s ease-in-out infinite}@keyframes turn-pulse{0%,100%{opacity:.35;transform:scale(.85)}50%{opacity:1;transform:scale(1)}}.turn-actions{display:flex;gap:8px;align-items:center}.turn-actions button{display:inline-block;width:auto;height:24px;border-radius:6px;font-size:11px;padding:0 6px;color:#a3a3aa}.error{color:#e5a9a5;font-size:11px;white-space:pre-wrap;margin:6px 4px}.stopped{color:#96969c;font-size:11px}.global-error{flex-shrink:0;max-height:60px;overflow:auto}.send:not(:disabled){background:#a8c7fa;color:#15243e}
.assistant{white-space:normal}.assistant>:first-child{margin-top:0}.assistant>:last-child{margin-bottom:0}.assistant p,.assistant ul,.assistant ol,.assistant pre,.assistant blockquote,.assistant .table{margin:0 0 12px}.assistant h1,.assistant h2,.assistant h3,.assistant h4,.assistant h5,.assistant h6{color:#ececef;font-weight:600;line-height:1.45;margin:18px 0 8px}.assistant h1{font-size:18px}.assistant h2{font-size:16px}.assistant h3{font-size:15px}.assistant h4,.assistant h5,.assistant h6{font-size:14px}.assistant ul,.assistant ol{padding-left:24px}.assistant ul ul,.assistant ul ol,.assistant ol ul,.assistant ol ol{list-style-type:circle}.assistant li{margin:6px 0}.assistant li>ul,.assistant li>ol,.assistant li>p{margin:6px 0}.assistant strong{color:#fff;font-weight:600}.assistant code{font:12.5px/1.5 Consolas,"Cascadia Mono",monospace;background:#303134;border-radius:6px;padding:1.5px 5px}.assistant pre{background:#1d1d20;border:1px solid #303033;border-radius:8px;padding:10px 12px;overflow:auto;white-space:pre}.assistant pre code{background:none;padding:0}.assistant blockquote{border-left:3px solid #44444a;padding-left:12px;color:#b4b4ba}.assistant hr{border:0;border-top:1px solid #333337;margin:16px 0}.assistant .table{overflow:auto}.assistant table{border-collapse:collapse;font-size:13px}.assistant th,.assistant td{border:1px solid #3a3a3f;padding:5px 9px;text-align:left}.assistant th{background:#232326}.assistant .link{color:#a8c7fa;text-decoration:underline}.assistant a.link{cursor:pointer}
.assistant math{font-family:"Cambria Math","STIX Two Math",math}.assistant .math-display{display:block;overflow-x:auto;overflow-y:hidden;margin:8px 0}.assistant .math-display math{min-width:100%}
.visual-toggle{display:inline-flex;align-items:center;gap:4px;width:auto;height:26px;padding:0 9px;border-radius:99px;border:1px solid #353740;background:#1b1d22;color:#a0a6b3;font-size:11px;font-weight:600;white-space:nowrap;transition:border-color .15s,background-color .15s,color .15s}
.visual-toggle:hover{border-color:#535868;color:#e5e7eb;background:#262932}
.visual-toggle[aria-pressed="true"]{background:#192c46;border-color:#2e5c96;color:#93c5fd}
.visual-modal-bar{display:flex;align-items:center;justify-content:flex-end;margin-bottom:8px}
.visual-modal-close{border:1px solid #3c4252;background:#1e222b;color:#e2e8f0;font-size:12px;font-weight:600;padding:4px 12px;height:28px;border-radius:99px;width:auto}
.visual-modal-close:hover{border-color:#3b9eff;color:#fff;background:#252c38}
${TEMPORARY_CHAT_VISUAL_CSS}
</style></head><body>
<div class="session-toolbar">
  <button class="session-toggle" type="button" aria-label="会话列表" aria-expanded="false">☰ 会话</button>
  <span class="session-title"></span>
  <button class="session-new" type="button" aria-label="新建会话" title="新建会话">＋</button>
  <div class="zoom-controls" role="group" aria-label="随手聊缩放" title="按住 Ctrl 并滚动鼠标滚轮缩放">
    <button id="zoom-out" type="button" aria-label="缩小" title="缩小"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg></button>
    <output id="zoom-percent" aria-label="缩放比例">100%</output>
    <button id="zoom-in" type="button" aria-label="放大" title="放大"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m-7-7v14"/></svg></button>
    <button id="zoom-reset" type="button" aria-label="重置缩放" title="重置缩放"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5"/></svg></button>
  </div>
  <div class="session-menu" aria-label="随手聊会话列表" hidden></div>
</div>
<div class="pinned-visual-dock" hidden></div>
<main role="log" aria-label="临时聊天信息流"><h1>有什么想聊的？</h1><p>${fileTab ? '当前文件的会话会保存在本地。' : '当前内容的会话会保存在本地。'}</p></main>
<div class="global-error error" role="alert" hidden></div>
<div class="storage-error error" role="alert" hidden></div>
<div class="prompt-suggestions" role="group" aria-label="输入推荐" hidden></div>
<div class="composer">
  <div class="composer-resize" role="separator" aria-label="拖动调整输入框高度" aria-orientation="horizontal" aria-valuemin="64" aria-valuenow="64" tabindex="0" title="拖动调整输入框高度"></div>
  <div class="reference" hidden><span aria-hidden="true">✦</span><span class="reference-label"></span><button id="remove-reference" type="button" aria-label="移除引用" title="移除引用">×</button></div>
  <textarea aria-label="临时聊天输入" aria-describedby="connection-status" maxlength="20000" placeholder="输入问题…"></textarea>
  <div class="paste-error error" role="status" hidden></div>
  <span id="connection-status" class="sr-only" role="status">正在读取渠道…</span>
  <div class="composer-actions">
    <div class="models">
      <button id="channel-picker" class="picker-trigger" type="button" aria-label="渠道" aria-controls="picker-menu" aria-expanded="false" disabled>✦ <span>渠道</span></button>
      <button id="model-picker" class="picker-trigger" type="button" aria-label="模型和思考深度" aria-controls="picker-menu" aria-expanded="false" disabled>◇ <span>模型</span><small hidden></small></button>
      <button id="refresh" type="button" title="刷新渠道" aria-label="刷新渠道">↻</button>
      <div id="picker-menu" class="picker-menu" role="group" aria-label="渠道和模型选项" hidden>
        <input class="picker-search" type="search" aria-label="搜索" autocomplete="off" spellcheck="false">
        <button class="picker-back" type="button" hidden>‹ 思考深度</button>
        <div class="picker-results"></div>
      </div>
    </div>
    <button id="visual-toggle" class="visual-toggle" type="button" aria-pressed="true" title="交互式图解优先：开启后回答复杂流程、参数、对比时自动附带可交互图解">✦ 图解</button>
    <span class="count" aria-live="polite" hidden></span>
    <button id="send" class="send" type="button" aria-label="发送" disabled title="发送（${describeShortcutBinding(defaultSendShortcut)}）"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6"/></svg></button>
  </div>
</div>
<div class="visual-modal" role="dialog" aria-modal="true" aria-label="横向展开图卡" hidden><div class="visual-modal-shell"><div class="visual-modal-bar"><button class="visual-modal-close" type="button">✕ 关闭</button></div><div class="visual-modal-body"></div></div></div>
<script nonce="${nonce}">
const temporaryKatex=(()=>{const module={exports:{}};const exports=module.exports;${katexSource};return module.exports;})();
const input=document.querySelector('textarea');
const resizeHandle=document.querySelector('.composer-resize');
const count=document.querySelector('.count');
const send=document.querySelector('#send');
const main=document.querySelector('main');
const suggestionsBox=document.querySelector('.prompt-suggestions');
const channelPicker=document.querySelector('#channel-picker');
const modelPicker=document.querySelector('#model-picker');
const pickerMenu=document.querySelector('#picker-menu');
const pickerSearch=document.querySelector('.picker-search');
const pickerBack=document.querySelector('.picker-back');
const pickerResults=document.querySelector('.picker-results');
const defaultLevel=${JSON.stringify(THINKING_LEVEL_DEFAULT_ID)};
const status=document.querySelector('#connection-status');
const sessionToggle=document.querySelector('.session-toggle');
const sessionMenu=document.querySelector('.session-menu');
const sessionTitle=document.querySelector('.session-title');
const pinnedDock=document.querySelector('.pinned-visual-dock');
const visualModal=document.querySelector('.visual-modal');
const visualModalBody=document.querySelector('.visual-modal-body');
const visualModalClose=document.querySelector('.visual-modal-close');
const visualToggle=document.querySelector('#visual-toggle');
const hostExpand=${hostExpand ? 'true' : 'false'};
const visualUiStates=new Map();
let visualTheme='paper';
let pinnedCardKey='';
document.documentElement.setAttribute('data-visual-theme',visualTheme);
const drafts=new Map();
const readClipboardImages=${pasteImages ? clipboardMediaFiles.toString() : 'null'};
const pendingPastes=new Map();
const pasteErrors=new Map();
const pasteStatus=document.querySelector('.paste-error');
let pasteId=0;
let confirmDelete='';
let state={models:[],selected:-1,turns:[],busy:false,status:'正在读取渠道…',error:'',sessions:[],sessionId:'',storageError:''};
let sendShortcut=${JSON.stringify(defaultSendShortcut)};
let sendShortcutLabel=${JSON.stringify(describeShortcutBinding(defaultSendShortcut))};
const normalizeShortcutKey=${normalizeShortcutKey.toString()};
let sentDraft=null;
let visibleScroll=0;
let pendingScroll=null;
let wasHidden=false;
let openPicker=null;
let thinkingModel=null;
let pickerSignature='';
let renderedTurns=[];
let showingEmpty=true;
const post=(type,extra={})=>parent.postMessage({scope:'ugs-temporary-chat',type,...extra},'*');
function restoreScroll(){
  if(!main.clientHeight){wasHidden=true;return;}
  if(pendingScroll!==null){main.scrollTop=pendingScroll==='bottom'?main.scrollHeight:pendingScroll;pendingScroll=null;}
  else if(wasHidden)main.scrollTop=visibleScroll;
  visibleScroll=main.scrollTop;wasHidden=false;
}
function updateStatus(){status.textContent=state.status;}
function updateSendTitle(){send.title=state.busy?'停止生成':'发送（'+sendShortcutLabel+'）';}
let preferredInputHeight=null;
let resizeDrag=null;
function inputMaxHeight(){const overflow=Math.max(0,document.body.scrollHeight-document.documentElement.clientHeight);return Math.max(64,input.getBoundingClientRect().height+main.getBoundingClientRect().height-80-overflow);}
function fitInput(){
  if(preferredInputHeight===null){input.style.maxHeight='';input.style.height='64px';input.style.height=input.scrollHeight+'px';}
  else if(input.getClientRects().length){input.style.maxHeight='none';input.style.height=Math.min(preferredInputHeight,inputMaxHeight())+'px';}
  if(input.getClientRects().length){resizeHandle.setAttribute('aria-valuenow',String(Math.round(input.getBoundingClientRect().height)));resizeHandle.setAttribute('aria-valuemax',String(Math.round(inputMaxHeight())));}
}
const zoomFromWheel=${wheelZoomSource};
const zoomOut=document.querySelector('#zoom-out');
const zoomIn=document.querySelector('#zoom-in');
const zoomPercent=document.querySelector('#zoom-percent');
let zoom=1;
function applyZoom(value){
  const nextZoom=Math.min(${MAX_PREVIEW_ZOOM},Math.max(${MIN_PREVIEW_ZOOM},value));
  if(nextZoom===zoom)return;
  const maxScroll=main.scrollHeight-main.clientHeight;
  const atBottom=maxScroll>0&&maxScroll-main.scrollTop<=2;
  zoom=nextZoom;
  document.documentElement.style.setProperty('--chat-zoom',String(zoom));
  zoomPercent.value=Math.round(zoom*100)+'%';
  zoomOut.disabled=zoom<=${MIN_PREVIEW_ZOOM};
  zoomIn.disabled=zoom>=${MAX_PREVIEW_ZOOM};
  fitInput();
  if(atBottom)main.scrollTop=main.scrollHeight;
}
zoomOut.addEventListener('click',()=>applyZoom(zoom/${PREVIEW_ZOOM_STEP}));
zoomIn.addEventListener('click',()=>applyZoom(zoom*${PREVIEW_ZOOM_STEP}));
document.querySelector('#zoom-reset').addEventListener('click',()=>applyZoom(1));
document.addEventListener('wheel',event=>{
  if(!event.ctrlKey)return;
  event.preventDefault();
  applyZoom(zoomFromWheel(zoom,event.deltaY,event.deltaMode,window.innerHeight));
},{capture:true,passive:false});
function resizeInput(height){preferredInputHeight=Math.max(64,Math.min(height,inputMaxHeight()));fitInput();}
resizeHandle.addEventListener('pointerdown',event=>{
  if(event.button!==0||resizeDrag)return;
  event.preventDefault();
  resizeDrag={pointerId:event.pointerId,startY:event.clientY,startHeight:input.getBoundingClientRect().height,previous:preferredInputHeight};
  resizeHandle.setPointerCapture(event.pointerId);
});
resizeHandle.addEventListener('pointermove',event=>{if(resizeDrag&&event.pointerId===resizeDrag.pointerId)resizeInput(resizeDrag.startHeight+resizeDrag.startY-event.clientY);});
resizeHandle.addEventListener('pointerup',event=>{if(resizeDrag&&event.pointerId===resizeDrag.pointerId)resizeDrag=null;});
function cancelResize(event){if(resizeDrag&&event.pointerId===resizeDrag.pointerId){preferredInputHeight=resizeDrag.previous;resizeDrag=null;fitInput();}}
resizeHandle.addEventListener('pointercancel',cancelResize);
resizeHandle.addEventListener('lostpointercapture',cancelResize);
resizeHandle.addEventListener('keydown',event=>{
  if(event.key!=='ArrowUp'&&event.key!=='ArrowDown')return;
  event.preventDefault();resizeInput(input.getBoundingClientRect().height+(event.key==='ArrowUp'?1:-1)*(event.shiftKey?50:10));
});
function canSend(pasting){return !pasting&&!state.historyLoading&&state.models[state.selected]&&input.value.trim()&&(!state.reference||state.reference.status==='ready');}
function isPasting(){return Array.from(pendingPastes.values()).some(paste=>paste.sessionId===state.sessionId);}
function updateDraft(){
  const pasting=isPasting();
  pasteStatus.textContent=pasteErrors.get(state.sessionId)||(pasting?'正在保存截图…':'');
  pasteStatus.hidden=!pasteStatus.textContent;
  count.hidden=input.value.length<18000;
  count.textContent=count.hidden?'':input.value.length+' / 20000';
  send.disabled=!state.busy&&!canSend(pasting);
  fitInput();
}
function submit(){if(state.busy){post('stop');return;}if(!canSend(isPasting()))return;sentDraft=input.value;post('send',{text:input.value});}
function finishPaste({id,paths,error}){
  const paste=pendingPastes.get(id);
  if(!paste)return;
  pendingPastes.delete(id);
  const {sessionId,value,start,end}=paste;
  const current=sessionId===state.sessionId;
  if(!current&&!drafts.has(sessionId))return;
  const draft=current?input.value:drafts.get(sessionId);
  if(paths.length){
    const unchanged=draft===value;
    const from=unchanged?start:current?input.selectionStart:draft.length;
    const to=unchanged?end:from;
    const insert=paths.map(path=>'\x60'+path+'\x60').join('\\n');
    if(draft.length-(to-from)+insert.length>input.maxLength){error='截图已保存，输入长度不足以插入路径。';}
    else if(current){input.setRangeText(insert,from,to,'end');}
    else{drafts.set(sessionId,draft.slice(0,from)+insert+draft.slice(to));}
  }
  if(error)pasteErrors.set(sessionId,error);
  if(current)updateDraft();
}
function insertDroppedPaths(paths){
  if(!state.sessionId||state.historyLoading)return;
  if(!Array.isArray(paths))return;
  const unique=[...new Set(paths.map(path=>typeof path==='string'?path.trim():'').filter(Boolean))];
  if(!unique.length)return;
  const start=input.selectionStart,end=input.selectionEnd;
  const insert=unique.map(path=>'\x60'+path+'\x60').join('\\n');
  if(input.value.length-(end-start)+insert.length>input.maxLength){
    pasteErrors.set(state.sessionId,'拖动过来的路径过长，输入框放不下。');
    updateDraft();return;
  }
  input.setRangeText(insert,start,end,'end');
  pasteErrors.delete(state.sessionId);
  updateDraft();
  input.focus();
  post('paths-dropped',{paths:unique});
}
function textNode(tag,className,text){const node=document.createElement(tag);node.className=className;node.textContent=text;return node;}
function channelLabel(model){return model.providerName||model.label.split(' · ')[0];}
function thinkingOptions(index){return state.showThinking?state.thinkingOptions?.[index]||[]:[];}
function closePicker(restoreFocus=false){
  const trigger=openPicker;
  openPicker=null;thinkingModel=null;pickerMenu.hidden=true;pickerSignature='';
  trigger?.setAttribute('aria-expanded','false');
  if(restoreFocus)trigger?.focus();
}
function pickerChoice(label,selected,action){
  const button=textNode('button','picker-choice',label);button.type='button';button.title=label;
  button.setAttribute('aria-pressed',String(selected));button.onclick=()=>{action();closePicker(true);};
  return button;
}
function chooseModel(model,level){post('select',{providerId:model.providerId,model:model.model,level});}
function renderPicker(){
  if(!openPicker)return;
  const selected=state.models[state.selected];
  const channels=openPicker===channelPicker;
  const query=pickerSearch.value.trim().toLowerCase();
  const index=thinkingModel?state.models.findIndex(model=>model.providerId===thinkingModel.providerId&&model.model===thinkingModel.model):-1;
  const levels=thinkingOptions(index);
  if(!levels.length)thinkingModel=null;
  const signature=JSON.stringify([channels,query,state.models,state.selected,state.thinkingLevel,state.showThinking,state.thinkingOptions,index]);
  if(signature===pickerSignature)return;
  pickerSignature=signature;
  pickerResults.replaceChildren();
  pickerSearch.hidden=!!thinkingModel;pickerBack.hidden=!thinkingModel;
  if(thinkingModel){
    const model=thinkingModel;
    pickerBack.title=model.model;
    for(const {id,label} of [{id:defaultLevel,label:'默认（不指定）'},...levels]){
      pickerResults.append(pickerChoice(label,index===state.selected&&id===(state.thinkingLevel||defaultLevel),()=>chooseModel(model,id)));
    }
  }else if(channels){
    const entries=new Map();
    for(const model of state.models){if(!entries.has(model.providerId))entries.set(model.providerId,{label:channelLabel(model),group:model.group||''});}
    let lastGroup='';
    for(const [id,{label,group}] of entries){
      if(!label.toLowerCase().includes(query)&&!group.toLowerCase().includes(query))continue;
      if(group&&group!==lastGroup){pickerResults.append(textNode('div','picker-group',group));lastGroup=group;}
      pickerResults.append(pickerChoice(label,id===selected?.providerId,()=>post('select-provider',{providerId:id})));
    }
  }else{
    state.models.forEach((model,i)=>{
      if(model.providerId!==selected?.providerId||!model.model.toLowerCase().includes(query))return;
      const row=textNode('div','picker-row','');
      row.append(pickerChoice(model.model,i===state.selected,()=>chooseModel(model)));
      if(thinkingOptions(i).length){
        const next=textNode('button','picker-next','›');next.type='button';
        next.title='思考深度';next.setAttribute('aria-label',model.model+' 的思考深度');
        next.onclick=()=>{thinkingModel=model;renderPicker();pickerBack.focus();};row.append(next);
      }
      pickerResults.append(row);
    });
  }
  if(!pickerResults.childElementCount)pickerResults.append(textNode('p','picker-empty','没有匹配项'));
}
function renderPickers(){
  const selected=state.models[state.selected];
  channelPicker.disabled=state.busy||!state.models.length;
  modelPicker.disabled=state.busy||!selected;
  const channelText=selected?channelLabel(selected):'选择渠道';
  channelPicker.querySelector('span').textContent=channelText;channelPicker.title=channelText;
  modelPicker.querySelector('span').textContent=selected?.model||'模型';modelPicker.title=selected?.model||'模型和思考深度';
  const level=thinkingOptions(state.selected).find(option=>option.id===state.thinkingLevel);
  const badge=modelPicker.querySelector('small');badge.hidden=!level;badge.textContent=level?.label||'';
  if(openPicker?.disabled)closePicker();
  else renderPicker();
}
const renderVisual=${renderTemporaryChatVisual.toString()};
function applyVisualTheme(next){
  visualTheme=next==='dark'?'dark':'paper';
  document.documentElement.setAttribute('data-visual-theme',visualTheme);
  document.querySelectorAll('.visual-card').forEach(card=>card.__ugsVisualSetTheme?.(visualTheme));
}
function toggleVisualTheme(){
  const next=visualTheme==='paper'?'dark':'paper';
  applyVisualTheme(next);
  post('set-visual-theme',{theme:next});
}
function clearPinnedDock(){
  pinnedCardKey='';
  pinnedDock.hidden=true;
  pinnedDock.replaceChildren();
  document.querySelectorAll('.visual-card').forEach(card=>card.__ugsVisualSyncPin?.(false));
}
function renderPinnedDock(info){
  if(!info){clearPinnedDock();return;}
  pinnedCardKey=info.cardKey;
  pinnedDock.replaceChildren();
  const head=textNode('div','pinned-visual-head','');
  head.append(textNode('span','','📌'),textNode('span','pinned-visual-title',info.title));
  if(info.onJump){
    const jump=textNode('button','pinned-visual-btn','定位');jump.type='button';jump.onclick=info.onJump;
    head.append(jump);
  }
  const unpin=textNode('button','pinned-visual-btn','取消置顶');unpin.type='button';unpin.onclick=clearPinnedDock;
  head.append(unpin);
  pinnedDock.append(head);
  if((info.pills&&info.pills.length)||info.caption){
    const ctrl=textNode('div','pinned-visual-controls','');
    if(info.pills&&info.pills.length){
      const group=textNode('div','vc-pill-group','');
      info.pills.forEach(item=>{
        const btn=textNode('button','vc-pill',item.label);btn.type='button';
        btn.setAttribute('aria-pressed',String(item.active));
        btn.onclick=item.onSelect;
        group.append(btn);
      });
      ctrl.append(group);
    }
    if(info.caption)ctrl.append(textNode('span','vc-caption',info.caption));
    pinnedDock.append(ctrl);
  }
  pinnedDock.hidden=false;
}
function closeVisualModal(){visualModal.hidden=true;visualModalBody.replaceChildren();}
function openVisualModal(raw,uiState){
  if(hostExpand){post('expand-visual',{raw,uiState,theme:visualTheme});return;}
  visualModalBody.replaceChildren();
  const node=renderVisual(document,raw,{closed:true,theme:visualTheme,landscape:true,uiState:uiState||undefined,onToggleTheme:toggleVisualTheme});
  if(!node)return;
  visualModalBody.append(node);
  visualModal.hidden=false;
}
const renderMarkdown=${renderTemporaryChatMarkdown.toString()};
function markdownNode(className,text,turnIndex=0,streaming=false){
  const node=document.createElement('div');node.className=className;
  let cardIdx=0;
  const renderFence=(lang,code,closed)=>{
    if(lang.toLowerCase()!=='ugs-visual')return null;
    const cardKey=(state.sessionId||'default')+':'+turnIndex+':'+(cardIdx++);
    let cardNode=null;
    cardNode=renderVisual(document,code,{
      closed,
      streaming,
      theme:visualTheme,
      cardKey,
      uiState:visualUiStates.get(cardKey),
      isPinned:pinnedCardKey===cardKey,
      onStateChange:next=>{visualUiStates.set(cardKey,next);},
      onPinChange:(nextPinned,info)=>{
        if(nextPinned&&info){
          document.querySelectorAll('.visual-card').forEach(c=>{if(c!==cardNode)c.__ugsVisualSyncPin?.(false);});
          renderPinnedDock(info);
        }else if(pinnedCardKey===cardKey){clearPinnedDock();}
      },
      onExpand:(raw,st)=>openVisualModal(raw,st),
      onToggleTheme:toggleVisualTheme,
    });
    return cardNode;
  };
  try{node.append(renderMarkdown(document,text,(target,formula,display)=>temporaryKatex.render(formula,target,{output:'mathml',displayMode:display,throwOnError:false,trust:false}),renderFence));}catch{node.textContent=text;node.style.whiteSpace='pre-wrap';}
  return node;
}
function copy(text,button){const field=document.createElement('textarea');field.value=text;field.style.cssText='position:fixed;left:-9999px';document.body.append(field);field.select();try{button.textContent=document.execCommand('copy')?'已复制':'复制失败';}catch{button.textContent='复制失败';}field.remove();input.focus();}
function closeSessions(){sessionMenu.hidden=true;sessionToggle.setAttribute('aria-expanded','false');confirmDelete='';}
function renderSessions(){
  const signature=JSON.stringify([state.sessions,state.sessionId,confirmDelete]);
  if(sessionMenu.dataset.signature===signature)return;
  sessionMenu.dataset.signature=signature;sessionMenu.replaceChildren();
  state.sessions.forEach(session=>{
    const row=textNode('div','session-row','');row.dataset.active=String(session.id===state.sessionId);
    const open=textNode('button','session-open',session.title);open.type='button';open.title=session.title;open.setAttribute('aria-label','打开会话：'+session.title);
    open.onclick=()=>{post('select-session',{id:session.id});closeSessions();};row.append(open);
    if(confirmDelete===session.id){
      const yes=textNode('button','session-confirm','确认删除');yes.type='button';yes.onclick=()=>{post('delete-session',{id:session.id});confirmDelete='';};
      const no=textNode('button','session-cancel','取消');no.type='button';no.onclick=()=>{confirmDelete='';renderSessions();};row.append(yes,no);
    }else{
      const remove=textNode('button','session-delete','×');remove.type='button';remove.title='删除会话';remove.setAttribute('aria-label','删除会话：'+session.title);
      remove.onclick=()=>{confirmDelete=session.id;renderSessions();};row.append(remove);
    }
    sessionMenu.append(row);
  });
  sessionTitle.textContent=state.sessions.find(session=>session.id===state.sessionId)?.title||'新会话';
  sessionTitle.title=sessionTitle.textContent;
}
function progressNode(text){
  const row=textNode('div','turn-progress','');
  row.setAttribute('role','status');
  const dot=textNode('span','turn-progress-dot','');
  dot.setAttribute('aria-hidden','true');
  row.append(dot,textNode('span','',text));
  return row;
}
function buildTurnNode(turn,index,total){
  const block=textNode('section','turn','');
  block.append(textNode('div','message user',turn.user));
  if(turn.assistant)block.append(markdownNode('message assistant',turn.assistant,index,turn.status==='running'));
  if(turn.status==='running')block.append(progressNode(turn.progress||(turn.assistant?'正在回复…':'正在思考…')));
  if(turn.status==='error')block.append(textNode('div','error',turn.error?'回答失败：'+turn.error:'回答失败'));
  const actions=textNode('div','turn-actions','');
  if(turn.assistant&&turn.status!=='running'){const button=textNode('button','','复制');button.setAttribute('aria-label','复制回答 '+(index+1));button.onclick=()=>copy(turn.assistant,button);actions.append(button);}
  if(turn.status==='stopped')actions.append(textNode('span','stopped','已停止'));
  if(index===total-1&&!state.busy&&(turn.status==='error'||turn.status==='stopped')){const button=textNode('button','','重试');button.setAttribute('aria-label','重试');button.onclick=()=>post('retry');actions.append(button);}
  block.append(actions);
  return block;
}
function turnKey(turn,index,total){
  const canRetry=index===total-1&&!state.busy&&(turn.status==='error'||turn.status==='stopped');
  return JSON.stringify([turn.user,turn.assistant,turn.status,turn.error||'',turn.progress||'',canRetry]);
}
const suggestionIcons=[
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/></svg>',
  '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18"/></svg>',
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.7.6 1 1.5 1 2.5h6c0-1 .3-1.9 1-2.5A6 6 0 0 0 12 3z"/></svg>',
];
function renderSuggestions(){
  const items=(Array.isArray(state.recommendations)?state.recommendations:[]).filter(item=>typeof item==='string'&&item.trim()).slice(0,3);
  const show=!state.historyLoading&&input.value.trim()===''&&items.length>0;
  suggestionsBox.hidden=!show;
  if(!show){if(suggestionsBox.dataset.signature!==''){suggestionsBox.replaceChildren();suggestionsBox.dataset.signature='';}return;}
  const signature=JSON.stringify(items);
  if(suggestionsBox.dataset.signature===signature)return;
  suggestionsBox.dataset.signature=signature;
  suggestionsBox.replaceChildren();
  items.forEach((text,index)=>{
    const button=document.createElement('button');
    button.type='button';button.className='prompt-suggestion';button.title=text;button.setAttribute('aria-label','填入推荐输入：'+text);
    const icon=document.createElement('span');icon.className='prompt-suggestion-icon';icon.setAttribute('aria-hidden','true');icon.innerHTML=suggestionIcons[index%suggestionIcons.length];
    button.append(icon,textNode('span','prompt-suggestion-text',text));
    button.onclick=()=>{
      input.value=text;
      input.focus();
      input.setSelectionRange(input.value.length,input.value.length);
      updateDraft();
      renderSuggestions();
    };
    suggestionsBox.append(button);
  });
}
function render(sessionChanged=false){
  const visible=main.clientHeight>0&&!wasHidden;
  const nearBottom=visible&&main.scrollHeight-main.scrollTop-main.clientHeight<64;
  const previousScroll=visible?main.scrollTop:visibleScroll;
  const nextScroll=sessionChanged?(typeof state.scrollTop==='number'?state.scrollTop:'bottom'):(pendingScroll!==null?pendingScroll:nearBottom?'bottom':previousScroll);
  if(sessionChanged){clearPinnedDock();closeVisualModal();}
  if(state.visualTheme&&state.visualTheme!==visualTheme)applyVisualTheme(state.visualTheme);
  visualToggle.setAttribute('aria-pressed',String(state.interactiveVisuals!==false));
  visualToggle.disabled=!!state.historyLoading;
  if(state.turns.length){
    if(sessionChanged||showingEmpty){main.replaceChildren();renderedTurns=[];showingEmpty=false;}
    const total=state.turns.length;
    for(let index=0;index<total;index++){
      const turn=state.turns[index];
      const key=turnKey(turn,index,total);
      const existing=renderedTurns[index];
      if(existing&&existing.key===key)continue;
      const block=buildTurnNode(turn,index,total);
      if(existing){existing.node.replaceWith(block);renderedTurns[index]={key,node:block};}
      else{main.append(block);renderedTurns.push({key,node:block});}
    }
    while(renderedTurns.length>total){renderedTurns.pop().node.remove();}
  }else{
    if(!showingEmpty||sessionChanged){main.replaceChildren(textNode('h1','','有什么想聊的？'),textNode('p','',${JSON.stringify(fileTab ? '当前文件的会话会保存在本地。' : '当前内容的会话会保存在本地。')}));renderedTurns=[];showingEmpty=true;}
  }
  renderPickers();
  document.querySelector('#refresh').disabled=state.busy;
  const error=document.querySelector('.global-error');error.textContent=state.error;error.hidden=!state.error;
  const storageError=document.querySelector('.storage-error');storageError.textContent=state.storageError;storageError.hidden=!state.storageError;
  const reference=document.querySelector('.reference');reference.hidden=!state.reference;
  if(state.reference){const r=state.reference;const label=document.querySelector('.reference-label');label.textContent=(r.status==='loading'?'正在读取：':r.status==='error'?'读取失败：':'正在引用：')+r.label+(r.note?' · '+r.note:'');label.title=label.textContent;document.querySelector('#remove-reference').disabled=state.busy;}
  send.setAttribute('aria-label',state.busy?'停止生成':'发送');updateSendTitle();
  send.innerHTML=state.busy?'<svg viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="1"/></svg>':'<svg viewBox="0 0 24 24"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>';
  document.querySelector('.session-toggle').disabled=!!state.historyLoading;document.querySelector('.session-new').disabled=!!state.historyLoading;
  renderSessions();updateStatus();updateDraft();renderSuggestions();pendingScroll=nextScroll;restoreScroll();
}
window.addEventListener('message',event=>{
  if(event.source!==parent||event.data?.scope!=='ugs-temporary-chat')return;
  if(event.data.type==='send-shortcut'){
    sendShortcut=event.data.binding;sendShortcutLabel=event.data.label;updateSendTitle();return;
  }
  if(event.data.type==='paste-result'){finishPaste(event.data);return;}
  if(event.data.type==='drop-active'){document.body.classList.toggle('drop-active',!!event.data.active);return;}
  if(event.data.type==='insert-paths'){insertDroppedPaths(event.data.paths);return;}
  if(event.data.type!=='state')return;
  const next=event.data.state;
  if(!next||!Array.isArray(next.turns)||!Array.isArray(next.models))return;
  const sessionChanged=next.sessionId!==state.sessionId;
  if(sessionChanged){if(state.sessionId)drafts.set(state.sessionId,input.value);input.value=drafts.get(next.sessionId)||'';sentDraft=null;confirmDelete='';}
  if(next.busy&&!state.busy){if(sentDraft!==null&&input.value===sentDraft){input.value='';}sentDraft=null;}
  state=next;render(sessionChanged);
});
main.addEventListener('scroll',()=>{if(!state.sessionId||state.historyLoading||!main.clientHeight||wasHidden||pendingScroll!==null)return;visibleScroll=main.scrollTop;post('scroll',{id:state.sessionId,position:visibleScroll});});
if(typeof ResizeObserver==='function')new ResizeObserver(restoreScroll).observe(main);
for(const trigger of [channelPicker,modelPicker])trigger.addEventListener('click',()=>{
  if(openPicker===trigger){closePicker(true);return;}
  closePicker();closeSessions();openPicker=trigger;trigger.setAttribute('aria-expanded','true');pickerMenu.hidden=false;
  pickerSearch.value='';pickerSearch.placeholder=trigger===channelPicker?'搜索渠道':'搜索模型';
  pickerSearch.setAttribute('aria-label',pickerSearch.placeholder);renderPicker();pickerSearch.focus();
});
pickerSearch.addEventListener('input',renderPicker);
pickerSearch.addEventListener('keydown',event=>{
  if(event.key==='ArrowDown'){event.preventDefault();pickerResults.querySelector('button')?.focus();}
});
pickerBack.addEventListener('click',()=>{thinkingModel=null;renderPicker();pickerSearch.focus();});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!visualModal.hidden){event.preventDefault();closeVisualModal();return;}
  if(openPicker&&event.key==='Escape'){event.preventDefault();closePicker(true);}
});
visualModalClose.addEventListener('click',closeVisualModal);
visualModal.addEventListener('click',event=>{if(event.target===visualModal)closeVisualModal();});
visualToggle.addEventListener('click',()=>{
  const next=state.interactiveVisuals===false;
  visualToggle.setAttribute('aria-pressed',String(next));
  post('set-interactive-visuals',{enabled:next});
});
main.addEventListener('click',event=>{
  const targetEl=event.target;
  const extLink=targetEl&&typeof targetEl.closest==='function'?targetEl.closest('a.link[data-url]'):null;
  if(extLink){
    const u=(extLink.getAttribute('data-url')||'').trim();
    const lower=u.toLowerCase();
    if(lower.startsWith('http://')||lower.startsWith('https://'))post('open-url',{url:u});
    return;
  }
  const chip=targetEl&&typeof targetEl.closest==='function'?targetEl.closest('button.term-chip[data-visual-link]'):null;
  if(!chip)return;
  const rawLink=chip.getAttribute('data-visual-link')||'';
  const action={};
  rawLink.split('&').forEach(pair=>{
    const eq=pair.indexOf('=');
    if(eq>0)action[pair.slice(0,eq).trim()]=pair.slice(eq+1).trim();
  });
  const turnEl=chip.closest('.turn');
  let card=null;
  if(action.card){
    const cards=main.querySelectorAll('.visual-card[data-visual-id]');
    for(const item of cards){if(item.getAttribute('data-visual-id')===action.card){card=item;break;}}
  }
  if(!card&&turnEl)card=turnEl.querySelector('.visual-card');
  if(!card){const all=main.querySelectorAll('.visual-card');card=all.length?all[all.length-1]:null;}
  if(!card||!card.__ugsVisualApply)return;
  card.__ugsVisualApply(action);
  if(typeof card.scrollIntoView==='function')card.scrollIntoView({behavior:'smooth',block:'nearest'});
  card.classList.add('is-highlighted');
  setTimeout(()=>card.classList.remove('is-highlighted'),1100);
});
sessionToggle.addEventListener('click',()=>{sessionMenu.hidden=!sessionMenu.hidden;sessionToggle.setAttribute('aria-expanded',String(!sessionMenu.hidden));if(!sessionMenu.hidden)renderSessions();});
document.querySelector('.session-new').addEventListener('click',()=>{post('new-session');closeSessions();input.focus();});
document.addEventListener('click',event=>{
  const path=event.composedPath();
  if(!path.includes(document.querySelector('.session-toolbar')))closeSessions();
  if(!path.includes(pickerMenu)&&!path.includes(channelPicker)&&!path.includes(modelPicker))closePicker();
});
document.querySelector('#refresh').addEventListener('click',()=>post('refresh'));
document.querySelector('#remove-reference').addEventListener('click',()=>post('remove-context'));
send.addEventListener('click',submit);
input.addEventListener('keydown',event=>{
  if(event.isComposing||event.keyCode===229)return;
  if(normalizeShortcutKey(event.key)!==sendShortcut.key||event.ctrlKey!==sendShortcut.ctrlKey||
    event.altKey!==sendShortcut.altKey||event.shiftKey!==sendShortcut.shiftKey||event.metaKey!==sendShortcut.metaKey)return;
  event.preventDefault();
  if(!state.busy)submit();
});
input.addEventListener('input',()=>{updateDraft();renderSuggestions();});
input.addEventListener('paste',event=>{
  if(!readClipboardImages||!event.clipboardData||!state.sessionId||state.historyLoading)return;
  const files=readClipboardImages(event.clipboardData);
  if(!files.length)return;
  event.preventDefault();
  const id=++pasteId;
  pendingPastes.set(id,{sessionId:state.sessionId,value:input.value,start:input.selectionStart,end:input.selectionEnd});
  pasteErrors.delete(state.sessionId);
  updateDraft();
  post('paste-images',{id,files});
});
window.addEventListener('resize',()=>{fitInput();restoreScroll();});
document.addEventListener('dragover',event=>{event.preventDefault();if(event.dataTransfer)event.dataTransfer.dropEffect='copy';});
document.addEventListener('drop',event=>{
  event.preventDefault();
  document.body.classList.remove('drop-active');
  const transfer=event.dataTransfer;
  if(!transfer)return;
  let projectPaths=null;
  try{
    const raw=transfer.getData('application/x-ultragamestudio-project-file-paths');
    if(raw){const parsed=JSON.parse(raw);if(Array.isArray(parsed?.paths))projectPaths=parsed.paths;}
  }catch{}
  if(projectPaths?.length){insertDroppedPaths(projectPaths);return;}
  const paths=Array.from(transfer.files??[]).map(file=>{
    const withPath=file;
    return withPath.path||withPath.webkitRelativePath||'';
  }).filter(Boolean);
  if(paths.length)insertDroppedPaths(paths);
});
document.addEventListener('dragleave',event=>{if(!event.relatedTarget)document.body.classList.remove('drop-active');});
document.addEventListener('paste',event=>{if(Array.from(event.clipboardData?.items??[]).some(item=>item.kind==='file'))event.preventDefault();});
input.focus();post('ready');
</script></body></html>`;
}
// Moon End
