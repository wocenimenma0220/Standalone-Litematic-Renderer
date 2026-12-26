'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../../../webapp/renderer/projection-edit.js'),'utf8');
const code=source.slice(source.indexOf('  async function applyMutation('),source.indexOf('  async function exportProjection('));
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}

async function testPackReload() {
  const renderer = fs.readFileSync(require('node:path').join(__dirname, '../../../webapp/renderer/renderer.js'), 'utf8');
  const reload = renderer.slice(renderer.indexOf('async function reloadPackResources('), renderer.indexOf('function updatePackButtons('));
  const flush = source.slice(source.indexOf('  async function flush('), source.indexOf('  async function neighbors('));
  const events = [];
  const state = { file: 'original.litematic', rendering: false };
  const gate = deferred();
  const api = { dirty: false, settle: () => gate.promise };
  const engine = {
    async commitEdits() {
      events.push('commit');
      return { changed: true, path: 'current.litematic' };
    },
    async loadResources() { events.push('load'); return { sprites: 3 }; },
    async open(file) { events.push(file); },
  };
  const context = vm.createContext({
    session: 1, api, state, window: { engine, projectionEditor: api },
    setBusy(value) { state.rendering = value; },
    invalidateCpuPreview() {}, applyResourceList() {}, showFileInfo() {}, status() {},
    async buildView() { events.push('build'); },
  });
  vm.runInContext(flush + reload + ';api.flush = flush;', context);
  const pending = context.reloadPackResources();
  await Promise.resolve();
  assert.deepEqual(events, []);
  api.dirty = true;
  gate.resolve();
  assert.equal((await pending).sprites, 3);
  assert.deepEqual(events, ['commit', 'load', 'current.litematic', 'build']);
  assert.equal(api.dirty, false);

  events.length = 0;
  api.dirty = true;
  engine.commitEdits = async () => { throw Error('disk full'); };
  await assert.rejects(context.reloadPackResources(), /disk full/);
  assert.deepEqual(events, []);
  assert.equal(api.dirty, true);
  assert.equal(state.rendering, false);
}

async function testShutdown(discard) {
  const main = fs.readFileSync(require('node:path').join(__dirname, '../../../webapp/main.js'), 'utf8');
  const events = [];
  const handlers = {};
  const context = vm.createContext({
    app: { on(name, handler) { handlers[name] = handler; }, quit() { events.push('quit'); } },
    mainWindow: { isDestroyed: () => false },
    gotSingleInstanceLock: true, shutdownComplete: false, shutdownPromise: null,
    renderStopPromise: null, pendingPostQuitLaunch: discard ? null : { exe: 'update.exe' },
    engine: {
      isRunning: () => true,
      async call(method) { events.push(method); throw Error('disk full'); },
      async stop() { events.push('stop'); },
    },
    dialog: { async showMessageBox(owner, options) {
      assert.equal(owner, context.mainWindow);
      assert.equal(options.defaultId, 0);
      assert.equal(options.cancelId, 0);
      assert.match(options.detail, /disk full/);
      events.push('dialog');
      return { response: discard ? 1 : 0 };
    } },
    sceneTransfer: { async close() { events.push('close'); } },
    selectionTransfer: { async close() {} }, gpuGifSpools: new Map(),
    backgroundExports: { async close() { events.push('exports'); } },
    uiSettings: { async read() { return {}; } }, diagnostic() {},
  });
  vm.runInContext(main.slice(main.indexOf("app.on('before-quit'")), context);
  assert.match(main, /mainWindow\.on\('close', requestShutdown\)/);
  let prevented = 0;
  const request = () => handlers['before-quit']({ preventDefault() { prevented++; } });
  request();
  request();
  await context.shutdownPromise;
  assert.equal(prevented, 2);
  if (discard) {
    assert.deepEqual(events, ['commitEdits', 'dialog', 'close', 'exports', 'stop', 'quit']);
    assert.equal(context.shutdownComplete, true);
    return;
  }
  assert.deepEqual(events, ['commitEdits', 'dialog']);
  assert.equal(context.shutdownPromise, null);
  assert.equal(context.pendingPostQuitLaunch, null);
  assert.equal(context.shutdownComplete, false);

  events.length = 0;
  context.engine.call = async method => { events.push(method); };
  request();
  await context.shutdownPromise;
  assert.deepEqual(events, ['commitEdits', 'close', 'exports', 'stop', 'quit']);
  assert.equal(context.shutdownComplete, true);
  request();
  assert.equal(prevented, 3);
}

function harness(){
  const gate=deferred(),started=deferred(),writes=[],messages=[];
  const context={session:1,tool:'block',selected:{id:'minecraft:stone',name:'石头'},busy:false,api:{enabled:true},
    state:{viewReady:true,selection:{bounds:()=>null},view:{rayFromScreen:()=>({}),_viewDir:()=>[0,0,1]}},els:{gl:{getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})}},
    info:{textContent:''},drawView(){},selectionWorld(){},update(){},status:m=>messages.push(m),log(){},showInspection:r=>writes.push({inspection:r}),audio:{play(){}},
    window:{engine:{editPick:async()=>({hit:true,id:'minecraft:stone',position:[1,2,3],face:[0,1,0],states:{}}),editBlock:async r=>{writes.push(r);return {changed:true};}}},
    ProjectionEditModel:{container:()=>false,adjacent:()=>[1,3,3],within:()=>true,placement:()=>[{position:[1,3,3]}],removal:()=>[{position:[1,2,3]}]},
    neighbors:async()=>{started.resolve();return gate.promise;},refresh:async()=>{}};
  vm.createContext(context);vm.runInContext(code+';this.run=interact;',context);
  return {context,gate,started,writes,messages,reset(){context.session++;context.api.enabled=false;context.busy=false;}};
}
(async()=>{
  await testPackReload();
  await testShutdown(false);
  await testShutdown(true);
  console.log('PASS: 材质包重载先提交在途编辑，写入失败保留会话，重复退出只提交一次并允许重试');
  for(const button of [0,2]){
    const h=harness(),pending=h.context.run(button,{});await h.started.promise;
    assert.equal(h.context.busy,true);assert.equal(h.context.run(button,{}),undefined);
    h.reset();h.gate.resolve([]);await pending;assert.equal(h.writes.length,0);assert.equal(h.messages.length,0);
  }
  const h=harness(),pending=h.context.run(2,{});await h.started.promise;h.gate.resolve([]);await pending;
  assert.equal(h.writes.length,1);assert.equal(h.context.busy,false);assert.equal(h.context.api.pending,null);
  const inspection=harness(),gate=deferred();inspection.context.ProjectionEditModel.container=()=>true;inspection.context.window.engine.inspectPosition=()=>gate.promise;
  const viewing=inspection.context.run(2,{});await Promise.resolve();await Promise.resolve();inspection.reset();gate.resolve({hit:true});await viewing;assert.equal(inspection.writes.length,0);
  console.log('PASS: 旧会话不能放置、删除或弹出容器；邻居查询期间禁止重叠编辑，正常操作仍可提交');
})().catch(error=>{console.error(error);process.exitCode=1;});
