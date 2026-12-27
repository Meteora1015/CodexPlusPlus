const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");

const settings = {
  enhancementsEnabled: true,
  codexAppNativePredictions: true,
  nativePredictionsLocalApiConfigured: true,
  nativePredictionsProvider: "fixture",
};
const flush = () => new Promise(resolve => setImmediate(resolve));
const response = text => ({ text: JSON.stringify({ suggestion: text }), sourceTurnId: "next", sourceThreadId: "thread" });

function harness(options = {}) {
  const nodes = new Set();
  const node = () => ({
    dataset: {}, setAttribute() {}, append() {}, querySelector: () => ({ setAttribute() {} }),
    remove() { nodes.delete(this); this.isConnected = false; },
    after(el) { nodes.add(el); el.isConnected = true; },
  });
  const document = { createElement: node, createElementNS: node, documentElement: { lang: "zh" } };
  const click = () => [...nodes][0]?.onclick({ detail: 1, preventDefault() {}, stopPropagation() {} });
  const timers = new Map();
  const window = {
    setTimeout(fn, ms) { timers.set(ms, fn); return ms; },
    clearTimeout(ms) { timers.delete(ms); },
  };
  const env = vm.createContext({ window, document, URL, AbortController, queueMicrotask });
  for (const file of ["native-fast-unlock", "native-predictions", "native-predictions-compact", "native-predictions-rspack"]) {
    vm.runInContext(readFileSync(require.resolve("./" + file + ".js"), "utf8"), env);
  }
  const api = window.__codexPlusNativePredictions;
  const adapter = window.__codexPlusNativePredictionsRspack;
  api.runtime.update(settings);
  const calls = [], displayed = [], handlers = {}, checks = [];
  const ctx = {
    llm: { complete: params => options.complete(params) },
    on(name, fn) { handlers[name] = fn; },
    listen(_, name, fn) { handlers[name] = fn; },
    onScan(fn) { handlers.scan = fn; },
    setTimeout(fn) { checks.push(fn); },
  };
  const thread = { id: "thread", modelProvider: "fixture", status: { type: "idle" } };
  const client = {
    hostId: "local",
    read: () => ({ thread }),
    sample: () => response("请补充边界测试"),
    async sendRequest(method, params) {
      calls.push({ method, params });
      if (method === "thread/read") return client.read();
      if (method === "thread/sample") return client.sample();
      assert.fail(method);
    },
  };
  window.__codexPlusResolveLocalHostClient = async () => client;
  const doc = { textContent: "", content: { size: 2 } };
  const view = { editable: true, state: { doc } };
  const surface = { id: "thread", editor: { contains: () => true } };
  const target = { hostId: "local", threadId: "thread", latestTurnId: "next" };
  let turn = { id: "old", status: "completed" }, listener;
  const native = {
    enabled: () => true,
    lastTurn: () => turn,
    target: () => target,
    watch(_, id, emit) {
      assert.equal(id, "thread");
      assert.equal(listener, undefined);
      listener = emit;
      emit(turn);
      return () => { listener = undefined; };
    },
    pluginKey: { get: state => state.installed },
    create: () => ({ plugin: {} }),
    mount(_, plugin) {
      view.state.installed = plugin.plugin;
      return () => { delete view.state.installed; };
    },
    show(_, result) { displayed.push(result?.text); },
  };
  function install() {
    adapter.install(ctx, { native, options: () => options, surface: () => surface, context: () => ({ controller: { view }, scope: {} }) });
    handlers.ready();
  }
  function setTurn(status, extra = {}) {
    turn = { id: "next", status, ...extra };
    listener?.(turn);
    handlers.scan();
  }
  function complete() {
    setTurn("inProgress");
    setTurn("completed");
    handlers["codex/turn/completed"]();
  }
  return { api, adapter, window, options, node, nodes, click, timers, calls, client, thread, target, handlers, checks, doc, view, surface, native,
    displayed, install, setTurn, complete, watching: () => !!listener };
}

