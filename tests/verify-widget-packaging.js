const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const dir = path.join(__dirname, '..', '.tmp', 'widget-packaging');
fs.mkdirSync(dir,{recursive:true});
const file = path.join(dir,'case.html');
fs.writeFileSync(file,'<!doctype html><body><div id="target"></div></body>');
const handlers = {};
const electron = {
  app:{whenReady:()=>new Promise(()=>{}),on(){},getPath:()=>dir},
  BrowserWindow:class {static getAllWindows(){return[];}},
  ipcMain:{handle:(name,fn)=>{handlers[name]=fn;}},
  dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[file]})}
};
const original = Module._load;
Module._load = function (name) { return name === 'electron' ? electron : original.apply(this,arguments); };
require('../main'); Module._load = original;
(async()=>{
  const preview = await handlers['get-runtime']();
  assert(preview.source.includes('__PE_WIDGET_RUNTIME_READY__'),'preview loads widget runtime');
  const opened = await handlers['open-file']();
  const saved = await handlers['save-file'](null,{path:file,clean:opened.clean,patches:[],revision:opened.revision});
  assert(saved.ok);
  assert(fs.readFileSync(file,'utf8').includes('__PE_WIDGET_RUNTIME_READY__'),'saved prototype includes widget runtime');
  console.log('Widget packaging checks passed');
})().catch(e=>{console.error(e);process.exitCode=1});
