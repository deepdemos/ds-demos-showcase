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
class HTMLMediaElement {
  constructor() { this._volume = 1; this._muted = false; }
  get volume() { return this._volume; }
  set volume(value) { this._volume = value; }
  get muted() { return this._muted; }
  set muted(value) { this._muted = value; }
  play() { this.played = true; return Promise.resolve(); }
}
class AudioNode {
  constructor() { this.connections = []; }
  connect(target) { this.connections.push(target); return this; }
  disconnect(target) { this.disconnected = target; return this; }
}
class GainNode extends AudioNode {
  constructor() { super(); this.gain = { value: 1, setTargetAtTime(value) { this.value = value; } }; }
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
function runShim(window, document) {
  const context = vm.createContext({ window, document, HTMLMediaElement, AudioNode, AudioContext, MutationObserver: window.MutationObserver, SpeechSynthesis, SpeechSynthesisUtterance, speechSynthesis: window.speechSynthesis, console });
  vm.runInContext(SHIM, context);
  return context;
}
const top = makeWindow("dd_audio:0.4:0");
top.window.parent = top.window;
runShim(top.window, { querySelectorAll() { return []; } });
if (top.window.name !== "dd_audio:0.4:0") throw new Error("顶层直开不应读取 window.name");
if (top.parent.messages.length !== 0) throw new Error("顶层直开不应发送握手");
const invalid = makeWindow("unrelated");
runShim(invalid.window, { querySelectorAll() { return []; } });
if (invalid.window.name !== "unrelated") throw new Error("非法 window.name 不应被清除");
const env = makeWindow("dd_audio:0.70:1");
const media = new HTMLMediaElement();
const added = new HTMLMediaElement();
const observer = { callback: null };
class MutationObserver { constructor(callback) { observer.callback = callback; } observe() {} }
const document = { querySelectorAll() { return [media]; } };
env.window.MutationObserver = MutationObserver;
env.window.AudioContext = AudioContext;
env.window.webkitAudioContext = AudioContext;
env.window.SpeechSynthesis = SpeechSynthesis;
env.window.SpeechSynthesisUtterance = SpeechSynthesisUtterance;
env.window.speechSynthesis = new SpeechSynthesis();
runShim(env.window, document);
if (env.window.name !== "") throw new Error("window.name 未清零");
if (env.parent.messages.length !== 1 || env.parent.messages[0].type !== "deepdemos:audio-ready") throw new Error("未发送握手消息");
media.volume = 0.8;
if (media.volume !== 0.8 || Math.abs(media._volume - 0.56) > 0.0001 || media._muted !== true) throw new Error("媒体逻辑音量或宿主静音态错误");
env.listeners.message({ source: {}, data: { type: "deepdemos:audio", volume: 0.1, muted: false } });
if (Math.abs(media._volume - 0.56) > 0.0001 || media._muted !== true) throw new Error("伪造 source 的消息未被拒绝");
env.listeners.message({ source: env.parent, data: { type: "deepdemos:audio", volume: 0.5, muted: false } });
if (media.volume !== 0.8 || Math.abs(media._volume - 0.4) > 0.0001 || media._muted !== false) throw new Error("媒体消息同步失败");
observer.callback([{ addedNodes: [added] }]);
added.play();
if (!added.played || Math.abs(added._volume - 0.5) > 0.0001) throw new Error("MutationObserver 或 play 代理失败");
const audio = new env.window.AudioContext();
const source = new AudioNode();
source.connect(audio.destination);
const master = audio.gains[0];
if (source.connections[0] !== master || master.gain.value !== 0.5) throw new Error("AudioContext 未重定向到主增益");
audio.state = "suspended";
env.listeners.message({ source: env.parent, data: { type: "deepdemos:audio", volume: 0.25, muted: false } });
if (master.gain.value !== 0.25) throw new Error("suspended AudioContext 未同步增益");
master.disconnect(audio.destination);
if (master.disconnected !== audio.destination) throw new Error("主增益断链错误重定向");
const utterance = new SpeechSynthesisUtterance();
env.listeners.message({ source: env.parent, data: { type: "deepdemos:audio", volume: 0, muted: false } });
if (env.window.speechSynthesis.cancelled !== 1) throw new Error("零音量未取消 SpeechSynthesis");
env.window.speechSynthesis.speak(utterance);
if (env.window.speechSynthesis.spoken.length !== 0) throw new Error("零音量仍调用 SpeechSynthesis.speak");
audio.close();
env.listeners.message({ source: env.parent, data: { type: "deepdemos:audio", volume: 0.8, muted: false } });
if (master.gain.value !== 0) throw new Error("close 后 AudioContext 仍被更新");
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