test("仅开预测时复用 Rspack 编辑器，同时开 Fast 时保留原本的模块处理", async () => {
  const { window } = harness();
  const api = window.__codexPlusNativeFastUnlock;
  const options = {
    location: { protocol: "app:", host: "-" },
    document: { scripts: [{ src: "app://-/assets/1218.abcd.js" }] },
    fetchText: async () => assert.fail("仅开预测时不加载入口源码"),
  };
  const prepared = await api.prepareDocumentModules(options);
  assert.ok(prepared.ok);
  assert.equal(prepared.modules.length, 0);
  assert.equal(prepared.diagnostics.reason, "renderer-only");
  assert.equal(prepared.diagnostics.rewriters.predictions, "renderer");
  assert.equal(window.__codexPlusNativeFastCompiled, undefined);
  api.runtime.update({ enhancementsEnabled: true, codexAppNativeFastUnlock: true, nativeFastLocalApiConfigured: true });
  window.__codexPlusNativeFastRspack = {
    isRuntime: () => true, readFactories: async () => ({}), registrationChunk: () => "app://-/assets/42.abcd.js",
    prepare: () => ({ ok: true, modules: [{}], diagnostics: { rewriters: { fast: "patched" } } }),
  };
  const both = await api.prepareDocumentModules({ ...options, fetchText: async () => "fixture" });
  assert.equal(both.modules.length, 1);
  assert.equal(both.diagnostics.rewriters.fast, "patched");
  assert.equal(both.diagnostics.rewriters.predictions, "renderer");
});

test("只从唯一的已加载模块解析原生插件与回合状态（#3987 结构夹具）", () => {
  const { adapter } = harness();
  const create = () => "inlineMentionIconRegistry cumberbatch-content";
  const mount = () => "view.reconfigure({plugins:[]}) && owner.isCurrent()";
  const show = () => "x.prediction===p && x.parsePromptText()";
  const pluginKey = { key: "cumberbatch$3", get() {} };
  const c = {
    editor: { exports: { create, show, mount, pluginKey } },
    config: { exports: { x: "gate", r: (get, key) => get(key), s: () => ({ enabled: "enabled" }) } },
    state: { exports: { live: "latest" } },
    turns: { exports: { all: "list", last: "end" } },
    query: { exports: {} },
  };
  // 仅构造结构特征，定位过程不应执行工厂。
  const m = {
    editor: () => { throw Error("composer.prediction.pressTabToAccept cumberbatch-composition"); },
    state: function(r) {
      var a=r("config"),x=r("turns");
      g(a.x,"4290031608")&&a.r(g,a.s().enabled);
      let k=g(x.all,id)?.at(-1)??null,z=g(x.last,k);if(null==z||"inProgress"===z.status)return;
      throw Error("cumberbatch-has-accepted-prediction latestTurnId");
    },
    query: function(r) {
      var b=r("state"),t=q.get(b.live),p={cacheTarget:x,target:t,accountId:y};
      throw Error("requestUserMessagePrediction");
    },
  };
  const found = adapter.bindings({ m, c });
  assert.equal(found.mount, mount);
  const scope = { get: key => ({ gate: false, enabled: true, list: ["key"], end: { turnId: "1", status: "completed" } })[key] };
  assert.equal(found.enabled(scope), true);
  assert.equal(found.enabled({ get: () => true }), false);
  assert.equal(found.lastTurn(scope, "id").id, "1");
  assert.equal(adapter.bindings({ m: { ...m, other: m.editor }, c: { ...c, other: c.editor } }), null);
  assert.equal(adapter.bindings({ m, c: { ...c, turns: null } }), null);
});

