/* 模型服务商预设：只填名称、协议和 Base URL，不内置模型名（模型名变化快，靠拉取或手动添加）。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PEAiPresets = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var PRESETS = [
    { id: 'openai', name: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', keyRequired: true },
    { id: 'anthropic', name: 'Anthropic', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', keyRequired: true },
    { id: 'deepseek', name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com', keyRequired: true },
    { id: 'dashscope', name: '通义千问（DashScope）', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keyRequired: true },
    { id: 'moonshot', name: 'Kimi（Moonshot）', protocol: 'openai', baseUrl: 'https://api.moonshot.cn/v1', keyRequired: true },
    { id: 'zhipu', name: '智谱 GLM', protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', keyRequired: true },
    { id: 'siliconflow', name: '硅基流动', protocol: 'openai', baseUrl: 'https://api.siliconflow.cn/v1', keyRequired: true },
    { id: 'openrouter', name: 'OpenRouter', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', keyRequired: true },
    { id: 'ollama', name: 'Ollama（本地）', protocol: 'openai', baseUrl: 'http://localhost:11434/v1', keyRequired: false },
    { id: 'lmstudio', name: 'LM Studio（本地）', protocol: 'openai', baseUrl: 'http://localhost:1234/v1', keyRequired: false },
    { id: 'custom-openai', name: '自定义（OpenAI 兼容）', protocol: 'openai', baseUrl: '', keyRequired: false },
    { id: 'custom-anthropic', name: '自定义（Anthropic 兼容）', protocol: 'anthropic', baseUrl: '', keyRequired: false }
  ];
  function find(id) { return PRESETS.filter(function (p) { return p.id === id; })[0] || null; }
  return { PRESETS: PRESETS, find: find };
});
