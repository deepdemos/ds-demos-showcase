package httpapi

import (
	"bytes"
	"strings"
)

const previewAudioBridgeMarker = `data-deepdemos-audio-bridge="1"`

// previewAudioBridgeScript 在预览文档中给宿主提供统一的音量门控。
// 它只在 iframe 沙箱内安装，不改变作品的逻辑音量，也不触碰 OfflineAudioContext。
const previewAudioBridgeScript = `<script data-deepdemos-audio-bridge="1">(function(){if(!window.parent||window.parent===window)return;try{
var hostVol=1,hostMuted=false,media=new Set,contexts=new Set,ctxGains=new WeakMap,mediaState=new WeakMap;
function clamp(v){return typeof v==="number"&&isFinite(v)?Math.max(0,Math.min(1,v)):1}
try{var n=window.name,m=/^dd_audio:([0-9.]+):([01])$/.exec(n);if(m){hostVol=clamp(Number(m[1]));hostMuted=m[2]==="1";window.name=""}}catch(_){ }
function gain(){return hostMuted?0:hostVol}
function applyMedia(el){try{var s=mediaState.get(el);if(!s)return;var v=s.volume*hostVol;vp.set.call(el,v);mp.set.call(el,s.muted||hostMuted)}catch(_){} }
function apply(){media.forEach(applyMedia);contexts.forEach(function(c){try{var g=ctxGains.get(c),v=gain();if(c.state==="running"&&g.gain.setTargetAtTime)g.gain.setTargetAtTime(v,c.currentTime,.015);else g.gain.value=v}catch(_){}});try{if((hostMuted||hostVol<=0)&&window.speechSynthesis)window.speechSynthesis.cancel()}catch(_){} }
function track(el){try{if(media.has(el))return;var vp=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,"volume"),mp=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,"muted");mediaState.set(el,{volume:clamp(vp.get.call(el)),muted:!!mp.get.call(el)});media.add(el);applyMedia(el)}catch(_){}}
try{var vp=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,"volume"),mp=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,"muted"),play=HTMLMediaElement.prototype.play;
Object.defineProperty(HTMLMediaElement.prototype,"volume",{configurable:true,get:function(){var s=mediaState.get(this);return s?s.volume:vp.get.call(this)},set:function(v){try{track(this);mediaState.get(this).volume=clamp(v);applyMedia(this)}catch(_){try{vp.set.call(this,v)}catch(__){}}}});
Object.defineProperty(HTMLMediaElement.prototype,"muted",{configurable:true,get:function(){var s=mediaState.get(this);return s?s.muted:!!mp.get.call(this)},set:function(v){try{track(this);mediaState.get(this).muted=!!v;applyMedia(this)}catch(_){try{mp.set.call(this,v)}catch(__){}}}});
HTMLMediaElement.prototype.play=function(){try{track(this);applyMedia(this)}catch(_){}return play.apply(this,arguments)};
function scan(root){try{if(root.matches&&root.matches("audio,video"))track(root);if(root.querySelectorAll)root.querySelectorAll("audio,video").forEach(track)}catch(_){}}
scan(document);if(window.MutationObserver)new MutationObserver(function(ms){ms.forEach(function(x){x.addedNodes.forEach(scan)})}).observe(document,{childList:true,subtree:true});
}catch(_){ }
try{var A=window.AudioContext||window.webkitAudioContext;if(A){var Original=A,ap=AudioNode.prototype.connect,dp=AudioNode.prototype.disconnect;
function wrap(){var a=[].slice.call(arguments),c=new (Function.prototype.bind.apply(Original,[null].concat(a)))();try{var g=c.createGain();g.gain.value=gain();ap.call(g,c.destination);ctxGains.set(c,g);contexts.add(c);apply();var close=c.close;c.close=function(){var r=close.apply(this,arguments);try{contexts.delete(this)}catch(_){}return r}}catch(_){ }return c}
wrap.prototype=Original.prototype;try{Object.setPrototypeOf(wrap,Original)}catch(_){};
AudioNode.prototype.connect=function(){try{var a=[].slice.call(arguments);contexts.forEach(function(c){if(a[0]===c.destination&&this!==ctxGains.get(c))a[0]=ctxGains.get(c)}.bind(this));return ap.apply(this,a)}catch(_){try{return ap.apply(this,arguments)}catch(__){return this}}};
AudioNode.prototype.disconnect=function(){try{var a=[].slice.call(arguments);contexts.forEach(function(c){if(a[0]===c.destination&&this!==ctxGains.get(c))a[0]=ctxGains.get(c)}.bind(this));return dp.apply(this,a)}catch(_){try{return dp.apply(this,arguments)}catch(__){return this}}};
window.AudioContext=wrap;if(window.webkitAudioContext===Original)window.webkitAudioContext=wrap}
}catch(_){ }
try{if(window.speechSynthesis&&window.SpeechSynthesis&&SpeechSynthesis.prototype.speak){var speak=SpeechSynthesis.prototype.speak;SpeechSynthesis.prototype.speak=function(u){try{if(hostMuted||hostVol<=0){window.speechSynthesis.cancel();return}if(u&&typeof u.volume==="number")u.volume=clamp(u.volume)*hostVol;return speak.apply(this,arguments)}catch(_){return}}}}catch(_){ }
window.addEventListener("message",function(e){try{var d=e.data;if(e.source!==window.parent||!d||d.type!=="deepdemos:audio")return;if(typeof d.volume==="number")hostVol=clamp(d.volume);if(typeof d.muted==="boolean")hostMuted=d.muted;apply()}catch(_){}});
try{window.parent.postMessage({type:"deepdemos:audio-ready",version:1},"*")}catch(_){ }
}catch(_){}})();</script>`

// injectPreviewHTML 保持既有 base 注入逻辑，并把垫片紧跟在 base 后面。
// 预览调用方已限制了响应类型和大小，非 HTML 或超大文档不会进入这里。
func injectPreviewHTML(doc []byte, base string) []byte {
	withBase := injectBase(doc, base)
	if bytes.Contains(withBase, []byte(previewAudioBridgeMarker)) {
		return withBase
	}
	baseTag := []byte(`<base href="` + base + `">`)
	at := bytes.Index(withBase, baseTag)
	if at < 0 {
		return withBase
	}
	at += len(baseTag)
	return splice(withBase, at, []byte(previewAudioBridgeScript))
}

func shouldInjectPreviewHTML(contentType string, size int) bool {
	return strings.HasPrefix(contentType, "text/html") && size <= previewMaxHTMLBytes
}