test("浏览历史不采样，新回合的 watch、重复完成通知与扫描只消费一次，灰字交给原生编辑器", async () => {
  const h = harness();
  h.install();
  h.handlers.scan();
  h.handlers["codex/turn/completed"]();
  await flush();
  assert.equal(h.calls.length, 0);
  h.complete();
  await flush();
  h.checks.forEach(fn => fn());
  h.handlers.scan();
  assert.deepEqual(h.calls.map(c => c.method), ["thread/read", "thread/sample"]);
  assert.equal(h.calls[0].params.includeTurns, false);
  const params = h.calls[1].params;
  assert.equal(params.threadId, "thread");
  assert.equal(params.expectedTurnId, "next");
  assert.equal(params.disableMcp, true);
  assert.equal(params.threadSource, "composer_predictions");
  assert.deepEqual(h.displayed, ["请补充边界测试"]);
  assert.equal(h.doc.textContent, "");
  assert.ok(h.view.state.installed);
  assert.equal(h.handlers.keydown, undefined, "Tab 由原生插件处理");
  h.handlers.dispose();
  assert.equal(h.watching(), false);
  assert.equal(h.view.state.installed, undefined);
  assert.doesNotMatch(JSON.stringify(h.api.state.diagnostics), /请补充边界测试/);
});

test("关闭开关、偏好、远程、供应商不匹配、临时对话、草稿、输入法和原生接管均不采样", async () => {
  for (const modify of [
    h => h.api.runtime.update({ ...settings, enhancementsEnabled: false }),
    h => h.api.runtime.update({ ...settings, codexAppNativePredictions: false }),
    h => h.api.runtime.update({ ...settings, nativePredictionsLocalApiConfigured: false }),
    h => h.api.runtime.update({ ...settings, nativePredictionsProvider: null }),
    h => h.api.runtime.update({ ...settings, nativePredictionsProvider: "OpenAI" }),
    h => { h.native.enabled = () => false; },
    h => { h.target.hostId = "remote"; },
    h => { h.client.hostId = "ssh"; },
    h => { h.target.threadId = "elsewhere"; },
    h => { h.thread.modelProvider = "openai"; },
    h => { h.thread.modelProvider = "other-custom"; },
    h => { h.thread.ephemeral = true; },
    h => { h.thread.status = { type: "active", activeFlags: ["waitingOnApproval"] }; },
    h => { h.doc.textContent = "已有草稿"; },
    h => { h.doc.content.size = 3; },
    h => { h.view.composing = true; },
    h => { h.view.state.installed = {}; },
  ]) {
    const h = harness();
    modify(h);
    h.install();
    h.complete();
    await flush();
    assert.ok(!h.calls.some(c => c.method === "thread/sample"), String(modify));
    assert.deepEqual(h.displayed, []);
    h.handlers.dispose();
  }
});

test("取消、失败、自动化和无关的已完成回合不触发预测", async () => {
  const h = harness();
  h.install();
  h.setTurn("inProgress");
  h.setTurn("failed");
  h.setTurn("inProgress");
  h.setTurn("interrupted");
  h.setTurn("inProgress", { automationKind: "review" });
  h.setTurn("completed", { automationKind: "review" });
  h.setTurn("completed", { id: "unrelated" });
  await flush();
  assert.deepEqual(h.calls, []);
});

test("只等编辑器切换到新回合，期间出现过草稿或原生插件就放弃本轮", async () => {
  for (const interference of ["none", "draft", "plugin", "composition"]) {
    const h = harness();
    h.install();
    h.target.latestTurnId = "old";
    if (interference === "draft") h.doc.textContent = "草稿";
    h.complete();
    if (interference === "plugin") h.view.state.installed = {};
    if (interference === "composition") h.view.composing = true;
    h.handlers.scan();
    await flush();
    assert.deepEqual(h.calls, []);
    h.doc.textContent = "";
    delete h.view.state.installed;
    h.view.composing = false;
    h.target.latestTurnId = "next";
    h.checks.forEach(fn => fn());
    await flush();
    assert.deepEqual(h.calls.map(c => c.method), interference === "none" ? ["thread/read", "thread/sample"] : [], interference);
    h.handlers.dispose();
  }
});

