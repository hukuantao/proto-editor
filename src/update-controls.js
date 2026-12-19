/* 版本显示与自动更新控制：从 editor.js 拆出的独立模块，便于单独测试与维护。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEUpdateControls = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  function create(options) {
    options = options || {};
    var doc = options.document || (typeof document !== 'undefined' ? document : null);
    var api = options.api || {};
    var feedback = options.feedback || null;
    var modal = options.modal || null;
    var setStatus = options.setStatus || function () {};
    function $(id) { return doc ? doc.getElementById(id) : null; }

    var appVersion = '';
    var updateState = { latest: '', hasUpdate: false, checking: false, downloading: false, info: null, received: 0, total: 0 };
    var dialogFactory = (typeof window !== 'undefined' && window.PEUpdateDialog) || null;
    var updateDialog = dialogFactory ? dialogFactory.create({ document: doc }) : null;

    function notifyUpdate(message, isError) {
      if (feedback) feedback.toast(message, { error: !!isError });
      else setStatus(message);
    }

    function openUpdatePage() {
      if (api.openUpdatePage) {
        api.openUpdatePage().then(function (opened) {
          if (opened && opened.ok) notifyUpdate('已在浏览器打开下载页面');
          else notifyUpdate('无法打开下载页面：' + ((opened && opened.error) || '未知错误'), true);
        });
      } else {
        var url = (updateState.info && updateState.info.url) || '';
        notifyUpdate('请前往发布页下载：' + url, true);
      }
    }

    function openUpdateDialog(result) {
      if (!result) return;
      if (!updateDialog) {
        // 模块未加载时兜底使用原生确认框，避免更新入口失效。
        var message = '发现新版本 v' + result.latest + '（当前 v' + result.current + '）。';
        if (result.notes) message += '\n\n' + String(result.notes).slice(0, 300);
        message += '\n\n是否立即下载并安装？';
        if (modal) {
          modal.confirm(message, { title: '发现新版本 v' + result.latest, okText: '立即下载', cancelText: '稍后' }).then(function (ok) {
            if (!ok) { setStatus('发现新版本 v' + result.latest); return; }
            if (result.canInstall) installUpdate(); else openUpdatePage();
          });
          return;
        }
        setStatus('发现新版本 v' + result.latest);
        notifyUpdate(message);
        return;
      }
      updateDialog.open(result, {
        onInstall: function () { installUpdate(); },
        onOpenPage: function () { openUpdatePage(); }
      });
      if (updateState.downloading) {
        updateDialog.setDownloading(true);
        if (updateState.received || updateState.total) updateDialog.setProgress(updateState.received, updateState.total);
      }
    }

    function renderVersionUi() {
      var chip = $('btn-check-update');
      if (!chip) return;
      chip.disabled = updateState.downloading;
      if (updateState.downloading) {
        chip.classList.remove('has-update');
        chip.textContent = '正在下载更新…';
        chip.title = '正在下载新版本安装包';
        return;
      }
      if (updateState.hasUpdate && updateState.latest) {
        chip.classList.add('has-update');
        chip.textContent = '发现新版本 v' + updateState.latest;
        chip.title = '点击下载并安装新版本';
        return;
      }
      chip.classList.remove('has-update');
      chip.textContent = appVersion ? 'v' + appVersion : '';
      chip.title = '当前版本，点击检查更新';
    }

    function installUpdate() {
      if (updateState.downloading || updateState.checking) return;
      if (!api.downloadUpdate) { notifyUpdate('当前环境不支持下载更新', true); return; }
      updateState.downloading = true;
      updateState.received = 0;
      updateState.total = (updateState.info && updateState.info.asset && updateState.info.asset.size) || 0;
      renderVersionUi();
      if (updateDialog && updateDialog.isOpen()) updateDialog.setDownloading(true);
      setStatus('正在下载新版本…');
      api.downloadUpdate().then(function (result) {
        updateState.downloading = false;
        if (result && result.ok) {
          updateState.hasUpdate = false;
          updateState.latest = '';
          updateState.info = null;
          renderVersionUi();
          if (updateDialog) updateDialog.close();
          notifyUpdate('新版本安装包已下载：' + result.path + (result.launched ? '，已启动安装程序' : '，请手动运行安装程序'));
          setStatus('更新安装包已就绪');
        } else {
          renderVersionUi();
          var error = '更新下载失败：' + ((result && result.error) || '未知错误');
          if (updateDialog && updateDialog.isOpen()) updateDialog.setError(error);
          notifyUpdate(error, true);
          setStatus('更新下载失败');
        }
      }).catch(function (e) {
        updateState.downloading = false;
        renderVersionUi();
        var error = '更新下载失败：' + ((e && e.message) || e);
        if (updateDialog && updateDialog.isOpen()) updateDialog.setError(error);
        notifyUpdate(error, true);
        setStatus('更新下载失败');
      });
    }

    function checkForUpdate() {
      if (updateState.checking || updateState.downloading) return;
      if (!api.checkUpdate) { notifyUpdate('当前环境不支持检查更新', true); return; }
      updateState.checking = true;
      setStatus('正在检查更新…');
      api.checkUpdate().then(function (result) {
        updateState.checking = false;
        if (!result || !result.ok) {
          notifyUpdate('检查更新失败：' + ((result && result.error) || '网络不可用'), true);
          setStatus('检查更新失败');
          return;
        }
        if (!result.hasUpdate) {
          updateState.hasUpdate = false;
          updateState.latest = '';
          renderVersionUi();
          notifyUpdate('当前已是最新版本 v' + result.current);
          setStatus('当前已是最新版本');
          return;
        }
        updateState.latest = result.latest;
        updateState.hasUpdate = true;
        updateState.info = result;
        renderVersionUi();
        setStatus('发现新版本 v' + result.latest);
        openUpdateDialog(result);
      }).catch(function (e) {
        updateState.checking = false;
        notifyUpdate('检查更新失败：' + ((e && e.message) || e), true);
        setStatus('检查更新失败');
      });
    }

    function initVersionUi() {
      var chip = $('btn-check-update');
      if (chip) chip.addEventListener('click', function () {
        if (updateState.downloading) {
          openUpdateDialog(updateState.info || { current: appVersion, latest: updateState.latest, canInstall: true });
          return;
        }
        if (updateState.hasUpdate) openUpdateDialog(updateState.info || { current: appVersion, latest: updateState.latest, canInstall: true });
        else checkForUpdate();
      });
      if (api.getAppInfo) {
        api.getAppInfo().then(function (info) {
          if (!info || !info.version) return;
          appVersion = info.version;
          doc.title = '原型可视化编辑器 v' + appVersion;
          renderVersionUi();
        }).catch(function () {});
      }
      if (api.onUpdateAvailable) api.onUpdateAvailable(function (info) {
        if (!info || !info.hasUpdate) return;
        updateState.latest = info.latest;
        updateState.hasUpdate = true;
        updateState.info = info;
        renderVersionUi();
        notifyUpdate('发现新版本 v' + info.latest + '，点击左上角版本号查看更新');
      });
      if (api.onUpdateProgress) api.onUpdateProgress(function (progress) {
        if (!progress || !updateState.downloading) return;
        updateState.received = Number(progress.received) || 0;
        updateState.total = Number(progress.total) || updateState.total || 0;
        if (updateDialog && updateDialog.isOpen()) updateDialog.setProgress(updateState.received, updateState.total);
        if (progress.done) return;
        var text = progress.total ? ' ' + Math.min(100, Math.round(progress.received / progress.total * 100)) + '%' : '';
        setStatus('正在下载新版本…' + text);
        var chip = $('btn-check-update');
        if (chip) chip.textContent = '正在下载更新' + text;
      });
      renderVersionUi();
    }

    return {
      init: initVersionUi,
      checkForUpdate: checkForUpdate,
      openUpdateDialog: openUpdateDialog,
      getState: function () { return updateState; },
      getVersion: function () { return appVersion; }
    };
  }

  return { create: create };
});
