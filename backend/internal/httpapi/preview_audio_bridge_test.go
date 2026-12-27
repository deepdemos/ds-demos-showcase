package httpapi

import (
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
)

func TestPreviewAudioBridgeRuntime(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("本机没有 Node，跳过垫片运行时测试")
	}
	script := strings.TrimPrefix(previewAudioBridgeScript, `<script data-deepdemos-audio-bridge="1">`)
	script = strings.TrimSuffix(script, `</script>`)
	harness := `const vm = require("node:vm");
const parent = { messages: [], postMessage(message) { this.messages.push(message); } };
const listeners = {};
const window = { parent, name: "dd_audio:0.70:1", addEventListener(type, fn) { listeners[type] = fn; } };
class HTMLMediaElement {
  constructor() { this._volume = 1; this._muted = false; }
  get volume() { return this._volume; }
  set volume(value) { this._volume = value; }
  get muted() { return this._muted; }
  set muted(value) { this._muted = value; }
  play() { return Promise.resolve(); }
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
window.AudioContext = AudioContext;
window.webkitAudioContext = AudioContext;
const context = vm.createContext({ window, document: { querySelectorAll() { return []; } }, HTMLMediaElement, AudioNode, console });
vm.runInContext(SHIM, context);
if (window.name !== "") throw new Error("window.name 未清零");
if (parent.messages.length !== 1 || parent.messages[0].type !== "deepdemos:audio-ready") throw new Error("未发送握手消息");
const media = new HTMLMediaElement();
media.volume = 0.8;
if (media.volume !== 0.8 || Math.abs(media._volume - 0.56) > 0.0001 || media._muted !== true) throw new Error("媒体逻辑音量或宿主静音态错误");
listeners.message({ source: parent, data: { type: "deepdemos:audio", volume: 0.5, muted: false } });
if (media.volume !== 0.8 || Math.abs(media._volume - 0.4) > 0.0001 || media._muted !== false) throw new Error("媒体消息同步失败");
const audio = new window.AudioContext();
const source = new AudioNode();
source.connect(audio.destination);
const master = audio.gains[0];
if (source.connections[0] !== master || master.gain.value !== 0.5) throw new Error("AudioContext 未重定向到主增益");
master.disconnect(audio.destination);
if (master.disconnected !== audio.destination) throw new Error("主增益断链错误重定向");
`
	harness = strings.Replace(harness, "SHIM", strconv.Quote(script), 1)
	f, err := os.CreateTemp(".", "preview-audio-bridge-runtime-*.cjs")
	if err != nil {
		t.Fatalf("创建 Node 运行时测试文件失败: %v", err)
	}
	file := f.Name()
	defer os.Remove(file)
	if err := os.WriteFile(file, []byte(harness), 0o600); err != nil {
		t.Fatalf("写 Node 运行时测试失败: %v", err)
	}
	if err := f.Close(); err != nil {
		t.Fatalf("关闭 Node 运行时测试文件失败: %v", err)
	}
	cmd := exec.Command("node", file)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("Audio Bridge Shim 运行时测试失败: %v\n%s", err, output)
	}
}