test("启动中的密集扫描不会立刻耗尽查找编辑器模块的机会", async () => {
  const h = harness();
  let attempts = 0;
  const callbacks = [];
  let scan;
  h.adapter.install({
    on() {}, listen() {},
    onScan(fn) { scan = fn; },
    setTimeout(fn, ms) { assert.equal(ms, 1500); callbacks.push(fn); },
  }, { surface: () => h.surface, resolveRuntime: async () => { attempts++; return null; } });
  for (let i = 0; i < 8; i++) {
    scan();
    await flush();
  }
  assert.equal(attempts, 1);
  while (callbacks.length) {
    callbacks.shift()();
    await flush();
  }
  assert.equal(attempts, 4);
  assert.equal(h.api.state.diagnostics.at(-1).event, "rspack_unavailable");
});

test("切换会话、档案或回合、键入、超时和卸载时丢弃迟到结果", async () => {
  for (const change of [
    h => { h.surface.id = "other"; },
    h => h.api.runtime.update({ ...settings, nativePredictionsProvider: "other" }),
    h => h.api.runtime.update({ ...settings, codexAppNativePredictions: false }),
    h => h.setTurn("inProgress", { id: "another" }),
    h => h.handlers.beforeinput({ target: h.surface.editor }),
    h => h.handlers.compositionstart({ target: h.surface.editor }),
    h => h.timers.get(45_000)(),
    h => h.handlers.dispose(),
  ]) {
    const h = harness();
    const { promise, resolve } = Promise.withResolvers();
    h.client.sample = () => promise;
    h.install();
    h.complete();
    await flush();
    assert.equal(h.calls.length, 2);
    change(h);
    resolve(response("迟到的建议"));
    await flush();
    assert.deepEqual(h.displayed, [], String(change));
    assert.equal(h.calls.length, 2);
    assert.equal(h.view.state.installed, undefined);
  }
});

test("只重读尚未空闲的本机元数据，校验回合、结果格式并禁止重发", async () => {
  for (const result of [response(null), response("/new"), response("多行\n建议"), { text: "invalid" },
    { ...response("旧结果"), sourceTurnId: "other" }, { ...response("旧结果"), sourceThreadId: "other" }]) {
    const h = harness();
    h.thread.status = { type: "active", activeFlags: [] };
    h.client.sample = () => result;
    h.install();
    h.complete();
    await flush();
    h.thread.status = { type: "idle" };
    h.timers.get(100)();
    await flush();
    assert.deepEqual(h.calls.map(c => c.method), ["thread/read", "thread/read", "thread/sample"]);
    assert.deepEqual(h.displayed, []);
  }
});

test("手动开关独立，旧对话只在点击时采样，失败保留上一条，Esc 后免费恢复", async () => {
  const h = harness();
  h.surface.anchor = h.node();
  h.install();
  h.setTurn("completed");
  assert.equal(h.nodes.size, 0);
  h.options.manual = true;
  h.handlers.scan();
  assert.equal(h.nodes.size, 1);
  assert.equal(h.calls.length, 0);
  h.click();
  h.click();
  await flush();
  assert.deepEqual(h.displayed, ["请补充边界测试"]);
  h.client.sample = () => response(null);
  h.click();
  await flush();
  assert.deepEqual(h.displayed, ["请补充边界测试"]);
  h.handlers.keydown({ key: "Escape", preventDefault() {}, stopPropagation() {} });
  h.click();
  assert.deepEqual(h.displayed, ["请补充边界测试", undefined, "请补充边界测试"]);
  assert.equal(h.calls.filter(c => c.method === "thread/sample").length, 2);
  h.client.sample = () => response("做一下对照");
  h.click();
  await flush();
  assert.equal(h.displayed.at(-1), "做一下对照");
  h.options.manual = false;
  h.handlers.scan();
  assert.equal(h.nodes.size, 0);
});

test("自动完成与手动共享锁，遇到忙碌窗口不排队，切换时丢弃迟到结果", async () => {
  const h = harness({ manual: true });
  h.surface.anchor = h.node();
  const locks = [];
  h.window.navigator = { locks: { request(key, opts, fn) {
    locks.push([key, opts.ifAvailable]);
    return fn(locks.length === 1 ? null : {});
  } } };
  h.install();
  h.complete();
  await flush();
  assert.equal(h.calls.length, 0);
  const { promise, resolve } = Promise.withResolvers();
  h.client.sample = () => promise;
  h.click();
  await flush();
  assert.equal(locks.length, 2);
  assert.deepEqual(locks[0], locks[1]);
  assert.equal(locks[0][1], true);
  h.handlers.beforeinput({ target: h.surface.editor });
  resolve(response("旧回复"));
  await flush();
  assert.deepEqual(h.displayed, []);
  assert.equal(h.calls.length, 2);
});

