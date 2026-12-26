const {app,BrowserWindow,dialog,nativeImage}=require('electron'),fs=require('node:fs'),path=require('node:path');
const {writeClientFixture}=require('./client-fixture.cjs');
const repo=path.resolve(__dirname,'../../..'),root=path.resolve(process.argv.slice(2).find(arg=>!arg.startsWith('--'))||repo),smoke=process.argv.includes('--smoke');process.argv=process.argv.slice(0,2);
const out=path.join(__dirname,'../pack-management-output',root===repo?'source':'package');fs.mkdirSync(out,{recursive:true});
const progress=phase=>fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({pass:false,running:true,phase,time:new Date().toISOString()}));
progress('startup');
app.setPath('userData',path.join(out,'electron'));BrowserWindow.prototype.show=function(){};
const linkedMcDir = path.join(out, '1.21.11-Test');
writeClientFixture(linkedMcDir);
const settings = require(path.join(root, 'webapp/ui-settings'));
settings.UiSettings = class extends settings.UiSettings {
  constructor() { super(out); }
};
fs.mkdirSync(path.join(out, 'settings'), { recursive: true });
fs.writeFileSync(path.join(out, 'settings/ui.json'), JSON.stringify({
  linkedMcDir, hideWelcome: true, previewBackend: 'gpu', backgroundMode: 'checker', clearCacheOnExit: false,
}));
fs.mkdirSync(path.join(out, 'renders'), { recursive: true });
fs.writeFileSync(path.join(out, 'renders/packs.json'), '[]');
const selected=[];dialog.showOpenDialog=async()=>({canceled:false,filePaths:[selected.shift()]});
const packs=['red','blue'].map((name,i)=>{
 const directory=path.join(out,name),textures=path.join(directory,'assets/minecraft/textures/block');fs.mkdirSync(textures,{recursive:true});
 const png=nativeImage.createFromBitmap(Buffer.from(i?[255,0,0,255]:[0,0,255,255]),{width:1,height:1}).toPNG();
 for(const texture of ['piston_top_sticky','piston_top'])fs.writeFileSync(path.join(textures,texture+'.png'),png);
 return directory;
});
app.once('browser-window-created',(_event,win)=>win.webContents.once('did-finish-load',async()=>{
 win.webContents.setBackgroundThrottling(false);
 const run=code=>win.webContents.executeJavaScript('(async()=>{'+code+'})()');
 const settle=`const deadline=Date.now()+45000;while(state.rendering||cpuPreviewRunning||cpuPreviewPending){if(Date.now()>deadline)throw Error('pack change timeout');await new Promise(r=>setTimeout(r,20));}`;
 try{
  const baseName = await run(`
    await window.__uiReady;
    await window.__resourcesReady;
    if (!state.resourcesLoaded) throw Error('client resources failed to load: ' + els.log.textContent);
    const base = els.packList.querySelector('[data-pack="vanilla"]');
    if (!base?.textContent.includes('1.21.11') || els.packList.querySelectorAll('.pack').length !== 1) throw Error('expected only the linked client');
    if (base.querySelector('[data-act="remove"]')) throw Error('client pack must not be removable');
    els.viewport.style.width=els.viewport.style.minWidth=els.viewport.style.maxWidth='640px';els.viewport.style.height=els.viewport.style.minHeight=els.viewport.style.maxHeight='384px';els.viewport.style.flex='0 0 auto';
    await loadFile(${JSON.stringify(path.join(__dirname,'../state-model-output/pistons.litematic'))});
    if (!state.viewReady || !state.view.quadCount) throw Error('GPU fixture missing');
    els.rotation.value='73';els.slant.value='22';state.zoom=1.2;drawView();
    return base.querySelector('.packname').textContent;
  `);
  progress('GPU import');
  selected.push(packs[0]);
  await run(`
    await importPack('folder');${settle}
    if (!state.viewReady || state.packs.length !== 1 || els.packList.querySelectorAll('.pack').length !== 2) throw Error('GPU import failed');
    if (els.rotation.value !== '73' || els.slant.value !== '22' || state.zoom !== 1.2) throw Error('pack change reset camera');
  `);
  const result = { pass: true, smoke, baseName, gpuRebuild: true, cameraPreserved: true };
  if (!smoke) {
    progress('CPU import');
    const red = await run(`
      els.previewBackend.value='cpu';els.previewBackend.dispatchEvent(new Event('change'));${settle}
      if (!state.cpuPreviewReady) throw Error('CPU preview not ready');
      return els.preview.src;
    `);
    selected.push(packs[1]);
    const blue = await run(`await importPack('folder');${settle}return els.preview.src;`);
    if (red === blue) throw Error('imported pack priority did not change actual CPU pixels');
    progress('priority');
    const redAgain = await run(`await movePack(${JSON.stringify(packs[1])},'up');${settle}return els.preview.src;`);
    if (redAgain !== red) throw Error('priority order not applied');
    progress('remove imported');
    const blueAgain = await run(`await removePack(${JSON.stringify(packs[0])});${settle}return els.preview.src;`);
    if (blueAgain !== blue) throw Error('user pack removal not applied');
    Object.assign(result, { importedPackPixelsChange: true, priorityPixelsExact: true });
  }
  progress('reload');
  const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  win.webContents.reload();
  await loaded;
  await run(`
    await window.__uiReady;
    await window.__resourcesReady;
    const base = els.packList.querySelector('[data-pack="vanilla"]');
    if (!base?.textContent.includes('1.21.11') || state.packs.length !== 1 || state.packs[0] !== ${JSON.stringify(smoke ? packs[0] : packs[1])} || els.packList.querySelectorAll('.pack').length !== 2) throw Error('pack list not restored on startup');
    els.packList.scrollIntoView({block:'center'});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  `);
  result.startupRestoresList = true;
  fs.writeFileSync(path.join(out,'pack-list.png'),(await win.webContents.capturePage()).toPNG());
  fs.writeFileSync(path.join(out,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));app.quit();
 }catch(error){fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({pass:false,error:error.stack}));console.error(error);app.exit(1);}
}));
require(path.join(root,'webapp/main.js'));setTimeout(()=>{console.error('Pack management regression timed out');app.exit(1);},390000).unref();
