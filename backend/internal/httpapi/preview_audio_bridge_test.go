package httpapi

import (
	"context"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestPreviewAudioBridgeRuntime(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Fatal("Audio Bridge Shim 运行时测试需要 Node")
	}
	script := strings.TrimPrefix(previewAudioBridgeScript, `<script data-deepdemos-audio-bridge="1">`)
	script = strings.TrimSuffix(script, `</script>`)
	harness := `const vm = require("node:vm");
function makeWindow(name) {
  const parent = { messages: [], postMessage(message) { this.messages.push(message); } };
  const listeners = {};
  return { window: { parent, name, addEventListener(type, fn) { listeners[type] = fn; } }, parent, listeners };
}
function makeRealm() {
  class HTMLMediaElement {
    constructor() { this._volume = 1; this._muted = false; }
    get volume() { return this._volume; }
    set volume(value) { this._volume = value; }
    get muted() { return this._muted; }
    set muted(value) { this._muted = value; }
    matches(selector) { return selector.includes("audio"); }
    play() { this.played = true; return Promise.resolve(); }
  }
  class AudioNode {
    constructor() { this.connections = []; }
    connect(target) { this.connections.push(target); return target; }
    disconnect(target) { this.disconnected = target; return this; }
  }
  class GainNode extends AudioNode {
    constructor() { super(); this.gain = { value: 1, targeted: [], setTargetAtTime(value, time, tc) { this.targeted.push({ value, time, tc }); } }; }
  }
  class AudioContext {
    constructor() { this.destination = {}; this.state = "running"; this.currentTime = 0; this.gains = []; }
    createGain() { const gain = new GainNode(); this.gains.push(gain); return gain; }
    close() { this.state = "closed"; return Promise.resolve(); }
  }
  class SpeechSynthesisUtterance { constructor() { this.volume = 1; } }
  class SpeechSynthesis {
    constructor() { this.spoken = []; this.cancelled = 0; }
    speak(utterance) { this.spoken.push(utterance); }
    cancel() { this.cancelled += 1; }
  }
  return { HTMLMediaElement, AudioNode, GainNode, AudioContext, SpeechSynthesisUtterance, SpeechSynthesis };
}
function runShim(realm, window, document) {
  const context = vm.createContext({
    window,
    document,
    HTMLMediaElement: realm.HTMLMediaElement,
    AudioNode: realm.AudioNode,
    AudioContext: realm.AudioContext,
    MutationObserver: window.MutationObserver,
    SpeechSynthesis: realm.SpeechSynthesis,
    SpeechSynthesisUtterance: realm.SpeechSynthesisUtterance,
    speechSynthesis: window.speechSynthesis,
    console,
  });
  vm.runInContext(SHIM, context);
  return context;
}
const top = makeWindow("dd_audio:0.4:0");
top.window.parent = top.window;
runShim(makeRealm(), top.window, { querySelectorAll() { return []; } });
if (top.window.name !== "dd_audio:0.4:0") throw new Error("顶层直开不应读取 window.name");
if (top.parent.messages.length !== 0) throw new Error("顶层直开不应发送握手");
const invalid = makeWindow("unrelated");
runShim(makeRealm(), invalid.window, { querySelectorAll() { return []; } });
if (invalid.window.name !== "unrelated") throw new Error("非法 window.name 不应被清除");
const invalidMute = makeWindow("dd_audio:0.5:2");
runShim(makeRealm(), invalidMute.window, { querySelectorAll() { return []; } });
if (invalidMute.window.name !== "dd_audio:0.5:2") throw new Error("非法静音位 window.name 不应被清除");
const negativeName = makeWindow("dd_audio:-1:0");
runShim(makeRealm(), negativeName.window, { querySelectorAll() { return []; } });
if (negativeName.window.name !== "dd_audio:-1:0") throw new Error("负值 window.name 不应被清除");
const overRealm = makeRealm();
const overRange = makeWindow("dd_audio:2.5:0");
const overMedia = new overRealm.HTMLMediaElement();
runShim(overRealm, overRange.window, { querySelectorAll() { return [overMedia]; } });
if (overRange.window.name !== "" || overMedia._volume !== 1 || overMedia._muted !== false) throw new Error("超界 window.name 未 clamp 到 1");
const realm = makeRealm();
const env = makeWindow("dd_audio:0.70:1");
const media = new realm.HTMLMediaElement();
const added = new realm.HTMLMediaElement();
const late = new realm.HTMLMediaElement();
const observer = { callback: null };
class MutationObserver { constructor(callback) { observer.callback = callback; } observe() {} }
const document = { querySelectorAll() { return [media]; } };
env.window.MutationObserver = MutationObserver;
env.window.AudioContext = realm.AudioContext;
env.window.webkitAudioContext = realm.AudioContext;
env.window.SpeechSynthesis = realm.SpeechSynthesis;
env.window.SpeechSynthesisUtterance = realm.SpeechSynthesisUtterance;
env.window.speechSynthesis = new realm.SpeechSynthesis();
runShim(realm, env.window, document);
if (env.window.name !== "") throw new Error("window.name 未清零");
if (env.parent.messages.length !== 1 || env.parent.messages[0].type !== "deepdemos:audio-ready") throw new Error("未发送握手消息");
if (Object.getPrototypeOf(env.window.AudioContext) === realm.AudioContext) throw new Error("AudioContext 原型链不应暴露原生构造器");
let illegalThrown = false;
try { env.window.AudioContext(); } catch (err) { illegalThrown = err && err.name === "TypeError"; }
if (!illegalThrown) throw new Error("非 new 调用 AudioContext 应抛 TypeError");
class SubAudioContext extends env.window.AudioContext {}
const subAudio = new SubAudioContext();
if (!(subAudio instanceof SubAudioContext) || !(subAudio instanceof env.window.AudioContext)) throw new Error("AudioContext 子类 instanceof 语义被破坏");
if (subAudio.gains[0].gain.value !== 0) throw new Error("初始静音下 AudioContext 主增益应为 0");
subAudio.close();
media.volume = 0.8;
if (media.volume !== 0.8 || Math.abs(media._volume - 0.56) > 0.0001 || media._muted !== true) throw new Error("媒体逻辑音量或宿主静音态错误");
env.listeners.message({ source: {}, data: { type: "deepdemos:audio", volume: 0.1, muted: false } });
if (Math.abs(media._volume - 0.56) > 0.0001 || media._muted !== true) throw new Error("伪造 source 的消息未被拒绝");
env.listeners.message({ source: env.parent, data: { type: "deepdemos:audio", volume: 0.5, muted: false } });
if (media.volume !== 0.8 || Math.abs(media._volume - 0.4) > 0.0001 || media._muted !== false) throw new Error("媒体消息同步失败");
observer.callback([{ addedNodes: [added] }]);
if (Math.abs(added._volume - 0.5) > 0.0001 || added._muted !== false) throw new Error("MutationObserver 未立即追踪新增媒体节点");
late.play();
if (!late.played || Math.abs(late._volume - 0.5) > 0.0001) throw new Error("play 代理未套用宿主音量");
const audio = new env.window.AudioContext();
const source = new realm.AudioNode();
const other = new realm.AudioNode();
const retDest = source.connect(audio.destination);
const retOther = source.connect(other);
const master = audio.gains[0];
if (source.connections[0] !== master || master.gain.value !== 0.5 || master.gain.targeted.length !== 0) throw new Error("AudioContext 未重定向到主增益");
if (retDest !== audio.destination || retOther !== other) throw new Error("connect 返回值未还原为原生目标节点");
env.listeners.message({ source: env.parent, data: { type: "deepdemos:audio", volume: 0.6, muted: false } });
if (master.gain.targeted.length !== 1 || Math.abs(master.gain.targeted[0].value - 0.6) > 0.0001 || master.gain.value !== 0.5) throw new Error("running AudioContext 应走 setTargetAtTime");
audio.state = "suspended";
env.listeners.message({ source: env.parent, data: { type: "deepdemos:audio", volume: 0.25, muted: false } });
if (master.gain.targeted.length !== 1 || master.gain.value !== 0.25) throw new Error("suspended AudioContext 应直接写 gain.value 而不调 setTargetAtTime");
master.disconnect(audio.destination);
if (master.disconnected !== audio.destination) throw new Error("主增益断链错误重定向");
const utterance = new realm.SpeechSynthesisUtterance();
const handlerNames = ["onstart", "onend", "onerror", "onpause", "onresume", "onboundary", "onmark"];
const handlers = {};
utterance.text = "hi";
utterance.volume = 0.8;
for (const name of handlerNames) { handlers[name] = () => name; utterance[name] = handlers[name]; }
env.window.speechSynthesis.speak(utterance);
const spoken0 = env.window.speechSynthesis.spoken[0];
if (env.window.speechSynthesis.spoken.length !== 1 || spoken0 === utterance || Math.abs(spoken0.volume - 0.2) > 0.0001 || utterance.volume !== 0.8) throw new Error("SpeechSynthesis 缩放错误或改写了原 utterance");
for (const name of handlerNames) {
  if (spoken0[name] !== handlers[name]) throw new Error("SpeechSynthesis 克隆丢失事件处理器: " + name);
}
const overUtterance = new realm.SpeechSynthesisUtterance();
overUtterance.volume = 3;
env.window.speechSynthesis.speak(overUtterance);
if (Math.abs(env.window.speechSynthesis.spoken[1].volume - 0.25) > 0.0001 || overUtterance.volume !== 3) throw new Error("SpeechSynthesis 超界 utterance.volume 未 clamp 到 1");
const underUtterance = new realm.SpeechSynthesisUtterance();
underUtterance.volume = -2;
env.window.speechSynthesis.speak(underUtterance);
if (env.window.speechSynthesis.spoken[2].volume !== 0 || underUtterance.volume !== -2) throw new Error("SpeechSynthesis 负值 utterance.volume 未 clamp 到 0");
env.listeners.message({ source: env.parent, data: { type: "deepdemos:audio", volume: 2.5, muted: false } });
if (Math.abs(media._volume - 0.8) > 0.0001 || media._muted !== false) throw new Error("消息超界 volume 未 clamp 到 1");
env.window.speechSynthesis.speak(utterance);
if (env.window.speechSynthesis.spoken.length !== 4 || env.window.speechSynthesis.spoken[3] !== utterance) throw new Error("hostVol=1 时不应无谓克隆 utterance");
env.listeners.message({ source: env.parent, data: { type: "deepdemos:audio", volume: -0.5, muted: false } });
if (media._volume !== 0 || media._muted !== false) throw new Error("消息负值 volume 未 clamp 到 0");
if (env.window.speechSynthesis.cancelled !== 1) throw new Error("clamp 到 0 未取消 SpeechSynthesis");
env.listeners.message({ source: env.parent, data: { type: "deepdemos:audio", volume: 0.5, muted: true } });
if (media._muted !== true || env.window.speechSynthesis.cancelled !== 2) throw new Error("静音未同步媒体或未取消 SpeechSynthesis");
env.window.speechSynthesis.speak(utterance);
if (env.window.speechSynthesis.spoken.length !== 4 || env.window.speechSynthesis.cancelled !== 3) throw new Error("静音下仍调用 SpeechSynthesis.speak");
env.listeners.message({ source: env.parent, data: { type: "deepdemos:audio", volume: 0, muted: false } });
if (media._volume !== 0 || media._muted !== false || env.window.speechSynthesis.cancelled !== 4) throw new Error("零音量未同步媒体或未取消 SpeechSynthesis");
env.window.speechSynthesis.speak(utterance);
if (env.window.speechSynthesis.spoken.length !== 4 || env.window.speechSynthesis.cancelled !== 5) throw new Error("零音量仍调用 SpeechSynthesis.speak");
audio.close();
env.listeners.message({ source: env.parent, data: { type: "deepdemos:audio", volume: 0.8, muted: false } });
if (master.gain.value !== 0 || master.gain.targeted.length !== 1) throw new Error("close 后 AudioContext 仍被更新");
`
	harness = strings.Replace(harness, "SHIM", strconv.Quote(script), 1)
	dir := t.TempDir()
	file := dir + string(os.PathSeparator) + "preview-audio-bridge-runtime.cjs"
	if err := os.WriteFile(file, []byte(harness), 0o600); err != nil {
		t.Fatalf("写 Node 运行时测试失败: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", file)
	output, err := cmd.CombinedOutput()
	if ctx.Err() != nil {
		t.Fatalf("Audio Bridge Shim 运行时测试超时: %v", ctx.Err())
	}
	if err != nil {
		t.Fatalf("Audio Bridge Shim 运行时测试失败: %v\n%s", err, output)
	}
}