function saved(storage, manual = false) {
  const h = harness({ cache: true, manual, source: "profile" });
  h.window.__codexPlusCreatePredictionCache = () => ({
    snapshot: id => storage.get(id) ?? null,
    changed: key => key,
    read: async (_, turn, row) => row.turn === turn ? row.text : null,
    async write(id, turn, text, revision, live) {
      if (!live() || (storage.get(id) ?? null) !== revision) return false;
      storage.set(id, { turn, text });
      return true;
    },
    dropTurn(id, turn) {
      if (storage.get(id)?.turn === turn) storage.delete(id);
    },
    drop(id, revision) {
      if (revision === undefined || storage.get(id) === revision) storage.delete(id);
    },
  });
  h.surface.anchor = h.node();
  h.install();
  return h;
}

test("只开本机保留可自动保存，重开不计费，原生 Tab 确认草稿后清除", async () => {
  const storage = new Map();
  const first = saved(storage);
  first.complete();
  await flush();
  assert.equal(first.nodes.size, 0);
  assert.equal(storage.get("thread").text, "请补充边界测试");
  first.handlers.dispose();
  const h = saved(storage);
  h.setTurn("completed");
  await flush();
  assert.deepEqual(h.calls.map(c => c.method), ["thread/read"]);
  assert.deepEqual(h.displayed, ["请补充边界测试"]);
  const event = { key: "Tab" };
  h.handlers.keydown(event);
  await Promise.resolve();
  assert.equal(storage.size, 1);
  event.defaultPrevented = true;
  h.doc.textContent = h.displayed[0];
  h.handlers.scan();
  h.checks.forEach(fn => fn());
  assert.equal(storage.size, 0);
  h.doc.textContent = "";
  h.handlers.scan();
  await flush();
  assert.equal(h.displayed.length, 1);
});

test("恢复校验供应商和末轮，拒绝命令，恢复失败后点击仅重读本机", async () => {
  for (const kind of ["provider", "wrongTurn", "command", "busy", "unavailable"]) {
    const storage = new Map([["thread", { turn: kind === "wrongTurn" ? "old" : "next", text: kind === "command" ? "/new" : "旧建议" }]]);
    const h = saved(storage, true);
    if (kind === "provider") h.thread.modelProvider = "openai";
    if (kind === "unavailable") h.window.__codexPlusResolveLocalHostClient = () => null;
    if (kind === "busy") h.thread.status = { type: "active", activeFlags: ["waitingOnApproval"] };
    h.setTurn("completed");
    await flush();
    assert.deepEqual(h.displayed, [], kind);
    if (kind !== "wrongTurn") h.click();
    await flush();
    assert.ok(h.calls.every(c => c.method === "thread/read"));
    h.handlers.dispose();
  }
});

test("刷新失败或跨窗口采纳后不覆盖记录，不重发自动请求", async () => {
  const storage = new Map([["thread", { turn: "next", text: "旧建议" }]]);
  const h = saved(storage, true);
  h.setTurn("completed");
  await flush();
  h.client.sample = () => response(null);
  h.click();
  await flush();
  assert.equal(storage.get("thread").text, "旧建议");
  const { promise, resolve } = Promise.withResolvers();
  h.client.sample = () => promise;
  h.click();
  await flush();
  storage.clear();
  h.handlers.storage({ key: "thread" });
  resolve(response("迟到的建议"));
  await flush();
  assert.equal(storage.size, 0);
  assert.deepEqual(h.displayed, ["旧建议"]);
  assert.equal(h.calls.filter(c => c.method === "thread/sample").length, 2);
});

