/* 元件外观编辑：仅发送显式修改的属性，复用宿主补丁和撤销机制。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEAppearance = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var lengths = ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'];
  var sideProps = ['top', 'right', 'bottom', 'left'].reduce(function (list, side) {
    return list.concat(['border-' + side + '-style', 'border-' + side + '-color']);
  }, []);
  var copyProps = lengths.concat(sideProps, ['box-shadow', 'rotate', 'background-color',
    'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-align']);
  function imageUrlIsSafe(value) {
    if (!value) return true;
    if (/^[\u0000-\u0020]|[\u0000-\u001f]/.test(value)) return false;
    if (/^data:/i.test(value)) return /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i.test(value);
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return /^https?:/i.test(value);
    return !/^\/\//.test(value) && value.indexOf('\\') < 0;
  }
  function create(options) {
    var doc = options.document, win = doc.defaultView, mount = options.mount;
    var current = null, cached = {}, copied = null, version = 0;
    function control(id) { return doc.getElementById('appearance-' + id); }
    function fields(label, prefix, names) {
      return '<label>' + label + '</label><div class="grid2">' + names.map(function (name) {
        return '<div><span>' + name[0] + '</span><input type="number" min="0" max="2000" step="1" id="appearance-' + prefix + name[1] + '"></div>';
      }).join('') + '</div>';
    }
    var sides = [['上','top'], ['右','right'], ['下','bottom'], ['左','left']];
    var corners = [['左上','top-left'], ['右上','top-right'], ['右下','bottom-right'], ['左下','bottom-left']];
    mount.innerHTML = '<details class="field"><summary>高级外观</summary>' +
      fields('边框宽度（px）', 'border-', sides.map(function (s) { return [s[0], s[1] + '-width']; })) +
      '<label>边框样式</label><select id="appearance-border-style"><option value="none">无</option><option value="solid">实线</option><option value="dashed">虚线</option><option value="dotted">点线</option><option value="double">双线</option></select>' +
      '<label>边框颜色</label><input id="appearance-border-color" type="color" value="#000000">' +
      '<label>各边样式</label><div class="grid2">' + sides.map(function (s) { return '<div><span>' + s[0] + '</span><select id="appearance-border-' + s[1] + '-style"><option value="none">无</option><option value="solid">实线</option><option value="dashed">虚线</option><option value="dotted">点线</option><option value="double">双线</option></select><input type="color" id="appearance-border-' + s[1] + '-color" value="#000000" aria-label="' + s[0] + '边颜色"></div>'; }).join('') + '</div>' +
      fields('内边距（px）', 'padding-', sides) + fields('四角圆角（px）', 'border-', corners.map(function (s) { return [s[0], s[1] + '-radius']; })) +
      '<label>阴影</label><input id="appearance-box-shadow" type="text" placeholder="例如 0 2px 8px rgba(0,0,0,.2)">' +
      '<label>旋转角度（°）</label><input id="appearance-rotate" type="number" min="-3600" max="3600" step="1">' +
      '<div class="row"><button type="button" id="appearance-copy">复制样式</button><button type="button" id="appearance-paste">粘贴样式</button></div></details>' +
      '<div class="field" id="appearance-image" hidden><label>图片地址</label><input id="appearance-image-src" type="text" placeholder="相对路径或 HTTPS 地址">' +
      '<label>本地图片</label><input id="appearance-image-file" type="file" accept="image/png,image/jpeg,image/gif,image/webp"><small>所选图片将嵌入原型。</small></div>';
    function sendStyle(property, value, source) {
      if (!current) return;
      var css = {}; css[property] = value;
      options.sendLive({ cmd: 'applyStyle', css: css }, source);
      cached[property] = value;
    }
    lengths.forEach(function (property) {
      var input = control(property);
      input.addEventListener('input', function () {
        if (input.value === '') return;
        var n = Number(input.value);
        if (Number.isFinite(n) && n >= 0 && n <= 2000) sendStyle(property, n + 'px', input);
      });
      input.addEventListener('change', function () { if (input.value === '') sendStyle(property, '', input); options.endLiveGroup(input); });
      input.addEventListener('blur', function () { options.endLiveGroup(input); });
    });
    ['border-style', 'border-color'].forEach(function (property) {
      var input = control(property);
      input.addEventListener('input', function () {
        sendStyle(property, input.value, input);
        ['top', 'right', 'bottom', 'left'].forEach(function (side) { cached['border-' + side + '-' + property.slice(7)] = input.value; });
        renderAppearance();
      });
      input.addEventListener('change', function () { options.endLiveGroup(input); });
    });
    sideProps.forEach(function (property) {
      var input = control(property);
      input.addEventListener('input', function () { sendStyle(property, input.value, input); });
      input.addEventListener('change', function () { options.endLiveGroup(input); });
    });
    control('box-shadow').addEventListener('input', function () {
      var value = this.value.trim(), style = doc.createElement('span').style;
      style.boxShadow = value;
      if (value && !style.boxShadow) return;
      sendStyle('box-shadow', value, this);
    });
    control('box-shadow').addEventListener('blur', function () { options.endLiveGroup(this); });
    control('rotate').addEventListener('input', function () {
      if (this.value === '') return;
      var n = Number(this.value);
      if (Number.isFinite(n) && Math.abs(n) <= 3600) sendStyle('rotate', n + 'deg', this);
    });
    control('rotate').addEventListener('change', function () { if (this.value === '') sendStyle('rotate', '', this); options.endLiveGroup(this); });
    control('image-src').addEventListener('change', function () {
      var value = this.value.trim();
      if (!imageUrlIsSafe(value)) { options.status('请输入有效的图片地址'); return; }
      if (current && current.tag === 'img') options.sendLive({ cmd: 'applyComponentAttr', name: 'src', value: value || null }, this);
      options.endLiveGroup(this);
    });
    control('image-file').addEventListener('change', function () {
      var file = this.files && this.files[0], selectionVersion = version, input = this;
      if (!file || !current || current.tag !== 'img') return;
      if (!/^image\/(png|jpeg|gif|webp)$/i.test(file.type) || file.size > 10 * 1024 * 1024) { options.status('请选择不超过 10MB 的 PNG、JPEG、GIF 或 WebP 图片'); input.value = ''; return; }
      var reader = new win.FileReader();
      reader.onload = function () {
        if (selectionVersion !== version || !current || current.tag !== 'img') return;
        if (!imageUrlIsSafe(String(reader.result))) { options.status('图片读取失败'); return; }
        control('image-src').value = reader.result;
        options.sendLive({ cmd: 'applyComponentAttr', name: 'src', value: reader.result }, input);
        options.endLiveGroup(input); input.value = '';
      };
      reader.onerror = function () { options.status('图片读取失败'); input.value = ''; };
      reader.readAsDataURL(file);
    });
    control('copy').addEventListener('click', function () {
      if (!current) return;
      copied = Object.assign({}, cached);
      options.status('已复制元件样式');
    });
    control('paste').addEventListener('click', function () {
      if (!current || !copied) { options.status('请先复制元件样式'); return; }
      var css = {};
      copyProps.forEach(function (property) { if (typeof copied[property] === 'string' && copied[property] !== '') css[property] = copied[property]; });
      if (!Object.keys(css).length) return;
      options.sendLive({ cmd: 'applyStyle', css: css }, this);
      options.endLiveGroup(this); cached = Object.assign({}, cached, css);
      renderAppearance();
      options.status('已粘贴元件样式');
    });
    function renderAppearance() {
      lengths.forEach(function (property) {
        var value = cached[property] || '';
        control(property).value = /^\d+(?:\.\d+)?px$/.test(value) ? parseFloat(value) : '';
      });
      control('border-style').value = cached['border-style'] || 'none';
      ['border-color', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'].forEach(function (property) {
        var value = cached[property] || '', color = value.match(/^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/i);
        if (/^#[0-9a-f]{6}$/i.test(value)) control(property).value = value;
        else if (color) control(property).value = '#' + [color[1], color[2], color[3]].map(function (v) { return Number(v).toString(16).padStart(2, '0'); }).join('');
      });
      ['top', 'right', 'bottom', 'left'].forEach(function (side) { control('border-' + side + '-style').value = cached['border-' + side + '-style'] || 'none'; });
      control('box-shadow').value = cached['box-shadow'] === 'none' ? '' : (cached['box-shadow'] || '');
      var angle = /^(-?\d+(?:\.\d+)?)deg$/.exec(cached.rotate || '');
      control('rotate').value = angle ? angle[1] : '';
    }
    return { show: function (info) {
      version++; current = info || null; cached = Object.assign({}, info && info.appearance || {});
      control('image').hidden = !info || info.tag !== 'img';
      if (!info) return;
      renderAppearance();
      control('image-src').value = info.imageSrc || '';
    } };
  }
  return { create: create, imageUrlIsSafe: imageUrlIsSafe };
});
