/* 用户数据目录中的崩溃恢复快照。 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

module.exports = function (ipcMain, options) {
  let activePath = '', closing = false;
  const closedPaths = new Set();
  function authorized(filePath) {
    return typeof filePath === 'string' && !!filePath && options.opened.has(options.pathKey(filePath));
  }
  // 文件名只使用路径哈希，避免原型文件名造成路径穿越或冲突。
  function recoveryFile(filePath) {
    const hash = crypto.createHash('sha256').update(options.pathKey(filePath), 'utf8').digest('hex');
    return path.join(options.app.getPath('userData'), 'recovery', hash + '.json');
  }
  function validRecord(record, filePath) {
    return record && typeof record.path === 'string' && options.pathKey(record.path) === options.pathKey(filePath) &&
      typeof record.revision === 'string' && Array.isArray(record.patches) && Number.isFinite(record.savedAt) && record.savedAt >= 0;
  }
  function read(filePath) {
    try {
      const file = recoveryFile(filePath);
      if (!fs.existsSync(file)) return null;
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!validRecord(record, filePath)) throw new Error('恢复快照格式无效');
      return { path: record.path, revision: record.revision, patches: record.patches, savedAt: record.savedAt };
    } catch (e) {
      options.log('读取恢复快照失败: ' + ((e && e.message) || e));
      return null;
    }
  }
  function clear(filePath, expectedSavedAt) {
    try {
      const file = recoveryFile(filePath);
      if (!fs.existsSync(file)) return true;
      if (expectedSavedAt !== undefined) {
        const existing = read(filePath);
        if (!existing || existing.savedAt !== expectedSavedAt) return false;
      }
      fs.unlinkSync(file);
      return true;
    } catch (e) {
      options.log('删除恢复快照失败: ' + ((e && e.message) || e));
      return false;
    }
  }
  ipcMain.handle('recovery-write', function (event, record) {
    if (!record || !authorized(record.path) || !validRecord(record, record.path) || closing || closedPaths.has(options.pathKey(record.path))) return false;
    let temporary = '';
    try {
      const target = recoveryFile(record.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      temporary = target + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
      // 先写入临时文件再替换，异常退出不会把已有快照截断。
      const value = { path: record.path, revision: record.revision, patches: record.patches, savedAt: record.savedAt };
      fs.writeFileSync(temporary, JSON.stringify(value), { encoding: 'utf8', flag: 'wx' });
      fs.renameSync(temporary, target);
      return true;
    } catch (e) {
      if (temporary) { try { fs.unlinkSync(temporary); } catch (ignored) { /* 临时文件不存在时无需处理。 */ } }
      options.log('写入恢复快照失败: ' + ((e && e.message) || e));
      return false;
    }
  });
  // 使用与快照哈希一致的平台路径规范判断是否为同一原型。
  ipcMain.handle('recovery-same-path', function (event, first, second) {
    return typeof first === 'string' && !!first && typeof second === 'string' && !!second &&
      options.pathKey(first) === options.pathKey(second);
  });
  ipcMain.handle('recovery-read', function (event, filePath) {
    return authorized(filePath) ? read(filePath) : null;
  });
  ipcMain.handle('recovery-clear', function (event, payload) {
    const filePath = payload && payload.path;
    if (!authorized(filePath)) return false;
    return clear(filePath, payload.expectedSavedAt);
  });
  ipcMain.handle('recovery-confirm', async function (event, payload) {
    const count = payload && Number.isSafeInteger(payload.count) && payload.count >= 0 ? payload.count : 0;
    const conflict = !!(payload && payload.conflict);
    const result = await options.dialog.showMessageBox(options.getWindow(), {
      type: 'question', title: '恢复未保存修改',
      message: conflict ? '原文件已发生变化，是否仍然恢复上次未保存的 ' + count + ' 处修改？' : '恢复上次未保存的 ' + count + ' 处修改？',
      detail: conflict ? '恢复后的修改将应用到当前文件，目标可能发生变化。' : '选择丢弃会删除此次恢复记录。',
      buttons: [conflict ? '仍然恢复' : '恢复', '丢弃', '取消'], defaultId: 0, cancelId: 2, noLink: true
    });
    return ['restore', 'discard', 'cancel'][result.response] || 'cancel';
  });
  if (ipcMain.on) ipcMain.on('recovery-set-active', function (event, filePath) {
    if (closing) return;
    if (!authorized(filePath)) { activePath = ''; return; }
    activePath = filePath;
    closedPaths.delete(options.pathKey(filePath));
  });
  return {
    // 正常关闭时禁止迟到快照重新生成，并在退出前同步删除。
    closeActive: function () {
      closing = true;
      if (!activePath) return;
      closedPaths.add(options.pathKey(activePath));
      clear(activePath);
    },
    resetForWindow: function () { closing = false; activePath = ''; }
  };
};