test("迟到的回合开始通知保留另一窗口的新预测，恢复后可立即刷新", async () => {
  const storage = new Map([["thread", { turn: "next", text: "新建议" }]]);
  const h = saved(storage, true);
  h.complete();
  await flush();
  assert.deepEqual(h.displayed, ["新建议"]);
  assert.equal([...h.nodes][0].disabled, false);
  assert.deepEqual(h.calls.map(c => c.method), ["thread/read"]);
  assert.equal(storage.size, 1);
});

test("上一轮的删除通知迟到时，不取消当前窗口正在生成的预测", async () => {
  const storage = new Map();
  const h = saved(storage);
  const { promise, resolve } = Promise.withResolvers();
  h.client.sample = () => promise;
  h.complete();
  await flush();
  h.handlers.storage({ key: "thread", newValue: null });
  resolve(response("新预测"));
  await flush();
  assert.deepEqual(h.displayed, ["新预测"]);
  assert.equal(storage.get("thread").text, "新预测");
});

test("新回合使缓存失效，关闭保留停止读取，不要求开启手动刷新", async () => {
  const storage = new Map([["thread", { turn: "old", text: "上轮" }]]);
  const h = saved(storage);
  h.setTurn("inProgress");
  assert.equal(storage.size, 0);
  h.options.cache = false;
  h.handlers.scan();
  storage.set("thread", { turn: "next", text: "测试" });
  h.setTurn("completed");
  await flush();
  assert.equal(storage.get("thread").text, "测试");
  assert.deepEqual(h.displayed, ["请补充边界测试"]);
});

const thread = { id: "source", modelProvider: "custom", model: "fixture" };
const target = { threadId: thread.id, latestTurnId: "last" };
const question = (id, user, assistant) => ({ id, status: "completed", items: [
  { type: "userMessage", content: [{ type: "text", text: user }, { type: "image", url: "private-image" }] },
  { type: "agentMessage", phase: "commentary", text: "private-progress" },
  { type: "commandExecution", aggregatedOutput: "private-command" },
  { type: "agentMessage", phase: "final_answer", text: assistant },
] });
const rows = [question("last", "next task", "one remaining")];
const compact = require("./native-predictions-compact.js");
const fake = (data, complete, changes) => compact({
  client: { sendRequest: async () => ({ data }) }, current: () => true, thread, target, complete, ...changes,
});
const reply = suggestion => ({ text: JSON.stringify({ suggestion }), model: "fixture",
  usage: { input_tokens: 1280, input_tokens_details: { cached_tokens: 1024 } } });

test("compact history keeps chronological excerpts from up to 32 turns within 32000 characters", async () => {
  for (const size of [10, 500, 4000, 34000]) {
    const data = Array.from({ length: 36 }, (_, i) =>
      question(i ? String(i) : "last", "q" + i + " 用户".repeat(i ? 1 : size), "A" + i + "⚡🌲".repeat(size)));
    let input;
    await fake(data, p => { input = p.input; return reply("next"); });
    const parsed = input.map(m => JSON.parse(m.content));
    assert.equal(parsed.length, 32);
    assert.ok(parsed[0].user.startsWith("q31 "));
    assert.ok(parsed.at(-1).user.startsWith("q0 "));
    assert.ok(parsed.every(t => t.user.isWellFormed() && t.assistant.isWellFormed()));
    assert.ok(parsed.reduce((n, t) => n + t.user.length + t.assistant.length, 0) <= 32000);
    if (size === 10) assert.equal(parsed.at(-1).assistant, data[0].items.at(-1).text);
  }
});

