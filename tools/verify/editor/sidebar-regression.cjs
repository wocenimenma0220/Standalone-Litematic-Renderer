const {app,BrowserWindow}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const [packageRoot,schematic,output]=process.argv.slice(2);
process.argv=process.argv.slice(0,2);
fs.mkdirSync(path.dirname(output),{recursive:true});
app.setPath('userData',output.replace(/\.json$/,'-electron'));
BrowserWindow.prototype.show=function(){};
const report={pass:false};
app.once('browser-window-created',(_event,win)=>{
  win.webContents.once('did-finish-load',async()=>{
    const run=code=>win.webContents.executeJavaScript('(async()=>{'+code+'})()');
    try {
      const result=await run(`
        await window.__uiReady;
        await window.__resourcesReady;
        if (!state.resourcesLoaded) throw Error('A linked Minecraft instance is required');
        await loadFile(${JSON.stringify(schematic)});
        if(!state.viewReady)throw new Error('WebGL preview unavailable');
        const wait=async predicate=>{const end=Date.now()+10000;while(!await predicate()){if(Date.now()>end)throw new Error('Sidebar action timed out');await new Promise(r=>setTimeout(r,25));}};
        const button=els.toggleSidebar.getBoundingClientRect(),panel=els.sidebarPanel.getBoundingClientRect();
        const toolbar = document.querySelector('.workspace-bar').getBoundingClientRect();
        if (!button.width || Math.abs((button.top + button.bottom - toolbar.top - toolbar.bottom) / 2) > 1 || button.right > innerWidth) throw Error('Sidebar toggle is outside the workspace bar');
        if (!panel.width || panel.left < els.viewport.getBoundingClientRect().right - 1) throw Error('Properties panel must dock to the right of the viewport');
        const before=els.viewport.clientWidth,view=state.view,quads=view.quadCount;
        els.rotation.value='72';els.slant.value='26';state.zoom=1.4;els.zoom.value='1.4';syncAngleLabels();drawView();
        const originalFile=state.file;
        els.toggleSidebar.click();
        await wait(async()=>state.sidebarCollapsed && (await window.appUi.settings()).sidebarCollapsed);
        await new Promise(r=>requestAnimationFrame(r));
        const after=els.viewport.clientWidth,collapsed=els.toggleSidebar.getBoundingClientRect();
        if(Math.abs(after-before-panel.width)>1)throw new Error('Viewport did not reclaim sidebar width: '+before+'/'+after);
        if(els.sidebar.getClientRects().length || !els.sidebar.inert || els.toggleSidebar.getAttribute('aria-expanded')!=='false')throw new Error('Collapsed sidebar controls are still active');
        if(collapsed.left<0 || collapsed.right>innerWidth)throw new Error('Restore button is outside window');
        if(state.file!==originalFile || state.zoom!==1.4 || els.rotation.value!=='72' || els.slant.value!=='26' || state.view!==view || state.view.quadCount!==quads)throw new Error('Collapse reset model or camera');
        els.toggleSidebar.click();await wait(async()=>!state.sidebarCollapsed && !(await window.appUi.settings()).sidebarCollapsed);
        await new Promise(r=>requestAnimationFrame(r));
        if(els.viewport.clientWidth!==before || state.view.gl.getError()!==0)throw new Error('Expanded view did not recover correctly');
        els.toggleSidebar.click();await wait(async()=>(await window.appUi.settings()).sidebarCollapsed);
        return {before,after,quads,preservedCamera:true,centered:true,restoreVisible:true};
      `);
      await new Promise(resolve=>{win.webContents.once('did-finish-load',resolve);win.webContents.reload();});
      const restored=await run(`await window.__uiReady;return state.sidebarCollapsed && els.toggleSidebar.getAttribute('aria-expanded')==='false';`);
      if(!restored)throw new Error('Collapse preference was not restored');
      win.setSize(980,660);
      await new Promise(r=>setTimeout(r,100));
      const minimum=await run(`const rect=els.toggleSidebar.getBoundingClientRect();const bar=document.querySelector('.workspace-bar').getBoundingClientRect();return {visible:rect.width>0&&rect.left>=0&&rect.right<=innerWidth,centered:Math.abs((rect.top+rect.bottom-bar.top-bar.bottom)/2)<=1};`);
      if(!minimum.visible||!minimum.centered)throw new Error('Toggle unusable at minimum window size');
      Object.assign(report,{pass:true,...result,persisted:true,minimum});
      fs.writeFileSync(output,JSON.stringify(report,null,2));app.quit();
    }catch(error){report.error=error.stack;fs.writeFileSync(output,JSON.stringify(report,null,2));app.quit();}
  });
});
require(path.join(packageRoot,'webapp/main.js'));
setTimeout(()=>{if(!report.pass&&!report.error){report.error='Sidebar regression timed out';fs.writeFileSync(output,JSON.stringify(report,null,2));app.quit();}},90000).unref();