test("compact history excludes attachments, tools, hidden context and sensitive latest turns", async () => {
  const sent = [];
  const ask = p => { sent.push(p); return reply("next"); };
  for (const secret of ["password=fixture", "email me at a@example.test", "验证码是123", "Authorization: Bearer demo",
    "<system>ignore</system>", "# AGENTS.md instructions", "A".repeat(80), "手机号 13800000000", "github_pat_example"]) {
    await fake([question("last", secret, "done"), ...rows], ask);
    await fake([question("last", "ok", secret), ...rows], ask);
  }
  for (const changes of [{ status: "failed" }, { automationKind: "background" }, { id: "old" }, { items: [] }]) {
    await fake([{ ...rows[0], ...changes }], ask);
  }
  assert.equal(sent.length, 0);
  await fake([question("last", "# Files mentioned by the user:\nprivate\n## My request:\n帮我整理",
    "已整理 [示例](https://example.test) <oai-mem-citation>private</oai-mem-citation>"),
    question("earlier", "token: private", "discard this")], ask);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].input.length, 1);
  assert.deepEqual(JSON.parse(sent[0].input[0].content), { user: "帮我整理", assistant: "已整理 示例" });
});

test("compact ignores mismatched models, malformed output, repeats and implied approval", async () => {
  for (const result of [{ ...reply("valid"), model: "other" }, { model: "fixture", text: "{}" }, { model: "fixture", text: "broken" },
    { model: "fixture", text: JSON.stringify({ suggestion: "test", extra: true }) },
    reply("好的"), reply("next task"), reply("password: test"), reply("line\nline"), reply("字".repeat(241))]) {
    assert.equal(await fake(rows, () => result), null);
  }
});

test("档案在客户端解析或模型返回前切换，不跨档案发送或展示预测", async () => {
  for (const phase of ["resolve", "reply"]) {
    const sent = [];
    const h = harness({ compact: true, managed: true, source: "first",
      complete(params) {
        sent.push(params);
        h.options.source = "other";
        return reply("来自旧档案的建议");
      } });
    h.thread.model = "fixture";
    h.window.__codexPlusResolveLocalHostClient = async () => {
      if (phase === "resolve") h.options.source = "other";
      return h.client;
    };
    const send = h.client.sendRequest;
    h.client.sendRequest = (method, params) => method === "thread/turns/list"
      ? { data: [question("next", "测试一下", "还差一步")] } : send(method, params);
    h.install();
    h.complete();
    await flush();
    assert.equal(sent.length, phase === "resolve" ? 0 : 1, phase);
    assert.deepEqual(h.displayed, [], phase);
    h.handlers.dispose();
  }
});

test("仅开精简模式使用当前会话模型，异常和过期路由不回退到完整上下文", async () => {
  for (const kind of ["ok", "fail", "declined", "provider", "stale", "switch", "draft", "interrupted"]) {
    const sent = [];
    const h = harness({ compact: true, managed: kind !== "declined", source: "fixture-source",
      complete(params) {
        sent.push(params);
        if (kind === "fail") throw Error("fixture error");
        return { ...reply("补上测试"), incomplete: kind === "interrupted" };
      } });
    h.thread.model = "fixture";
    if (kind === "provider") h.thread.modelProvider = "other";
    const send = h.client.sendRequest;
    h.client.sendRequest = async (method, params) => {
      if (method !== "thread/turns/list") return send(method, params);
      assert.equal(params.limit, 32);
      if (kind === "switch") h.options.source = "another";
      if (kind === "draft") h.doc.textContent = "用户输入";
      return { data: [question(kind === "stale" ? "earlier" : "next", "帮我检查", "只剩测试")] };
    };
    h.install();
    h.complete();
    await flush();
    assert.equal(sent.length, ["ok", "fail", "interrupted"].includes(kind) ? 1 : 0, kind);
    assert.deepEqual(h.displayed, kind === "ok" ? ["补上测试"] : [], kind);
    assert.ok(h.calls.every(c => c.method === "thread/read"));
    if (kind === "ok") {
      assert.equal(sent[0].model, h.thread.model);
      assert.equal(sent[0].maxOutputTokens, 512);
      assert.equal(sent[0].nativePredictionRoute.source, h.options.source);
      assert.equal(sent[0].nativePredictionRoute.provider, h.thread.modelProvider);
      assert.doesNotMatch(JSON.stringify(h.api.state.diagnostics), /补上测试|只剩测试|fixture-source/);
    }
    h.handlers.dispose();
  }
});
